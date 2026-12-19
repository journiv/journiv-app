"""
Content Security Policy (CSP) middleware for FastAPI.
Provides comprehensive security headers for the Journiv web application.
"""
from typing import Optional

from fastapi import Request
from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.csp_config import get_csp_config


class CSPMiddleware:
    """
    Content Security Policy middleware for FastAPI.

    Implements comprehensive security headers including:
    - Content Security Policy (CSP)
    - Other security headers (HSTS, X-Frame-Options, etc.)
    - Environment-specific configurations

    This is plain ASGI middleware. Starlette's BaseHTTPMiddleware raises "No
    response returned" when a client disconnects before a file starts sending.
    """

    def __init__(
        self,
        app: ASGIApp,
        environment: str = "development",
        enable_csp: bool = True,
        enable_hsts: bool = True,
        enable_csp_reporting: bool = False,
        csp_report_uri: Optional[str] = None,
    ):
        self.app = app
        self.environment = environment
        self.csp_config = get_csp_config(environment)

        # Override config with explicit parameters if provided
        if enable_csp is not None:
            self.csp_config._config["enable_csp"] = enable_csp
        if enable_hsts is not None:
            self.csp_config._config["enable_hsts"] = enable_hsts
        if enable_csp_reporting is not None:
            self.csp_config._config["enable_csp_reporting"] = enable_csp_reporting
        if csp_report_uri is not None:
            self.csp_config._config["csp_report_uri"] = csp_report_uri

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        """Process request and add security headers."""
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        request = Request(scope)

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                message.setdefault("headers", [])
                self._add_security_headers(request, MutableHeaders(scope=message))
            await send(message)

        await self.app(scope, receive, send_with_headers)

    def _add_security_headers(self, request: Request, headers: MutableHeaders) -> None:
        """Add comprehensive security headers to the response."""

        # Get base URL for CSP policy
        base_url = f"{request.url.scheme}://{request.url.netloc}"

        # Get security headers from config
        security_headers = self.csp_config.get_security_headers(base_url)

        # Add all security headers
        for header_name, header_value in security_headers.items():
            headers[header_name] = header_value

        # Files under /media are user-uploaded. Serve them so they can never run
        # as script on the app origin (stored XSS), even if a crafted file was
        # stored before imports were restricted. `sandbox` blocks script on a
        # direct navigation; `<img>`/`<video>` embedding ignores a response's own
        # CSP, so inline display still works.
        if request.url.path.startswith("/media/"):
            headers["Content-Security-Policy"] = "default-src 'none'; sandbox"
            headers["X-Content-Type-Options"] = "nosniff"
            headers["X-Frame-Options"] = "DENY"
            return

        # Published embed pages must be frameable by third-party sites.
        if request.url.path.startswith("/pub/") and request.query_params.get("embed") == "1":
            csp_value = headers.get("Content-Security-Policy")
            if csp_value:
                directives = []
                for directive in csp_value.split(";"):
                    normalized = directive.strip()
                    if not normalized or normalized.startswith("frame-ancestors "):
                        continue
                    directives.append(normalized)
                directives.append("frame-ancestors *")
                headers["Content-Security-Policy"] = "; ".join(directives)

            if "X-Frame-Options" in headers:
                del headers["X-Frame-Options"]


def create_csp_middleware(
    environment: str = "development",
    enable_csp: bool = True,
    enable_hsts: bool = True,
    enable_csp_reporting: bool = False,
    csp_report_uri: Optional[str] = None,
):
    """
    Factory function to create CSP middleware with configuration.

    Args:
        environment: Environment (development/production)
        enable_csp: Enable Content Security Policy
        enable_hsts: Enable HTTP Strict Transport Security
        enable_csp_reporting: Enable CSP violation reporting
        csp_report_uri: URI for CSP violation reports

    Returns:
        CSPMiddleware class configured with parameters
    """
    class ConfiguredCSPMiddleware(CSPMiddleware):
        def __init__(self, app):
            super().__init__(
                app=app,
                environment=environment,
                enable_csp=enable_csp,
                enable_hsts=enable_hsts,
                enable_csp_reporting=enable_csp_reporting,
                csp_report_uri=csp_report_uri,
            )

    return ConfiguredCSPMiddleware
