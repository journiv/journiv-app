"""OIDC request and redirect contract coverage."""

import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, create_engine
from starlette.requests import Request

from app.api.v1.endpoints import oidc as oidc_endpoints
from app.api.v1.endpoints.oidc import (
    LEGACY_FRONTEND,
    REACT_FRONTEND,
    _frontend_url,
    _request_frontend,
)
from app.core.auth_cookies import AUTH_CLIENT_HEADER, REFRESH_COOKIE_NAME
from app.core.cache import InMemoryCache
from app.core.config import settings
from app.core.database import get_session
from app.core.oidc import oauth
from app.core.security import verify_token
from app.main import app
from app.models.user import User


class _TicketCache:
    def __init__(self) -> None:
        self.values: dict[str, object] = {}

    def get(self, key: str):
        return self.values.get(key)

    def getdel(self, key: str):
        return self.values.pop(key, None)

    def set(self, key: str, value: object, ex: int | None = None) -> None:  # noqa: ARG002
        self.values[key] = value

    def delete(self, key: str) -> None:
        self.values.pop(key, None)


@pytest.fixture
def db_user(tmp_path):
    """A real user in a file database, for /exchange, which now mints tokens."""
    engine = create_engine(
        f"sqlite:///{tmp_path / 'oidc.db'}",
        connect_args={"check_same_thread": False},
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
        yield SimpleNamespace(id=user_id, engine=engine)
    finally:
        app.dependency_overrides.pop(get_session, None)
        engine.dispose()


def _ticket(user_id, frontend: str = REACT_FRONTEND, app_challenge=None) -> dict:
    return {
        "user_id": str(user_id),
        "user": {"id": str(user_id), "email": "person@example.com"},
        "frontend": frontend,
        "app_challenge": app_challenge,
    }


def _openapi_operation(path: str, method: str) -> dict:
    return app.openapi()["paths"][path][method]


def _request(referer: str | None = None) -> Request:
    headers = [(b"host", b"journiv.example")]
    if referer:
        headers.append((b"referer", referer.encode()))
    return Request(
        {
            "type": "http",
            "http_version": "1.1",
            "method": "GET",
            "scheme": "https",
            "path": "/api/v1/auth/oidc/login",
            "raw_path": b"/api/v1/auth/oidc/login",
            "query_string": b"",
            "headers": headers,
            "server": ("journiv.example", 443),
            "client": ("127.0.0.1", 1234),
        }
    )


def test_oidc_exchange_openapi_requires_typed_ticket_body():
    operation = _openapi_operation("/api/v1/auth/oidc/exchange", "post")
    request_body = operation["requestBody"]

    assert request_body["required"] is True
    schema = request_body["content"]["application/json"]["schema"]
    assert schema == {"$ref": "#/components/schemas/OidcTicketExchangeRequest"}

    model = app.openapi()["components"]["schemas"]["OidcTicketExchangeRequest"]
    assert model["required"] == ["ticket"]
    assert model["properties"]["ticket"]["type"] == "string"
    # A well-formed but unknown/expired ticket is 400; a missing or malformed
    # body is standard FastAPI request validation (422).
    assert "400" in operation["responses"]
    assert "422" in operation["responses"]


def test_oidc_redirect_endpoints_document_their_runtime_status():
    login_responses = _openapi_operation("/api/v1/auth/oidc/login", "get")["responses"]
    callback_responses = _openapi_operation("/api/v1/auth/oidc/callback", "get")[
        "responses"
    ]

    assert "302" in login_responses
    assert "200" not in login_responses
    assert "307" in callback_responses
    assert "200" not in callback_responses


def test_oidc_frontend_target_is_limited_to_same_origin_legacy_referrers():
    assert _request_frontend(_request()) == REACT_FRONTEND
    assert (
        _request_frontend(_request("https://journiv.example/legacy/settings"))
        == LEGACY_FRONTEND
    )
    assert (
        _request_frontend(_request("https://attacker.example/legacy/settings"))
        == REACT_FRONTEND
    )


def test_oidc_frontend_urls_use_only_fixed_react_or_legacy_paths(monkeypatch):
    monkeypatch.setattr(settings, "domain_name", "journiv.example")
    monkeypatch.setattr(settings, "domain_scheme", "https")
    request = _request()

    assert (
        _frontend_url(request, REACT_FRONTEND, "/oidc-finish?ticket=t")
        == "https://journiv.example/oidc-finish?ticket=t"
    )
    assert (
        _frontend_url(request, LEGACY_FRONTEND, "/oidc-finish?ticket=t")
        == "https://journiv.example/legacy/oidc-finish?ticket=t"
    )
    assert (
        _frontend_url(request, "untrusted", "/login?logout=success")
        == "https://journiv.example/login?logout=success"
    )


def test_oidc_exchange_preserves_single_use_ticket_behavior(monkeypatch, db_user):
    cache = _TicketCache()
    cache.set("ticket:one-time", _ticket(db_user.id))
    monkeypatch.setattr(settings, "oidc_enabled", True)
    app.state.cache = cache
    client = TestClient(app)

    response = client.post("/api/v1/auth/oidc/exchange", json={"ticket": "one-time"})
    assert response.status_code == 200
    assert verify_token(response.json()["access_token"], "access")["sub"] == str(
        db_user.id
    )

    replay = client.post("/api/v1/auth/oidc/exchange", json={"ticket": "one-time"})
    assert replay.status_code == 400
    assert replay.json()["detail"] == "Invalid or expired ticket"


def test_oidc_exchange_sets_refresh_cookie(monkeypatch, db_user):
    cache = _TicketCache()
    cache.set("ticket:cookie-ticket", _ticket(db_user.id))
    monkeypatch.setattr(settings, "oidc_enabled", True)
    monkeypatch.setattr(settings, "domain_scheme", "http")
    app.state.cache = cache
    client = TestClient(app)

    response = client.post(
        "/api/v1/auth/oidc/exchange",
        json={"ticket": "cookie-ticket"},
        headers={AUTH_CLIENT_HEADER: "pwa"},
    )
    assert response.status_code == 200
    assert "refresh_token" not in response.json()
    claims = verify_token(response.cookies[REFRESH_COOKIE_NAME], "refresh")
    assert claims["tv"] == 0
    assert claims["cid"] == "pwa"
    set_cookie = response.headers["set-cookie"]
    assert "HttpOnly" in set_cookie
    assert "access_token" not in set_cookie.split("=")[0]


def test_oidc_exchange_preserves_legacy_refresh_token_contract(monkeypatch, db_user):
    cache = _TicketCache()
    cache.set("ticket:legacy-ticket", _ticket(db_user.id))
    monkeypatch.setattr(settings, "oidc_enabled", True)
    app.state.cache = cache

    response = TestClient(app).post(
        "/api/v1/auth/oidc/exchange", json={"ticket": "legacy-ticket"}
    )

    assert response.status_code == 200
    assert verify_token(response.json()["refresh_token"], "refresh")["cid"] == "legacy"
    assert response.cookies.get(REFRESH_COOKIE_NAME) is None


def test_oidc_exchange_rejects_invalid_body_with_422(monkeypatch, db_user):
    monkeypatch.setattr(settings, "oidc_enabled", True)
    app.state.cache = _TicketCache()
    client = TestClient(app)

    for payload in ({}, {"ticket": ""}, {"ticket": None}, {"ticket": 123}):
        response = client.post("/api/v1/auth/oidc/exchange", json=payload)
        assert response.status_code == 422, payload
        assert response.json()["error"] == "validation_error"

    malformed = client.post(
        "/api/v1/auth/oidc/exchange",
        content="not-json",
        headers={"content-type": "application/json"},
    )
    assert malformed.status_code == 422
    assert malformed.json()["error"] == "validation_error"


def test_oidc_exchange_single_use_under_concurrency(monkeypatch, db_user):
    cache = InMemoryCache()
    cache.set("ticket:concurrent-ticket", _ticket(db_user.id), ex=60)
    monkeypatch.setattr(settings, "oidc_enabled", True)
    app.state.cache = cache

    workers = 8
    barrier = threading.Barrier(workers)

    def _attempt() -> int:
        client = TestClient(app)
        barrier.wait()
        resp = client.post(
            "/api/v1/auth/oidc/exchange", json={"ticket": "concurrent-ticket"}
        )
        return resp.status_code

    with ThreadPoolExecutor(max_workers=workers) as pool:
        statuses = list(pool.map(lambda _: _attempt(), range(workers)))

    assert statuses.count(200) == 1
    assert statuses.count(400) == workers - 1


def test_oidc_exchange_invalid_ticket_logs_without_ticket_value(monkeypatch, db_user):
    monkeypatch.setattr(settings, "oidc_enabled", True)
    app.state.cache = InMemoryCache()
    logged_errors: list[str] = []

    def _capture_error(message: str, **_kwargs) -> None:
        logged_errors.append(message)

    monkeypatch.setattr(oidc_endpoints, "log_error", _capture_error)

    secret_ticket = "sensitive-invalid-ticket-999"
    response = TestClient(app).post(
        "/api/v1/auth/oidc/exchange", json={"ticket": secret_ticket}
    )

    assert response.status_code == 400
    assert response.json()["detail"] == "Invalid or expired ticket"
    assert logged_errors == ["Invalid or expired OIDC ticket"]
    assert all(secret_ticket not in msg for msg in logged_errors)


def test_oidc_callback_redacts_ticket_from_logs_and_consumes_state(monkeypatch):
    cache = InMemoryCache()
    state_value = "secret-oidc-state-123"
    nonce_value = "secret-oidc-nonce-456"
    cache.set(
        f"oidc:{state_value}",
        {"nonce": nonce_value, "verifier": "pkce-verifier", "frontend": REACT_FRONTEND},
        ex=180,
    )

    fake_provider = SimpleNamespace(
        server_metadata={"issuer": "https://idp.example"},
    )

    async def _authorize_access_token(_request, code_verifier: str):
        assert code_verifier == "pkce-verifier"
        return {
            "id_token_claims": {
                "iss": "https://idp.example",
                "sub": "oidc-sub-1",
                "email": "person@example.com",
                "email_verified": True,
                "name": "Test Person",
                "nonce": nonce_value,
            }
        }

    fake_provider.authorize_access_token = _authorize_access_token

    now = datetime.now(timezone.utc)
    fake_user = SimpleNamespace(
        id="user-123",
        email="person@example.com",
        name="Test Person",
        is_active=True,
        token_version=0,
        created_at=now,
        updated_at=now,
    )

    class _FakeUserService:
        def __init__(self, _session) -> None:
            pass

        def is_first_user(self) -> bool:
            return False

        def get_or_create_user_from_oidc(self, **_kwargs):
            return fake_user

        def get_user_timezone(self, _user_id) -> str:
            return "UTC"

    logged_info: list[str] = []
    logged_errors: list[str] = []
    logged_actions: list[tuple[str, str]] = []

    monkeypatch.setattr(oidc_endpoints, "log_info", lambda msg, **_kw: logged_info.append(msg))
    monkeypatch.setattr(oidc_endpoints, "log_error", lambda msg, **_kw: logged_errors.append(msg))
    monkeypatch.setattr(
        oidc_endpoints,
        "log_user_action",
        lambda email, action, **_kw: logged_actions.append((email, action)),
    )
    monkeypatch.setattr(oidc_endpoints, "UserService", _FakeUserService)
    monkeypatch.setattr(oauth, "journiv_oidc", fake_provider, raising=False)
    monkeypatch.setattr(settings, "oidc_enabled", True)
    monkeypatch.setattr(settings, "disable_signup", False)
    monkeypatch.setattr(settings, "domain_name", "journiv.example")
    monkeypatch.setattr(settings, "domain_scheme", "https")
    app.state.cache = cache

    def _override_session():
        yield object()

    app.dependency_overrides[get_session] = _override_session
    try:
        client = TestClient(app)
        response = client.get(
            f"/api/v1/auth/oidc/callback?state={state_value}&code=auth-code",
            follow_redirects=False,
        )
        replay = client.get(
            f"/api/v1/auth/oidc/callback?state={state_value}&code=auth-code",
            follow_redirects=False,
        )
    finally:
        app.dependency_overrides.pop(get_session, None)

    assert response.status_code == 307
    location = response.headers["location"]
    parsed = urlparse(location)
    ticket = parse_qs(parsed.query)["ticket"][0]
    assert parsed.path == "/oidc-finish"
    assert ticket

    # Login audit and info logs are preserved, without leaking ticket/state/nonce
    assert logged_actions == [("person@example.com", "logged in via OIDC")]
    assert any("https://journiv.example/oidc-finish" in msg for msg in logged_info)
    for msg in logged_info + logged_errors:
        assert ticket not in msg
        assert state_value not in msg
        assert nonce_value not in msg

    # State was consumed atomically on first callback, so replay fails with
    # 400: a page a person can read in the login window, not raw JSON
    assert replay.status_code == 400
    assert replay.headers["content-type"].startswith("text/html")
    assert "Sign-in expired" in replay.text
    assert "journiv://" not in replay.text
    assert logged_errors == ["Invalid or expired OIDC state"]
