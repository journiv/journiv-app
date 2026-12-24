"""
httpx proxy router builder for Plus Privacy Mode.

A singleton AsyncClient is created once at module import time.
Reusing it across requests avoids repeated TCP handshakes and TLS
negotiation, which matters even on an internal Docker network.
"""

import logging
import re
from typing import AsyncIterator, Iterable
from urllib.parse import quote

import httpx
from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse

from app.core.logging_config import _sanitize_data

logger = logging.getLogger(__name__)

# Module-level singleton — shared across all requests for the lifetime of
# the process.  Call close_proxy_client() on app shutdown to release resources.
_proxy_client = httpx.AsyncClient(timeout=30.0)

_HOP_BY_HOP_HEADERS = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
}


def _filter_proxy_headers(
    headers: Iterable[tuple[str, str]],
) -> list[tuple[str, str]]:
    """Remove hop-by-hop headers that must not be forwarded by proxies."""
    return [(k, v) for k, v in headers if k.lower() not in _HOP_BY_HOP_HEADERS]


_UNSAFE_PATH = re.compile(r"[\\\x00-\x1f\x7f]")


def _safe_path(path: str) -> str:
    """The path to append to a sidecar URL. The router already decoded it, so
    `..`, `?` or `#` in it would reach other sidecar routes: dot and empty
    segments are refused and everything else is encoded again."""
    segments = path.removesuffix("/").split("/")
    if _UNSAFE_PATH.search(path) or any(s in ("", ".", "..") for s in segments):
        raise HTTPException(status_code=404, detail="Not Found")
    return quote(path, safe="/")


def _request_headers(request: Request) -> list[tuple[str, str]]:
    """Host would confuse the sidecar. Cookies stay here: Plus signs users in
    with the bearer token only, and the refresh token is none of its business."""
    return _filter_proxy_headers(
        (k, v) for k, v in request.headers.items() if k.lower() not in ("host", "cookie")
    )


def _response_headers(response: httpx.Response, url: str) -> list[tuple[bytes, bytes]]:
    """A redirect the sidecar makes to itself names its internal address:
    leave only the path, which is the same here."""
    origin = "/".join(url.split("/", 3)[:3])
    headers = []
    for key, value in _filter_proxy_headers(_header_or_param_items(response.headers)):
        if key.lower() == "location" and value.startswith(origin + "/"):
            value = value[len(origin):]
        headers.append((key.encode("latin-1"), value.encode("latin-1")))
    return headers


def _header_or_param_items(values: object) -> list[tuple[str, str]]:
    """Return key/value pairs from httpx/starlette multi-maps or plain dicts."""
    if hasattr(values, "multi_items"):
        return list(values.multi_items())  # type: ignore[no-any-return]
    if hasattr(values, "items"):
        return list(values.items())  # type: ignore[no-any-return]
    return []


def build_proxy_routers(service_url: str) -> tuple[APIRouter, APIRouter]:
    """
    Build two wildcard proxy routers that forward to the Plus sidecar.

    Args:
        service_url: Base URL of the Plus sidecar, e.g. "http://plus-sidecar:8001".

    Returns:
        (api_router, pub_router)
          api_router — forwards /plus/{path} → {service_url}/api/v1/plus/{path}
          pub_router — forwards /pub/{path}  → {service_url}/pub/{path}
                       and /api/v1/oembed    → {service_url}/api/v1/oembed
    """
    api_router = APIRouter()
    pub_router = APIRouter()

    @api_router.api_route(
        "/plus/{path:path}",
        methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        include_in_schema=False,
    )
    async def proxy_plus_api(path: str, request: Request) -> Response:
        return await _forward(request, f"{service_url}/api/v1/plus/{_safe_path(path)}")

    @pub_router.get("/pub/{path:path}", include_in_schema=False)
    async def proxy_pub(path: str, request: Request) -> Response:
        return await _forward_stream(request, f"{service_url}/pub/{_safe_path(path)}")

    @pub_router.get("/api/v1/oembed", include_in_schema=False)
    async def proxy_oembed(request: Request) -> Response:
        return await _forward(request, f"{service_url}/api/v1/oembed")

    return api_router, pub_router


async def _forward(request: Request, url: str) -> Response:
    """Forward a request to the Plus sidecar and stream the response back."""
    try:
        forwarded_params: list[tuple[str, str | int | float | None]] = [
            (key, value) for key, value in _header_or_param_items(request.query_params)
        ]

        response = await _proxy_client.request(
            method=request.method,
            url=url,
            headers=_request_headers(request),
            content=await request.body(),
            params=forwarded_params,
        )
        proxied_response = Response(
            content=response.content,
            status_code=response.status_code,
        )
        proxied_response.raw_headers = _response_headers(response, url)
        return proxied_response
    except httpx.RequestError as exc:
        return _sidecar_error(url, exc)


async def _forward_stream(request: Request, url: str) -> Response:
    """Like _forward for a GET, without holding the whole answer in memory:
    published videos can be large."""
    params: list[tuple[str, str | int | float | None]] = list(request.query_params.multi_items())
    try:
        response = await _proxy_client.send(
            _proxy_client.build_request(
                "GET",
                url,
                headers=_request_headers(request),
                params=params,
            ),
            stream=True,
        )
    except httpx.RequestError as exc:
        return _sidecar_error(url, exc)

    async def body() -> AsyncIterator[bytes]:
        try:
            async for chunk in response.aiter_raw():
                yield chunk
        finally:  # also when the visitor goes away halfway
            await response.aclose()

    streamed = StreamingResponse(body(), status_code=response.status_code)
    streamed.raw_headers = _response_headers(response, url)
    return streamed


def _sidecar_error(url: str, exc: httpx.RequestError) -> JSONResponse:
    if isinstance(exc, httpx.TimeoutException):
        logger.error("Plus sidecar timed out: %s", _sanitize_data(url))
        return JSONResponse(
            status_code=504,
            content={"detail": "Plus service timed out. Please try again."},
        )
    if isinstance(exc, httpx.ConnectError):
        logger.error("Cannot reach Plus sidecar: %s", _sanitize_data(url))
        return JSONResponse(
            status_code=503,
            content={"detail": "Plus service is unavailable. Please try again later."},
        )
    logger.error("Plus sidecar request failed %s: %s", _sanitize_data(url), exc)
    return JSONResponse(
        status_code=502,
        content={"detail": "Plus service error. Please try again later."},
    )


async def close_proxy_client() -> None:
    """Close the shared httpx client on app shutdown."""
    await _proxy_client.aclose()
