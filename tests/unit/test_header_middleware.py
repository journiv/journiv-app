"""Tests for the middleware that adds headers to every response."""
import asyncio
import logging

import pytest
from starlette.applications import Starlette
from starlette.responses import FileResponse, PlainTextResponse
from starlette.routing import Route
from starlette.testclient import TestClient

from app.middleware.csp_middleware import create_csp_middleware
from app.middleware.process_time import ProcessTimeMiddleware
from app.middleware.request_logging import RequestLoggingMiddleware


@pytest.fixture
def app(tmp_path):
    asset = tmp_path / "asset.js"
    asset.write_text("console.log('hello')")

    async def text(request):
        return PlainTextResponse("ok")

    async def file(request):
        return FileResponse(asset)

    async def broken(request):
        raise ValueError("broken")

    application = Starlette(
        routes=[
            Route("/text", text),
            Route("/pub/post", text),
            Route("/file", file),
            Route("/media/{user}/images/x.html", text),
            Route("/broken", broken),
        ]
    )
    application.add_middleware(RequestLoggingMiddleware)
    application.add_middleware(create_csp_middleware(environment="production"))
    application.add_middleware(ProcessTimeMiddleware)
    return application


def request_and_disconnect(application, path):
    """Request a path as a client that has already gone away."""
    sent = []

    async def receive():
        return {"type": "http.disconnect"}

    async def send(message):
        await asyncio.sleep(0)
        sent.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "server": ("testserver", 80),
        "client": ("testclient", 1234),
        "path": path,
        "raw_path": path.encode(),
        "root_path": "",
        "query_string": b"",
        "headers": [(b"host", b"testserver")],
    }
    asyncio.run(application(scope, receive, send))
    return sent


def test_disconnecting_during_a_file_is_not_an_error(app, caplog):
    with caplog.at_level(logging.INFO):
        sent = request_and_disconnect(app, "/file")

    # Proves the file really was abandoned; otherwise this test shows nothing.
    assert not any(
        message["type"] == "http.response.body" and not message.get("more_body")
        for message in sent
    )
    assert not [r for r in caplog.records if r.levelno >= logging.ERROR]


@pytest.mark.parametrize("path", ["/text", "/file", "/missing"])
def test_headers_are_on_every_response(app, path):
    response = TestClient(app).get(path)

    assert float(response.headers["x-process-time"]) >= 0
    assert response.headers["x-frame-options"]
    assert "frame-ancestors" in response.headers["content-security-policy"]


def test_published_embeds_can_be_framed(app):
    client = TestClient(app)

    embed = client.get("/pub/post?embed=1").headers
    assert "x-frame-options" not in embed
    assert embed["content-security-policy"].endswith("frame-ancestors *")

    page = client.get("/pub/post").headers
    assert "x-frame-options" in page
    assert "frame-ancestors *" not in page["content-security-policy"]


def test_real_errors_still_surface(app, caplog):
    with pytest.raises(ValueError, match="broken"):
        TestClient(app).get("/broken")

    assert any(r.message == "Request failed with exception" for r in caplog.records)


def test_media_files_cannot_run_as_script(app):
    headers = TestClient(app).get("/media/u/images/x.html").headers

    # A direct navigation to an imported file is sandboxed with no script.
    assert headers["content-security-policy"] == "default-src 'none'; sandbox"
    assert headers["x-content-type-options"] == "nosniff"
    assert headers["x-frame-options"] == "DENY"
    # The app-wide policy, which allows inline scripts, must not apply here.
    assert "unsafe-inline" not in headers["content-security-policy"]
