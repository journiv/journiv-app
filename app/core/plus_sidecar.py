"""What the Plus sidecar says about itself (proxy mode only).

In proxy mode this process has no compiled Plus module, so it can't verify a
licence. The sidecar can: its capabilities endpoint reports which core
features it supports and what the installed licence covers.

The answer is cached per process. Once there is one, it is always answered
from memory and refreshed in the background, so a slow or stopped sidecar
never holds up requests.
"""

import logging
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Optional

import httpx

logger = logging.getLogger(__name__)

CAPABILITIES_PATH = "/api/v1/plus/capabilities"
CACHE_SECONDS = 300
RETRY_SECONDS = 30
TIMEOUT_SECONDS = 2.0


@dataclass(frozen=True)
class SidecarStatus:
    features: frozenset[str] = frozenset()
    # None when the sidecar predates these fields
    license_valid: Optional[bool] = None
    sharing_state: Optional[str] = None
    sharing_reason: Optional[str] = None
    sharing_grace_until: Optional[datetime] = None


_lock = threading.Lock()
_cached: Optional[tuple[float, Optional[SidecarStatus]]] = None
_refreshing = False
# Counts clear() calls, so an answer asked for before one isn't kept after it
_generation = 0


def clear() -> None:
    """Forget the answer (after the licence changes)."""
    global _cached, _generation
    with _lock:
        _cached = None
        _generation += 1


def _parse_time(raw: Any) -> Optional[datetime]:
    try:
        value = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    except ValueError:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _parse(body: Any) -> SidecarStatus:
    if not isinstance(body, dict):
        return SidecarStatus()
    features = body.get("features")
    sharing = body.get("sharing")
    sharing = sharing if isinstance(sharing, dict) else {}
    license_valid = body.get("license_valid")
    return SidecarStatus(
        features=frozenset(
            f for f in (features if isinstance(features, list) else []) if isinstance(f, str)
        ),
        license_valid=license_valid if isinstance(license_valid, bool) else None,
        sharing_state=str(sharing["state"]) if sharing.get("state") else None,
        sharing_reason=str(sharing["reason"]) if sharing.get("reason") else None,
        sharing_grace_until=_parse_time(sharing.get("grace_until")),
    )


def _fetch(service_url: str) -> Optional[SidecarStatus]:
    """Ask the sidecar. None means it could not be reached; one that predates
    the endpoint (404) has an empty status."""
    try:
        response = httpx.get(
            f"{service_url.rstrip('/')}{CAPABILITIES_PATH}", timeout=TIMEOUT_SECONDS
        )
    except httpx.HTTPError as exc:
        logger.warning("Plus sidecar capabilities unavailable: %s", type(exc).__name__)
        return None
    if response.status_code == 404:
        return SidecarStatus()
    if response.status_code != 200:
        logger.warning("Plus sidecar capabilities answered %s", response.status_code)
        return None
    try:
        return _parse(response.json())
    except ValueError:
        return SidecarStatus()


def _fetch_and_store(service_url: str) -> Optional[SidecarStatus]:
    global _cached
    with _lock:
        generation = _generation
    status = _fetch(service_url)
    with _lock:
        if generation == _generation:
            _cached = (time.monotonic(), status)
    return status


def refresh_in_background(service_url: str) -> None:
    """Ask the sidecar without waiting. One request at a time."""
    global _refreshing
    with _lock:
        if _refreshing:
            return
        _refreshing = True

    def run() -> None:
        global _refreshing
        try:
            _fetch_and_store(service_url)
        finally:
            with _lock:
                _refreshing = False

    threading.Thread(target=run, name="plus-sidecar-status", daemon=True).start()


def get_status(service_url: str) -> Optional[SidecarStatus]:
    """The sidecar's status, or None when it can't be reached. Refreshed every
    five minutes, or thirty seconds after a failure, so a sidecar that starts
    late is noticed soon."""
    with _lock:
        cached = _cached
    if cached is None:
        return _fetch_and_store(service_url)
    fetched_at, status = cached
    if time.monotonic() - fetched_at >= (CACHE_SECONDS if status is not None else RETRY_SECONDS):
        refresh_in_background(service_url)
    return status
