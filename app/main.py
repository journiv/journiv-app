"""
Main FastAPI application for Journiv.
"""

import socket
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, cast
from urllib.parse import urlparse

from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse
from starlette.middleware.sessions import SessionMiddleware
from starlette.staticfiles import StaticFiles

from app.api.v1.api import api_router
from app.api.v1.endpoints import public
from app.core.access.client_features import ClientFeaturesMiddleware
from app.core.cache import create_cache
from app.core.config import settings
from app.core.cors import add_cors_middleware
from app.core.database import init_db
from app.core.exceptions import (
    EntryNotFoundError,
    FileTooLargeError,
    FileValidationError,
    InvalidCredentialsError,
    InvalidFileTypeError,
    JournalNotFoundError,
    JournivAppException,
    MediaNotFoundError,
    MoodNotFoundError,
    PromptNotFoundError,
    TagNotFoundError,
    UnauthorizedError,
    UserAlreadyExistsError,
    UserNotFoundError,
)
from app.core.http_client import close_http_client
from app.core.logging_config import log_error, log_info, log_warning, setup_logging
from app.core.rate_limiting import limiter, rate_limit_exceeded_handler
from app.frontend import frontend_router
from app.middleware.compression import MediaSafeGZipMiddleware
from app.middleware.csp_middleware import create_csp_middleware
from app.middleware.process_time import ProcessTimeMiddleware
from app.middleware.request_logging import RequestLoggingMiddleware, request_id_ctx
from app.plus import plus_public_router

# -----------------------------------------------------------------------------
# Startup / Shutdown
# -----------------------------------------------------------------------------
setup_logging()


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Application lifespan events."""
    log_info("Starting up Journiv Service...")
    log_info(f"Journiv version: {settings.app_version}")
    try:
        init_db()
        log_info("Database initialization completed!")

        if settings.oidc_enabled:
            app.state.cache = create_cache(settings.redis_url)
            log_info("Cache initialization completed!")

        # Log Plus features availability
        try:
            from app.plus import PLUS_AVAILABLE, PLUS_MODE, PLUS_SERVICE_URL

            if PLUS_MODE == "proxy":
                from app.core import plus_sidecar

                plus_sidecar.refresh_in_background(PLUS_SERVICE_URL)

            if PLUS_AVAILABLE:
                log_info(f"Journiv Plus features available (mode: {PLUS_MODE})")
            else:
                log_warning(
                    "Journiv Plus features not available — "
                    "Plus .so not found in this image. "
                    "Deploy a Plus-enabled image or set PLUS_SERVICE_URL."
                )
        except Exception as e:
            log_warning(f"Could not check Plus features availability: {e}")

    except Exception as exc:
        log_error(exc)
        raise
    yield
    log_info("Shutting down Journiv Service...")
    try:
        await close_http_client()
        log_info("HTTP client closed")
    except Exception as exc:
        log_warning(f"Failed to close HTTP client: {exc}")

    try:
        from app.plus import PLUS_MODE

        if PLUS_MODE == "proxy":
            from app.plus._proxy import close_proxy_client

            await close_proxy_client()
            log_info("Plus proxy HTTP client closed")
    except Exception as exc:
        log_warning(f"Failed to close Plus proxy client: {exc}")


# -----------------------------------------------------------------------------
# App Initialization
# -----------------------------------------------------------------------------
docs_enabled = settings.environment != "production"

app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    description="A self-hosted private journal app with mood tracking, prompts, and analytics",
    openapi_url="/openapi.json" if docs_enabled else None,
    docs_url="/docs" if docs_enabled else None,
    redoc_url="/redoc" if docs_enabled else None,
    lifespan=lifespan,
)


# Expose the conventional root OpenAPI URL wherever the schema is served, and
# keep the historical /api/v1 alias working. Both stay off in production so the
# API surface is not enumerable there, matching /docs and /redoc. The React
# client is generated from a committed openapi.json at build time and never
# fetches either URL at runtime.
if docs_enabled:

    @app.get(f"{settings.api_v1_prefix}/openapi.json", include_in_schema=False)
    async def legacy_openapi_json():
        return JSONResponse(app.openapi())

# -----------------------------------------------------------------------------
# Middleware Configuration
# -----------------------------------------------------------------------------
# Rate Limiting
app.state.limiter = limiter
try:
    from slowapi.errors import RateLimitExceeded

    from app.core.rate_limiting import SLOWAPI_AVAILABLE

    if SLOWAPI_AVAILABLE:
        app.add_exception_handler(RateLimitExceeded, rate_limit_exceeded_handler)
        log_info("Rate limiting enabled with slowapi")
    else:
        log_warning("slowapi not available, rate limiting disabled")
except ImportError:
    log_warning("slowapi not available, rate limiting disabled")

# CORS
cors_enabled = bool(settings.enable_cors)
cors_origins = settings.cors_origins or []
# The mobile app's origins always get their own credential-free policy; they
# never join CORS_ORIGINS or the trusted hosts below.
add_cors_middleware(app, cors_origins if cors_enabled else None)
if cors_enabled:
    log_info(f"CORS enabled for origins: {cors_origins}")
else:
    log_info("CORS disabled (same-origin SPA mode); mobile app origins allowed")

# Best-effort domain fallback
if not settings.domain_name:
    try:
        settings.domain_name = socket.gethostname() or "localhost"
        log_info(
            f"DOMAIN_NAME not set; auto-detected hostname '{settings.domain_name}'"
        )
    except Exception:
        settings.domain_name = "localhost"
        log_warning(
            "DOMAIN_NAME not set and hostname auto-detect failed; defaulting to 'localhost'"
        )


def _extract_hostname(value: str) -> str:
    """Extract hostname from URL or domain string."""
    if not value:
        return ""
    parsed = urlparse(value if "://" in value else f"//{value}")
    if parsed.hostname:
        return parsed.hostname
    if parsed.path:
        return parsed.path.split(":", 1)[0]
    return ""


# Trusted Hosts
if settings.environment != "production":
    trusted_hosts = ["*"]
    log_info("TrustedHostMiddleware allowing all hosts in development environment.")
else:
    trusted_hosts = []
    if cors_enabled:
        for origin in cors_origins:
            hostname = _extract_hostname(origin)
            if hostname and hostname not in trusted_hosts:
                trusted_hosts.append(hostname)
        for loopback in ("localhost", "127.0.0.1"):
            if loopback not in trusted_hosts:
                trusted_hosts.append(loopback)
        if not [
            host for host in trusted_hosts if host not in {"localhost", "127.0.0.1"}
        ]:
            log_warning(
                "CORS enabled but no valid hostnames extracted from CORS_ORIGINS; allowing all hosts as fallback."
            )
            trusted_hosts = ["*"]
    else:
        domain_host = _extract_hostname(settings.domain_name)
        if domain_host and domain_host not in trusted_hosts:
            trusted_hosts.append(domain_host)
        for loopback in ("localhost", "127.0.0.1"):
            if loopback not in trusted_hosts:
                trusted_hosts.append(loopback)
        if not domain_host:
            log_warning(
                "DOMAIN_NAME not configured while CORS is disabled in production; allowing all hosts as fallback."
            )
            trusted_hosts = ["*"]

    if trusted_hosts != ["*"]:
        log_info(f"TrustedHostMiddleware allowed hosts: {trusted_hosts}")
    else:
        log_warning("TrustedHostMiddleware allowing all hosts.")

# GZip Middleware.
# This compresses responses (HTML, JSON, JS, CSS, etc.) larger than 1KB. Media
# and byte ranges pass through untouched (app/middleware/compression.py).
app.add_middleware(cast(Any, MediaSafeGZipMiddleware), minimum_size=1024)

app.add_middleware(cast(Any, TrustedHostMiddleware), allowed_hosts=trusted_hosts)

# Logging Middleware
app.add_middleware(cast(Any, RequestLoggingMiddleware))

# CSP / HSTS Middleware
CSPMiddlewareClass = create_csp_middleware(
    environment=settings.environment,
    enable_csp=settings.enable_csp,
    enable_hsts=settings.enable_hsts and (settings.environment == "production"),
    enable_csp_reporting=settings.enable_csp_reporting,
    csp_report_uri=settings.csp_report_uri
    or (
        "/api/v1/security/csp-report" if settings.environment == "production" else None
    ),
)
app.add_middleware(cast(Any, CSPMiddlewareClass))

# Session Middleware (required for OIDC state management with Authlib)
app.add_middleware(
    cast(Any, SessionMiddleware),
    secret_key=settings.secret_key,
    # Follows the public scheme, like the refresh cookie: a server an admin
    # runs on plain HTTP (DOMAIN_SCHEME=http, OIDC_ALLOW_INSECURE_PROD=true)
    # would otherwise lose Authlib's state cookie and fail every OIDC login.
    https_only=(settings.domain_scheme == "https"),
    same_site="lax",  # required for OIDC redirects to keep cookies alive
)


# -----------------------------------------------------------------------------
# General Middleware
# -----------------------------------------------------------------------------
app.add_middleware(cast(Any, ProcessTimeMiddleware))
# Whether the caller's journal memberships count (X-Journiv-Features)
app.add_middleware(cast(Any, ClientFeaturesMiddleware))


# -----------------------------------------------------------------------------
# Exception Handlers
# -----------------------------------------------------------------------------
@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    """Handle FastAPI request validation errors with detailed logging."""
    request_id = request_id_ctx.get()
    errors = exc.errors()

    sanitized_errors = [
        {"loc": err.get("loc"), "msg": err.get("msg"), "type": err.get("type")}
        for err in errors
    ]

    log_warning(
        "Request validation failed",
        request_id=request_id,
        path=request.url.path,
        method=request.method,
        errors=sanitized_errors,
        event="validation_error",
    )

    return JSONResponse(
        status_code=422,
        content={
            "error": "validation_error",
            "message": sanitized_errors,
            "request_id": request_id,
        },
    )


@app.exception_handler(ValueError)
async def value_error_handler(request: Request, exc: ValueError):
    request_id = request_id_ctx.get()
    log_error(exc, request_id=request_id)
    return JSONResponse(
        status_code=422,
        content={
            "error": "validation_error",
            "message": str(exc),
            "request_id": request_id,
        },
    )


@app.exception_handler(JournivAppException)
async def journal_app_exception_handler(request: Request, exc: JournivAppException):
    request_id = request_id_ctx.get()
    log_error(exc, request_id=request_id)

    status_code = status.HTTP_500_INTERNAL_SERVER_ERROR
    if isinstance(
        exc,
        (
            UserNotFoundError,
            JournalNotFoundError,
            EntryNotFoundError,
            MoodNotFoundError,
            PromptNotFoundError,
            MediaNotFoundError,
            TagNotFoundError,
        ),
    ):
        status_code = status.HTTP_404_NOT_FOUND
    elif isinstance(exc, UserAlreadyExistsError):
        status_code = status.HTTP_409_CONFLICT
    elif isinstance(exc, InvalidCredentialsError):
        status_code = status.HTTP_401_UNAUTHORIZED
    elif isinstance(exc, UnauthorizedError):
        status_code = status.HTTP_403_FORBIDDEN
    elif isinstance(
        exc, (FileTooLargeError, InvalidFileTypeError, FileValidationError)
    ):
        status_code = status.HTTP_400_BAD_REQUEST

    message = (
        "An unexpected internal error occurred."
        if settings.environment == "production" and status_code == 500
        else str(exc)
    )
    return JSONResponse(
        status_code=status_code,
        content={
            "error": type(exc).__name__,
            "message": message,
            "request_id": request_id,
        },
    )


@app.exception_handler(Exception)
async def general_exception_handler(request: Request, exc: Exception):
    request_id = request_id_ctx.get()
    log_error(exc, request_id=request_id)
    msg = (
        "An unexpected error occurred. Please try again later."
        if settings.environment == "production"
        else str(exc)
    )
    return JSONResponse(
        status_code=500,
        content={
            "error": "internal_server_error",
            "message": msg,
            "request_id": request_id,
        },
    )


# -----------------------------------------------------------------------------
# API Routers & Media
# -----------------------------------------------------------------------------
app.include_router(api_router, prefix=settings.api_v1_prefix)
app.include_router(public.router)
app.include_router(plus_public_router)

static_path = Path(__file__).resolve().parent / "static"
if static_path.exists():
    app.mount("/static", StaticFiles(directory=str(static_path)), name="static")

# Never mount this folder: its files are private, and are served only by
# endpoints that check access first.
media_path = Path(settings.media_root)
if not media_path.exists():
    log_warning(
        f"Media directory {media_path} does not exist. File uploads may not work properly."
    )

# Frontend routes are registered last. The router itself also denies every
# backend-owned namespace, so route isolation does not depend on ordering alone.
app.include_router(frontend_router)


# -----------------------------------------------------------------------------
# Entry Point
# -----------------------------------------------------------------------------
if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app.main:app",
        host="0.0.0.0",
        port=8000,
        reload=settings.debug,
        log_level=settings.log_level.lower(),
    )
