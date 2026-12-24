"""The mobile app's CORS policy, separate from CORS_ORIGINS."""

import pytest
from fastapi import FastAPI, Response
from fastapi.testclient import TestClient
from starlette.middleware.sessions import SessionMiddleware

from app.core.config import settings
from app.core.cors import (
    MOBILE_CORS_ORIGINS,
    OriginDispatchCORSMiddleware,
    add_cors_middleware,
)

ADMIN_ORIGIN = "https://journal.example.com"
APP_HEADERS = "authorization, content-type, x-journiv-features, x-journiv-app-version"


def _app(admin_origins: list[str] | None) -> TestClient:
    app = FastAPI()
    add_cors_middleware(app, admin_origins)

    @app.get("/api/v1/thing")
    def thing() -> dict[str, str]:
        return {"status": "ok"}

    return TestClient(app)


def _preflight(client: TestClient, origin: str, headers: str = APP_HEADERS):
    return client.options(
        "/api/v1/thing",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": headers,
        },
    )


@pytest.mark.parametrize("origin", sorted(MOBILE_CORS_ORIGINS))
@pytest.mark.parametrize("admin_origins", [None, [ADMIN_ORIGIN]])
def test_mobile_preflight_allows_the_app_headers_without_credentials(
    origin, admin_origins
):
    response = _preflight(_app(admin_origins), origin)

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == origin
    assert "access-control-allow-credentials" not in response.headers
    allowed = response.headers["access-control-allow-headers"].lower()
    for header in ("authorization", "x-journiv-features", "x-journiv-app-version"):
        assert header in allowed


def test_mobile_response_exposes_download_headers():
    response = _app(None).get(
        "/api/v1/thing", headers={"Origin": "capacitor://localhost"}
    )

    assert response.headers["access-control-allow-origin"] == "capacitor://localhost"
    assert "access-control-allow-credentials" not in response.headers
    exposed = response.headers["access-control-expose-headers"].lower()
    assert "content-disposition" in exposed
    assert "content-range" in exposed


def test_admin_origins_keep_credentials_and_get_the_features_header():
    response = _preflight(
        _app([ADMIN_ORIGIN]), ADMIN_ORIGIN, "authorization, x-journiv-features"
    )

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == ADMIN_ORIGIN
    assert response.headers["access-control-allow-credentials"] == "true"


def test_admin_policy_does_not_allow_the_app_version_header():
    response = _preflight(_app([ADMIN_ORIGIN]), ADMIN_ORIGIN, "x-journiv-app-version")

    assert response.status_code == 400


def test_unknown_origin_gets_no_cors_headers_when_cors_is_off():
    client = _app(None)

    simple = client.get("/api/v1/thing", headers={"Origin": "https://other.example"})
    assert simple.status_code == 200
    assert "access-control-allow-origin" not in simple.headers

    preflight = _preflight(client, "https://other.example")
    assert "access-control-allow-origin" not in preflight.headers


def test_unknown_origin_is_refused_when_cors_is_on():
    response = _preflight(_app([ADMIN_ORIGIN]), "https://other.example")

    assert response.status_code == 400
    assert "access-control-allow-origin" not in response.headers


def test_mobile_origins_never_reach_the_admin_policy():
    """A mobile origin listed in CORS_ORIGINS still gets no credentials."""
    response = _preflight(_app(["capacitor://localhost"]), "capacitor://localhost")

    assert "access-control-allow-credentials" not in response.headers


def test_the_real_app_answers_a_mobile_preflight():
    from app.main import app

    response = _preflight(TestClient(app), "capacitor://localhost")

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "capacitor://localhost"


def test_session_cookie_follows_the_public_scheme():
    from app.main import app

    session = next(m for m in app.user_middleware if m.cls is SessionMiddleware)
    assert session.kwargs["https_only"] == (settings.domain_scheme == "https")


@pytest.mark.parametrize("headers", [{}, {"Origin": "https://elsewhere.example"}])
def test_responses_vary_on_origin_without_cors_origins(headers):
    """Without ENABLE_CORS a response can still differ by Origin (the app's
    origins get CORS headers), so caches must key on it."""
    response = _app(None).get("/api/v1/thing", headers=headers)

    assert "origin" in response.headers.get("vary", "").lower()
    assert "access-control-allow-origin" not in response.headers


def test_vary_origin_is_not_repeated():
    app = FastAPI()
    add_cors_middleware(app, None)

    @app.get("/api/v1/varied")
    def varied(response: Response) -> dict[str, str]:
        response.headers["Vary"] = "Accept-Encoding, Origin"
        return {"status": "ok"}

    response = TestClient(app).get("/api/v1/varied")

    values = [v.strip() for v in response.headers["vary"].split(",")]
    assert values.count("Origin") == 1


async def test_vary_origin_when_the_app_sends_no_headers_list():
    async def bare_app(scope, receive, send):
        await send({"type": "http.response.start", "status": 204})
        await send({"type": "http.response.body", "body": b""})

    sent: list[dict] = []

    async def receive():
        return {"type": "http.request"}

    async def send(message):
        sent.append(message)

    middleware = OriginDispatchCORSMiddleware(bare_app, admin_origins=None)
    await middleware({"type": "http", "method": "GET", "headers": []}, receive, send)

    assert (b"vary", b"Origin") in sent[0]["headers"]
