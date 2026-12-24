"""The invitation limit counts per person, whatever the journal or URL."""

import uuid

from fastapi import FastAPI, Request
from slowapi import Limiter
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address
from starlette.responses import JSONResponse
from starlette.testclient import TestClient

from app.core import rate_limiting


def test_every_spelling_and_route_shares_one_count(monkeypatch):
    monkeypatch.setattr(rate_limiting, "limiter", Limiter(key_func=get_remote_address))
    monkeypatch.setattr(rate_limiting.settings, "rate_limiting_enabled", True)
    monkeypatch.setattr(rate_limiting, "get_rate_limit", lambda *_: "3/hour")
    app = FastAPI()
    app.state.limiter = rate_limiting.limiter
    app.add_exception_handler(
        RateLimitExceeded, lambda _request, _exc: JSONResponse({}, status_code=429)
    )

    @app.post("/journals/{journal_id}/members")
    @rate_limiting.sharing_rate_limit("invite")
    def core(request: Request, journal_id: uuid.UUID):
        return {}

    @app.post("/plus/journals/{journal_id}/members")
    @rate_limiting.sharing_rate_limit("invite")
    def plus(request: Request, journal_id: uuid.UUID):
        return {}

    client = TestClient(app)
    journal = "abcdefab-0000-4000-8000-00000000000a"
    urls = [
        f"/journals/{journal}/members",
        f"/journals/{journal.upper()}/members",
        f"/plus/journals/{journal}/members",
        f"/journals/{uuid.uuid4()}/members",
    ]
    assert [client.post(url).status_code for url in urls] == [200, 200, 200, 429]
