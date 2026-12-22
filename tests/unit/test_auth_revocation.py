"""Refresh-token revocation and the mobile auth contract.

Covers the `tv` (token version) and `cid` (client) claims, the checks on
/auth/refresh, the three password paths, /auth/change-password and
/auth/revoke-all.
"""

import uuid
from collections.abc import Iterator
from datetime import datetime, timedelta, timezone

import jwt
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine, select

from app.core.auth_cookies import REFRESH_COOKIE_NAME
from app.core.auth_tokens import (
    issue_refresh_token,
    refresh_token_ttl_days,
    token_version_matches,
)
from app.core.config import Settings, settings
from app.core.database import get_session
from app.core.exceptions import InvalidCredentialsError
from app.core.rate_limiting import get_limiter
from app.core.security import (
    create_refresh_token,
    get_password_hash,
    verify_password,
    verify_token,
)
from app.main import app
from app.models.enums import UserRole
from app.models.user import User
from app.schemas.user import AdminUserUpdate
from app.services.user_service import UserService

PASSWORD = "old-password-1"
NEW_PASSWORD = "new-password-2"


@pytest.fixture
def engine():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    yield engine
    engine.dispose()


@pytest.fixture
def client(engine) -> Iterator[TestClient]:
    def override_session():
        with Session(engine) as session:
            yield session

    limiter = get_limiter()
    if hasattr(limiter, "reset"):
        limiter.reset()
    app.dependency_overrides[get_session] = override_session
    try:
        yield TestClient(app)
    finally:
        app.dependency_overrides.pop(get_session, None)


@pytest.fixture
def user(engine) -> User:
    with Session(engine) as session:
        user = User(
            id=uuid.uuid4(),
            email="sam@example.com",
            name="Sam",
            password=get_password_hash(PASSWORD),
            is_active=True,
        )
        session.add(user)
        session.commit()
        session.refresh(user)
        return user


def _login(client: TestClient, client_name: str, password: str = PASSWORD):
    return client.post(
        "/api/v1/auth/login",
        json={"email": "sam@example.com", "password": password},
        headers={"X-Journiv-Client": client_name},
    )


def _claims(token: str) -> dict:
    return verify_token(token, "refresh")


def _refresh_with_body(client: TestClient, token: str):
    client.cookies.clear()
    return client.post("/api/v1/auth/refresh", json={"refresh_token": token})


def _refresh_with_cookie(client: TestClient, token: str):
    client.cookies.clear()
    client.cookies.set(REFRESH_COOKIE_NAME, token)
    return client.post("/api/v1/auth/refresh")


def _stored_version(engine, user_id) -> int:
    with Session(engine) as session:
        return session.exec(select(User.token_version).where(User.id == user_id)).one()


# --- token claims and lifetimes ---------------------------------------------


def test_login_tokens_carry_version_and_client(client, user):
    legacy = _login(client, "legacy").json()["refresh_token"]
    mobile = _login(client, "mobile").json()["refresh_token"]

    assert _claims(legacy)["tv"] == 0
    assert _claims(legacy)["cid"] == "legacy"
    assert _claims(mobile)["cid"] == "mobile"


def test_mobile_refresh_token_uses_the_mobile_lifetime(client, user, monkeypatch):
    monkeypatch.setattr(settings, "mobile_refresh_token_expire_days", 90)
    response = _login(client, "mobile")

    claims = _claims(response.json()["refresh_token"])
    lifetime = claims["exp"] - claims["iat"]
    assert lifetime == pytest.approx(timedelta(days=90).total_seconds(), abs=5)
    assert REFRESH_COOKIE_NAME not in response.cookies


def test_pwa_refresh_token_keeps_the_web_lifetime(client, user):
    response = _login(client, "pwa")

    token = response.cookies[REFRESH_COOKIE_NAME]
    claims = _claims(token)
    assert claims["exp"] - claims["iat"] == pytest.approx(
        timedelta(days=settings.refresh_token_expire_days).total_seconds(), abs=5
    )
    assert "refresh_token" not in response.json()


def test_unknown_client_header_is_rejected(client, user):
    assert _login(client, "desktop").status_code == 422


def test_ttl_by_client(monkeypatch):
    monkeypatch.setattr(settings, "mobile_refresh_token_expire_days", 30)
    assert refresh_token_ttl_days("mobile") == 30
    assert refresh_token_ttl_days("pwa") == settings.refresh_token_expire_days
    assert refresh_token_ttl_days("legacy") == settings.refresh_token_expire_days
    assert refresh_token_ttl_days(None) == settings.refresh_token_expire_days


@pytest.mark.parametrize("days", [0, 366])
def test_mobile_ttl_setting_is_bounded(days):
    with pytest.raises(ValidationError):
        Settings(mobile_refresh_token_expire_days=days)


@pytest.mark.parametrize(
    ("claims", "version", "expected"),
    [
        ({}, 0, True),  # issued before the claim existed
        ({}, 1, False),
        ({"tv": 2}, 2, True),
        ({"tv": 1}, 2, False),
        ({"tv": True}, 1, False),
        ({"tv": "0"}, 0, False),
    ],
)
def test_token_version_matches(claims, version, expected):
    assert token_version_matches(claims, version) is expected


# --- /auth/refresh -----------------------------------------------------------


def test_refresh_accepts_a_token_issued_before_versions(client, user):
    old_style = create_refresh_token(data={"sub": str(user.id)})

    assert _refresh_with_body(client, old_style).status_code == 200


def test_refresh_rejects_an_inactive_user(client, user, engine):
    token = _login(client, "legacy").json()["refresh_token"]
    with Session(engine) as session:
        stored = session.get(User, user.id)
        assert stored is not None
        stored.is_active = False
        session.add(stored)
        session.commit()

    response = _refresh_with_body(client, token)
    assert response.status_code == 401
    assert response.json()["detail"] == "User account is inactive"


def test_refresh_rejects_a_stale_version(client, user, engine):
    token = issue_refresh_token(user.id, 0, "legacy")
    with Session(engine) as session:
        stored = session.get(User, user.id)
        assert stored is not None
        UserService(session).bump_token_version(stored)
        session.commit()

    assert _refresh_with_body(client, token).status_code == 401


def test_refresh_rejects_a_mobile_token_sent_as_a_cookie(client, user):
    token = _login(client, "mobile").json()["refresh_token"]

    assert _refresh_with_cookie(client, token).status_code == 401
    assert _refresh_with_body(client, token).status_code == 200


def test_refresh_never_sets_the_cookie(client, user):
    """A late refresh response must not overwrite a newer cookie."""
    pwa = _login(client, "pwa").cookies[REFRESH_COOKIE_NAME]
    legacy = _login(client, "legacy").json()["refresh_token"]

    from_cookie = _refresh_with_cookie(client, pwa)
    assert from_cookie.status_code == 200
    assert "set-cookie" not in from_cookie.headers

    from_body = _refresh_with_body(client, legacy)
    assert from_body.status_code == 200
    assert "set-cookie" not in from_body.headers


# --- password paths ----------------------------------------------------------


def test_self_service_password_change_revokes_refresh_tokens(client, user, engine):
    login = _login(client, "legacy").json()

    response = client.put(
        "/api/v1/users/me",
        json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
        headers={"Authorization": f"Bearer {login['access_token']}"},
    )

    assert response.status_code == 200
    assert "set-cookie" not in response.headers
    assert _stored_version(engine, user.id) == 1
    assert _refresh_with_body(client, login["refresh_token"]).status_code == 401


def test_admin_password_update_revokes_refresh_tokens(engine, user):
    with Session(engine) as session:
        admin = User(
            id=uuid.uuid4(),
            email="admin@example.com",
            name="Admin",
            password=get_password_hash(PASSWORD),
            role=UserRole.ADMIN,
        )
        session.add(admin)
        session.commit()
        UserService(session).update_user_as_admin(
            str(user.id), AdminUserUpdate(password=NEW_PASSWORD)
        )

    assert _stored_version(engine, user.id) == 1


def test_cli_password_reset_revokes_refresh_tokens(engine, user, monkeypatch):
    from typer.testing import CliRunner

    from app.cli.commands import auth as auth_cli

    monkeypatch.setattr(auth_cli, "engine", engine)
    # A Typer app with a single command takes no command name.
    result = CliRunner().invoke(
        auth_cli.app,
        ["--email", "sam@example.com", "--password", NEW_PASSWORD],
    )

    assert result.exit_code == 0, result.output
    assert _stored_version(engine, user.id) == 1


def test_bumps_never_lose_an_increment(engine, user):
    with Session(engine) as first, Session(engine) as second:
        assert UserService(first).bump_token_version(first.get(User, user.id)) == 1
        first.commit()
        assert UserService(second).bump_token_version(second.get(User, user.id)) == 2
        second.commit()


# --- /auth/change-password ---------------------------------------------------


def _change_password(client, access_token, client_name, current=PASSWORD):
    client.cookies.clear()
    return client.post(
        "/api/v1/auth/change-password",
        json={"current_password": current, "new_password": NEW_PASSWORD},
        headers={
            "Authorization": f"Bearer {access_token}",
            "X-Journiv-Client": client_name,
        },
    )


def test_change_password_keeps_this_mobile_device_signed_in(client, user, engine):
    first = _login(client, "mobile").json()
    other_device = _login(client, "mobile").json()["refresh_token"]

    response = _change_password(client, first["access_token"], "mobile")

    assert response.status_code == 200
    body = response.json()
    new_token = body["refresh_token"]
    assert _claims(new_token)["tv"] == 1
    assert _claims(new_token)["cid"] == "mobile"
    assert body["user"]["email"] == "sam@example.com"
    assert _refresh_with_body(client, new_token).status_code == 200
    assert _refresh_with_body(client, other_device).status_code == 401
    assert _login(client, "legacy", NEW_PASSWORD).status_code == 200


def test_change_password_gives_the_pwa_a_new_cookie(client, user):
    login = _login(client, "pwa").json()

    response = _change_password(client, login["access_token"], "pwa")

    assert response.status_code == 200
    assert "refresh_token" not in response.json()
    assert _claims(response.cookies[REFRESH_COOKIE_NAME])["tv"] == 1


def test_change_password_rejects_a_wrong_current_password(client, user, engine):
    login = _login(client, "legacy").json()

    response = _change_password(
        client, login["access_token"], "legacy", current="not-my-password"
    )

    assert response.status_code == 400
    assert _stored_version(engine, user.id) == 0
    assert _refresh_with_body(client, login["refresh_token"]).status_code == 200


def test_change_password_loses_to_a_reset_that_commits_first(engine, user):
    """The old password was checked before an admin reset, written after it."""
    with Session(engine) as own, Session(engine) as admin:
        stale = own.get(User, user.id)
        assert stale is not None
        own.expunge(stale)
        admin_service = UserService(admin)
        admin_service.set_password(admin.get(User, user.id), "admin-reset-3")
        admin.commit()

        with pytest.raises(InvalidCredentialsError):
            UserService(own).change_own_password(stale, PASSWORD, NEW_PASSWORD)
        own.rollback()

    with Session(engine) as session:
        stored = session.get(User, user.id)
        assert verify_password("admin-reset-3", stored.password)
        assert stored.token_version == 1


def test_change_password_enforces_the_password_rule(client, user):
    login = _login(client, "legacy").json()
    response = client.post(
        "/api/v1/auth/change-password",
        json={"current_password": PASSWORD, "new_password": "short"},
        headers={"Authorization": f"Bearer {login['access_token']}"},
    )

    assert response.status_code == 422


def test_change_password_requires_authentication(client, user):
    response = client.post(
        "/api/v1/auth/change-password",
        json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
    )
    assert response.status_code == 401


# --- /auth/revoke-all --------------------------------------------------------


def test_revoke_all_signs_out_every_device(client, user, engine):
    mobile = _login(client, "mobile").json()
    pwa = _login(client, "pwa").cookies[REFRESH_COOKIE_NAME]

    client.cookies.clear()
    response = client.post(
        "/api/v1/auth/revoke-all",
        headers={"Authorization": f"Bearer {mobile['access_token']}"},
    )

    assert response.status_code == 200
    assert REFRESH_COOKIE_NAME in response.headers.get("set-cookie", "")
    assert _stored_version(engine, user.id) == 1
    assert _refresh_with_body(client, mobile["refresh_token"]).status_code == 401
    assert _refresh_with_cookie(client, pwa).status_code == 401
    assert _login(client, "mobile").status_code == 200


def test_revoke_all_requires_authentication(client, user):
    assert client.post("/api/v1/auth/revoke-all").status_code == 401


def test_issued_refresh_token_expires():
    token = issue_refresh_token(uuid.uuid4(), 0, "mobile")
    claims = jwt.decode(token, options={"verify_signature": False})
    assert datetime.fromtimestamp(claims["exp"], timezone.utc) > datetime.now(
        timezone.utc
    )


# --- with the Redis user cache ----------------------------------------------


class _FakeUserCache:
    """Stands in for the Redis-backed user cache (REDIS_URL set)."""

    def __init__(self) -> None:
        self.store: dict[tuple[str, str], dict] = {}

    def get(self, scope_id, cache_type):
        return self.store.get((scope_id, cache_type))

    def set(self, scope_id, cache_type, value, ttl_seconds=None):  # noqa: ARG002
        self.store[(scope_id, cache_type)] = value

    def delete(self, scope_id, cache_type):
        self.store.pop((scope_id, cache_type), None)


@pytest.fixture
def user_cache(monkeypatch) -> _FakeUserCache:
    from app.api import dependencies

    cache = _FakeUserCache()
    monkeypatch.setattr(dependencies, "_get_user_cache", lambda: cache)
    return cache


def _warm(client, access_token):
    # Settings > Security loads /users/me first, which fills the cache
    response = client.get(
        "/api/v1/users/me", headers={"Authorization": f"Bearer {access_token}"}
    )
    assert response.status_code == 200


def test_change_password_works_when_the_user_is_cached(client, user, engine, user_cache):
    login = _login(client, "mobile").json()
    _warm(client, login["access_token"])
    assert user_cache.store

    response = _change_password(client, login["access_token"], "mobile")

    assert response.status_code == 200, response.text
    assert _stored_version(engine, user.id) == 1
    assert _login(client, "legacy", NEW_PASSWORD).status_code == 200


def test_revoke_all_works_when_the_user_is_cached(client, user, engine, user_cache):
    login = _login(client, "mobile").json()
    _warm(client, login["access_token"])

    response = client.post(
        "/api/v1/auth/revoke-all",
        headers={"Authorization": f"Bearer {login['access_token']}"},
    )

    assert response.status_code == 200, response.text
    assert _stored_version(engine, user.id) == 1


def test_change_password_checks_the_stored_password_not_the_cached_one(
    client, user, engine, user_cache
):
    login = _login(client, "mobile").json()
    _warm(client, login["access_token"])
    # An admin resets the password after the cache was filled
    with Session(engine) as session:
        UserService(session).set_password(session.get(User, user.id), "admin-reset-3")
        session.commit()

    response = _change_password(client, login["access_token"], "mobile")

    assert response.status_code == 400


def test_an_empty_body_token_does_not_skip_the_cookie_checks(client, user):
    mobile = _login(client, "mobile").json()["refresh_token"]
    client.cookies.clear()
    client.cookies.set(REFRESH_COOKIE_NAME, mobile)

    response = client.post("/api/v1/auth/refresh", json={"refresh_token": ""})

    assert response.status_code == 401


def test_an_empty_body_token_still_uses_the_pwa_cookie(client, user):
    _login(client, "pwa")
    cookie = client.cookies.get(REFRESH_COOKIE_NAME)
    assert cookie
    client.cookies.clear()
    client.cookies.set(REFRESH_COOKIE_NAME, cookie)

    response = client.post("/api/v1/auth/refresh", json={"refresh_token": ""})

    assert response.status_code == 200
    assert response.json()["access_token"]
