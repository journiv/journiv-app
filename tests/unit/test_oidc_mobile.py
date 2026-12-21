"""The mobile app's OIDC sign-in: app-to-server PKCE and the deep link."""

import base64
import hashlib
import secrets
from datetime import datetime, timezone
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi.responses import RedirectResponse
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, create_engine

from app.api.v1.endpoints import oidc as oidc_endpoints
from app.core.auth_cookies import AUTH_CLIENT_HEADER, REFRESH_COOKIE_NAME
from app.core.cache import InMemoryCache
from app.core.config import settings
from app.core.database import get_session
from app.core.exceptions import AccountInactiveError, UnauthorizedError
from app.core.oidc import oauth
from app.core.security import verify_token
from app.main import app
from app.models.user import User
from app.services.user_service import UserService

NONCE = "provider-nonce"


def _verifier() -> str:
    return base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b"=").decode()


def _challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode()).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode()


APP_STATE = "app-state-0123456789abcdef"


@pytest.fixture
def cache(monkeypatch):
    cache = InMemoryCache()
    monkeypatch.setattr(app.state, "cache", cache, raising=False)
    monkeypatch.setattr(settings, "oidc_enabled", True)
    monkeypatch.setattr(settings, "disable_signup", False)
    monkeypatch.setattr(settings, "domain_name", "journiv.example")
    monkeypatch.setattr(settings, "domain_scheme", "https")
    monkeypatch.setattr(settings, "mobile_refresh_token_expire_days", 90)
    return cache


@pytest.fixture
def db(tmp_path):
    engine = create_engine(
        f"sqlite:///{tmp_path / 'oidc.db'}", connect_args={"check_same_thread": False}
    )
    SQLModel.metadata.create_all(engine)
    with Session(engine) as session:
        user = User(email="person@example.com", name="Person", password="unused")
        session.add(user)
        session.commit()
        session.refresh(user)
        user_id = user.id

    def _override_session():
        with Session(engine) as session:
            yield session

    app.dependency_overrides[get_session] = _override_session
    try:
        yield SimpleNamespace(engine=engine, user_id=user_id)
    finally:
        app.dependency_overrides.pop(get_session, None)
        engine.dispose()


@pytest.fixture
def provider(monkeypatch):
    """A fake identity provider; `claims` and `user` can be changed per test."""
    now = datetime.now(timezone.utc)
    state = SimpleNamespace(
        claims={
            "iss": "https://idp.example",
            "sub": "oidc-sub-1",
            "email": "person@example.com",
            "email_verified": True,
            "name": "Person",
            "nonce": NONCE,
        },
        user=SimpleNamespace(
            id="2b1f4f5e-1111-4222-8333-444455556666",
            email="person@example.com",
            name="Person",
            is_active=True,
            token_version=0,
            created_at=now,
            updated_at=now,
        ),
        fail_with=None,
    )

    async def authorize_redirect(_request, redirect_uri, **_kwargs):
        return RedirectResponse(f"https://idp.example/authorize?redirect_uri={redirect_uri}")

    async def authorize_access_token(_request, code_verifier):  # noqa: ARG001
        return {"id_token_claims": state.claims}

    class _FakeUserService:
        def __init__(self, _session) -> None:
            pass

        def is_first_user(self) -> bool:
            return False

        def get_or_create_user_from_oidc(self, **_kwargs):
            if state.fail_with:
                raise state.fail_with
            return state.user

        def get_user_timezone(self, _user_id) -> str:
            return "UTC"

    fake = SimpleNamespace(
        server_metadata={"issuer": "https://idp.example"},
        authorize_redirect=authorize_redirect,
        authorize_access_token=authorize_access_token,
    )
    monkeypatch.setattr(oauth, "journiv_oidc", fake, raising=False)
    monkeypatch.setattr(oidc_endpoints, "UserService", _FakeUserService)

    def _no_session():
        yield object()

    app.dependency_overrides[get_session] = _no_session
    try:
        yield state
    finally:
        app.dependency_overrides.pop(get_session, None)


def _start_mobile_login(client: TestClient, cache: InMemoryCache, challenge: str):
    response = client.get(
        "/api/v1/auth/oidc/login",
        params={"client": "mobile", "app_challenge": challenge, "app_state": APP_STATE},
        follow_redirects=False,
    )
    assert response.status_code in (302, 307), response.text
    states = [key for key in cache._store if key.startswith("oidc:")]  # noqa: SLF001
    assert len(states) == 1
    state = states[0].removeprefix("oidc:")
    # The provider would return the nonce we stored
    stored = cache.get(f"oidc:{state}")
    stored["nonce"] = NONCE
    cache.set(f"oidc:{state}", stored, ex=180)
    return state


def _finish(response) -> dict[str, str]:
    assert response.status_code == 307, response.text
    location = urlparse(response.headers["location"])
    assert (location.scheme, location.netloc, location.path) == (
        "journiv",
        "oidc-finish",
        "",
    )
    return {key: values[0] for key, values in parse_qs(location.query).items()}


# --- /oidc/login -------------------------------------------------------------


def test_mobile_login_stores_the_app_challenge(cache, provider):
    challenge = _challenge(_verifier())
    client = TestClient(app, base_url="https://journiv.example")

    state = _start_mobile_login(client, cache, challenge)

    stored = cache.get(f"oidc:{state}")
    assert stored["frontend"] == "mobile"
    assert stored["app_challenge"] == challenge
    assert stored["app_state"] == APP_STATE


@pytest.mark.parametrize(
    "params",
    [
        {"client": "mobile", "app_state": APP_STATE},
        {"client": "mobile", "app_challenge": "short", "app_state": APP_STATE},
        {"client": "mobile", "app_challenge": "a" * 43},
        {"client": "mobile", "app_challenge": "a" * 43, "app_state": "bad state!"},
        {"app_challenge": "a" * 43, "app_state": APP_STATE},
    ],
)
def test_mobile_login_rejects_bad_parameters(cache, provider, params):
    response = TestClient(app).get(
        "/api/v1/auth/oidc/login", params=params, follow_redirects=False
    )
    assert response.status_code == 400


def test_login_rejects_an_unknown_client(cache, provider):
    response = TestClient(app).get(
        "/api/v1/auth/oidc/login", params={"client": "desktop"}, follow_redirects=False
    )
    assert response.status_code == 422


# --- /oidc/callback ----------------------------------------------------------


def test_mobile_callback_returns_a_ticket_without_tokens(cache, provider):
    client = TestClient(app, base_url="https://journiv.example")
    state = _start_mobile_login(client, cache, _challenge(_verifier()))

    params = _finish(
        client.get(
            f"/api/v1/auth/oidc/callback?state={state}&code=c", follow_redirects=False
        )
    )

    assert params["app_state"] == APP_STATE
    ticket = cache.get(f"ticket:{params['ticket']}")
    assert ticket["frontend"] == "mobile"
    assert ticket["user_id"] == provider.user.id
    assert "access_token" not in ticket
    assert "refresh_token" not in ticket


@pytest.mark.parametrize(
    ("change", "code"),
    [
        ("nonce", "invalid_nonce"),
        ("unverified", "email_not_verified"),
        ("inactive", "account_inactive"),
        ("inactive_returned", "account_inactive"),
        ("not_registered", "provisioning_denied"),
        ("provisioning", "provisioning_denied"),
    ],
)
def test_mobile_callback_failures_return_to_the_app(cache, provider, change, code):
    if change == "nonce":
        provider.claims["nonce"] = "another-nonce"
    elif change == "unverified":
        provider.claims["email_verified"] = False
    elif change == "inactive":
        # What UserService raises for a deactivated account
        provider.fail_with = AccountInactiveError("User account is inactive")
    elif change == "inactive_returned":
        provider.user.is_active = False
    elif change == "not_registered":
        provider.fail_with = UnauthorizedError("Your account is not registered.")
    else:
        provider.fail_with = ValueError("Sign up is disabled")
    client = TestClient(app, base_url="https://journiv.example")
    state = _start_mobile_login(client, cache, _challenge(_verifier()))

    params = _finish(
        client.get(
            f"/api/v1/auth/oidc/callback?state={state}&code=c", follow_redirects=False
        )
    )

    assert params == {"error": code, "app_state": APP_STATE}


def test_mobile_callback_unexpected_error_returns_server_error(
    cache, provider, monkeypatch
):
    def _boom(*_args, **_kwargs):
        raise RuntimeError("database went away")

    # Fails after provisioning, outside every expected-error path
    monkeypatch.setattr(oidc_endpoints.UserService, "get_user_timezone", _boom)
    client = TestClient(app, base_url="https://journiv.example")
    state = _start_mobile_login(client, cache, _challenge(_verifier()))

    params = _finish(
        client.get(
            f"/api/v1/auth/oidc/callback?state={state}&code=c", follow_redirects=False
        )
    )

    assert params == {"error": "server_error", "app_state": APP_STATE}


def test_web_callback_failure_is_still_an_error_response(cache, provider):
    provider.claims["nonce"] = "another-nonce"
    cache.set(
        "oidc:web-state",
        {"nonce": NONCE, "verifier": "v", "frontend": "react"},
        ex=180,
    )

    response = TestClient(app).get(
        "/api/v1/auth/oidc/callback?state=web-state&code=c", follow_redirects=False
    )

    assert response.status_code == 400
    assert response.json()["detail"] == "Invalid nonce"


def test_expired_mobile_sign_in_page_links_back_to_the_app(cache, provider):
    client = TestClient(app, base_url="https://journiv.example")
    state = _start_mobile_login(client, cache, _challenge(_verifier()))
    cache.delete(f"oidc:{state}")

    response = client.get(
        f"/api/v1/auth/oidc/callback?state={state}&code=c", follow_redirects=False
    )

    assert response.status_code == 400
    assert response.headers["content-type"].startswith("text/html")
    assert "Sign-in expired" in response.text
    assert (
        f"journiv://oidc-finish?error=invalid_state&amp;app_state={APP_STATE}"
        in response.text
    )


# --- /oidc/exchange ----------------------------------------------------------


def _mobile_ticket(cache, user_id, verifier: str, ticket: str = "mobile-ticket"):
    cache.set(
        f"ticket:{ticket}",
        {
            "user_id": str(user_id),
            "user": {"id": str(user_id), "email": "person@example.com"},
            "frontend": "mobile",
            "app_challenge": _challenge(verifier),
        },
        ex=60,
    )
    return ticket


def _exchange(ticket: str, client_name: str, verifier: str | None = None):
    body: dict[str, str] = {"ticket": ticket}
    if verifier is not None:
        body["app_verifier"] = verifier
    return TestClient(app).post(
        "/api/v1/auth/oidc/exchange", json=body, headers={AUTH_CLIENT_HEADER: client_name}
    )


def test_mobile_exchange_mints_a_mobile_token(cache, db):
    verifier = _verifier()
    ticket = _mobile_ticket(cache, db.user_id, verifier)

    response = _exchange(ticket, "mobile", verifier)

    assert response.status_code == 200, response.text
    claims = verify_token(response.json()["refresh_token"], "refresh")
    assert claims["cid"] == "mobile"
    assert claims["tv"] == 0
    assert claims["exp"] - claims["iat"] == pytest.approx(90 * 86400, abs=5)
    assert REFRESH_COOKIE_NAME not in response.cookies


@pytest.mark.parametrize("sent", [None, "wrong", "x" * 43])
def test_mobile_exchange_rejects_a_missing_or_wrong_verifier(cache, db, sent):
    verifier = _verifier()
    ticket = _mobile_ticket(cache, db.user_id, verifier)

    response = _exchange(ticket, "mobile", sent)

    assert response.status_code == 400
    # The ticket is spent: the right verifier no longer works either
    assert _exchange(ticket, "mobile", verifier).status_code == 400


def test_mobile_ticket_needs_the_mobile_client(cache, db):
    verifier = _verifier()
    ticket = _mobile_ticket(cache, db.user_id, verifier)

    assert _exchange(ticket, "pwa", verifier).status_code == 400


def test_browser_ticket_cannot_become_a_mobile_token(cache, db):
    cache.set(
        "ticket:web",
        {
            "user_id": str(db.user_id),
            "user": {"id": str(db.user_id)},
            "frontend": "react",
            "app_challenge": None,
        },
        ex=60,
    )

    assert _exchange("web", "mobile", _verifier()).status_code == 400


def test_exchange_rejects_an_inactive_user(cache, db):
    with Session(db.engine) as session:
        user = session.get(User, db.user_id)
        assert user is not None
        user.is_active = False
        session.add(user)
        session.commit()
    verifier = _verifier()
    ticket = _mobile_ticket(cache, db.user_id, verifier)

    assert _exchange(ticket, "mobile", verifier).status_code == 401


def test_exchange_rejects_a_ticket_from_an_older_version(cache, db):
    cache.set(
        "ticket:old",
        {"access_token": "a", "refresh_token": "r", "user": {"id": "x"}},
        ex=60,
    )

    assert _exchange("old", "legacy").status_code == 400


def test_exchange_uses_the_current_token_version(cache, db):
    with Session(db.engine) as session:
        user = session.get(User, db.user_id)
        assert user is not None
        user.token_version = 3
        session.add(user)
        session.commit()
    cache.set(
        "ticket:web",
        {
            "user_id": str(db.user_id),
            "user": {"id": str(db.user_id)},
            "frontend": "react",
            "app_challenge": None,
        },
        ex=60,
    )

    response = _exchange("web", "legacy")

    assert verify_token(response.json()["refresh_token"], "refresh")["tv"] == 3


@pytest.mark.parametrize("linked", [True, False])
def test_user_service_reports_an_inactive_account_as_such(db, linked):
    """The callback maps this error to error=account_inactive."""
    with Session(db.engine) as session:
        service = UserService(session)
        if linked:
            service.get_or_create_user_from_oidc(
                issuer="https://idp.example",
                subject="sub-1",
                email="person@example.com",
                name="Person",
                picture=None,
                auto_provision=True,
            )
        user = session.get(User, db.user_id)
        assert user is not None
        user.is_active = False
        session.add(user)
        session.commit()

        with pytest.raises(AccountInactiveError):
            service.get_or_create_user_from_oidc(
                issuer="https://idp.example",
                subject="sub-1",
                email="person@example.com",
                name="Person",
                picture=None,
                auto_provision=True,
            )
