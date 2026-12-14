"""Middleware that reports how long a response took to start."""
import time

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send


class ProcessTimeMiddleware:
    """Add an X-Process-Time header, in seconds, to every HTTP response.

    This is plain ASGI middleware for the same reason as CSPMiddleware.
    """

    def __init__(self, app: ASGIApp):
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        start_time = time.time()

        async def send_with_time(message: Message) -> None:
            if message["type"] == "http.response.start":
                message.setdefault("headers", [])
                headers = MutableHeaders(scope=message)
                headers["X-Process-Time"] = str(time.time() - start_time)
            await send(message)

        await self.app(scope, receive, send_with_time)
