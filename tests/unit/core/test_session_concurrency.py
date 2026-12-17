"""More simultaneous requests than database connections must not freeze the server."""

import asyncio
from typing import Annotated

import httpx
from fastapi import Depends, FastAPI
from sqlmodel import Session, create_engine, text

from app.core import database


async def test_requests_beyond_the_session_limit_wait_their_turn(tmp_path, monkeypatch):
    # A short timeout makes a blocked pool fail the test instead of hanging it.
    engine = create_engine(
        f"sqlite:///{tmp_path / 'test.db'}",
        connect_args={"check_same_thread": False},
        pool_size=2,
        max_overflow=0,
        pool_timeout=1,
    )
    monkeypatch.setattr(database, "engine", engine)
    monkeypatch.setattr(database, "_request_session_slots", asyncio.Semaphore(2), raising=False)

    app = FastAPI()

    @app.get("/")
    async def read(session: Annotated[Session, Depends(database.get_session)]):
        session.execute(text("SELECT 1"))
        await asyncio.sleep(0.01)
        return "ok"

    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        responses = await asyncio.gather(*(client.get("/") for _ in range(12)))

    assert [response.status_code for response in responses] == [200] * 12
    assert engine.pool.checkedout() == 0
    engine.dispose()


def test_pool_never_blocks_the_event_loop():
    # Code that opens its own session is not limited by the request slots, so
    # the pool has to hand out an extra connection instead of waiting for one.
    assert getattr(database.engine.pool, "_max_overflow", -1) == -1


def test_media_endpoints_use_one_session_per_request():
    from app.api.v1.endpoints import media

    def session_dependencies(dependant):
        for child in dependant.dependencies:
            if "session" in getattr(child.call, "__name__", ""):
                yield child.call
            yield from session_dependencies(child)

    assert media.router.routes
    for route in media.router.routes:
        assert len(set(session_dependencies(route.dependant))) <= 1, route.path
