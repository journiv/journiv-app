"""Cross-origin request policies.

Two policies, chosen per request by its `Origin` header:

- **Mobile**: the Journiv app's fixed WebView origins. Always on, never sends
  credentials (the app authenticates with a bearer token), and independent of
  `ENABLE_CORS`, `CORS_ORIGINS` and the trusted hosts.
- **Admin**: `CORS_ORIGINS` when `ENABLE_CORS` is true, with credentials, as
  before. The mobile policy wins for the app's two origins, even if they are
  listed there.

Starlette's `CORSMiddleware` answers a preflight it doesn't allow with a 400
and never calls the app inside it, so two instances can't be stacked; one
dispatcher picks the right instance instead.
"""

from typing import Any, Final, Sequence, cast

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

# Browser media elements use byte-range requests to load video metadata and
# seek without downloading the entire file. Keep these headers explicit so
# cross-origin Flutter web/PWA clients can use the signed media endpoints.
#
# A request header must be allowed here before any client sends it: a
# preflight that asks for an unlisted header fails, and with it every request
# from that client. The mobile app supports the last 3 server releases, so a
# header it will send has to be on this list at least that long before.
# `X-Journiv-Features` is listed ahead of use for shared journals.
CORS_ALLOW_HEADERS: Final[tuple[str, ...]] = (
    "Authorization",
    "Content-Type",
    "Accept",
    "Origin",
    "X-Requested-With",
    "X-Journiv-Client",
    "X-Journiv-Features",
    "Idempotency-Key",
    "Range",
)

CORS_EXPOSE_HEADERS: Final[tuple[str, ...]] = (
    "Accept-Ranges",
    "Content-Length",
    "Content-Range",
)

CORS_ALLOW_METHODS: Final[tuple[str, ...]] = (
    "GET",
    "POST",
    "PUT",
    "DELETE",
    "PATCH",
    "OPTIONS",
)

# The Capacitor WebView origins (iOS and Android). The app pins them in
# `mobile/capacitor.config.ts`; changing one there needs a server release here
# first.
MOBILE_CORS_ORIGINS: Final[frozenset[str]] = frozenset(
    {"capacitor://localhost", "https://localhost"}
)

MOBILE_CORS_ALLOW_HEADERS: Final[tuple[str, ...]] = (
    *CORS_ALLOW_HEADERS,
    "X-Journiv-App-Version",
)

MOBILE_CORS_EXPOSE_HEADERS: Final[tuple[str, ...]] = (
    *CORS_EXPOSE_HEADERS,
    "Content-Disposition",
    "Idempotent-Replayed",
)


class OriginDispatchCORSMiddleware:
    """Apply the mobile or the admin CORS policy, chosen by `Origin`."""

    def __init__(self, app: ASGIApp, admin_origins: Sequence[str] | None) -> None:
        self.app = app
        self.mobile = CORSMiddleware(
            app,
            allow_origins=sorted(MOBILE_CORS_ORIGINS),
            allow_credentials=False,
            allow_methods=CORS_ALLOW_METHODS,
            allow_headers=MOBILE_CORS_ALLOW_HEADERS,
            expose_headers=MOBILE_CORS_EXPOSE_HEADERS,
            max_age=3600,
        )
        self.admin = (
            CORSMiddleware(
                app,
                allow_origins=list(admin_origins),
                allow_credentials=True,
                allow_methods=CORS_ALLOW_METHODS,
                allow_headers=CORS_ALLOW_HEADERS,
                expose_headers=CORS_EXPOSE_HEADERS,
                max_age=3600,
            )
            if admin_origins is not None
            else None
        )

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        origin = Headers(scope=scope).get("origin")
        if origin in MOBILE_CORS_ORIGINS:
            await self.mobile(scope, receive, send)
        elif self.admin is not None:
            await self.admin(scope, receive, send)
        else:
            # The response depends on Origin (the app's origins get CORS
            # headers), so say so on every response, as CORSMiddleware does.
            # Otherwise a caching proxy can hand the app a copy without them.
            async def send_with_vary(message: Message) -> None:
                if message["type"] == "http.response.start":
                    message.setdefault("headers", [])  # optional in ASGI
                    headers = MutableHeaders(scope=message)
                    values = [
                        value.strip().lower()
                        for line in headers.getlist("Vary")
                        for value in line.split(",")
                    ]
                    if "origin" not in values and "*" not in values:
                        headers.append("Vary", "Origin")
                await send(message)

            await self.app(scope, receive, send_with_vary)


def add_cors_middleware(app: FastAPI, origins: Sequence[str] | None) -> None:
    """Configure the cross-origin policies.

    `origins` is `CORS_ORIGINS` when `ENABLE_CORS` is true, otherwise None
    (same-origin web app; only the mobile policy applies).
    """
    app.add_middleware(cast(Any, OriginDispatchCORSMiddleware), admin_origins=origins)
