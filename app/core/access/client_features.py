"""Clients without sharing support see only their own journals (sharing plan §5.10).

Clients that understand shared journals send ``X-Journiv-Features: sharing_v1``
on every request. Without it (the legacy Flutter client, mobile builds from
before sharing) the access layer treats the caller as having no memberships,
so lists, the timeline, the calendar and search show only their own content.
In a journal they own, that leaves out what other members wrote: such a client
would show it as theirs, and every edit would fail.

This is a display guard for old clients, not security: it only ever shows
less. Work outside a request (exports, sync, Celery tasks) sees everything
the user may see.
"""

from contextlib import contextmanager
from contextvars import ContextVar
from typing import Iterator

from sqlalchemy import Boolean, ColumnElement, literal
from starlette.types import ASGIApp, Receive, Scope, Send

FEATURES_HEADER = "x-journiv-features"
SHARING_FEATURE = "sharing_v1"

_memberships_shown: ContextVar[bool] = ContextVar("journiv_memberships_shown", default=True)


def memberships_shown() -> bool:
    """Whether the current caller's journal memberships count."""
    return _memberships_shown.get()


@contextmanager
def all_memberships_shown() -> Iterator[None]:
    """For work whose result outlives the request (stored statistics, exports
    and sync runs done in the request when there is no worker): it must not
    depend on which client happened to start it."""
    token = _memberships_shown.set(True)
    try:
        yield
    finally:
        _memberships_shown.reset(token)


def memberships_condition() -> ColumnElement[bool]:
    """AND this into any condition that reaches journals through a membership.

    A bound value, not true()/false(): SQLAlchemy folds and_(..., false())
    into a bare constant, which would strip a join's ON clause."""
    return literal(memberships_shown(), Boolean)


def client_supports_sharing(header_value: str | None) -> bool:
    if not header_value:
        return False
    return SHARING_FEATURE in {part.strip().lower() for part in header_value.split(",")}


class ClientFeaturesMiddleware:
    """Sets, for each HTTP request, whether memberships count (pure ASGI, so
    the value reaches the endpoint and its threadpool calls)."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        header = None
        for name, value in scope.get("headers") or ():
            if name.decode("latin-1").lower() == FEATURES_HEADER:
                header = value.decode("latin-1")
                break
        token = _memberships_shown.set(client_supports_sharing(header))
        try:
            await self.app(scope, receive, send)
        finally:
            _memberships_shown.reset(token)


def count_memberships_for_this_request() -> None:
    """For a request whose access was already granted another way: a signed
    media URL was issued to a client that could see the media, and an
    ``<img>`` or ``<video>`` load can't send X-Journiv-Features. The
    middleware resets the value when the request ends."""
    _memberships_shown.set(True)
