"""Whether the Plus sharing extras (co-owners, activity log) are available
(sharing plan §5.9).

This gate exists to respect the Journiv Plus licence; it is not a security
boundary. Basic sharing (search, invitations, writers and viewers,
co-editing, removing, leaving, stopping sharing, ownership transfer) never
depends on it. The Plus routes check the licence themselves as well.
"""

import logging
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from enum import StrEnum
from importlib import import_module
from typing import Any, Optional

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.instance_detail import InstanceDetail

logger = logging.getLogger(__name__)

SHARING_FEATURE = "sharing_v1"
GRACE_PERIOD = timedelta(days=14)
CACHE_SECONDS = 300


class PlusExtrasState(StrEnum):
    ACTIVE = "active"
    GRACE = "grace"
    EXPIRED = "expired"
    UNAVAILABLE = "unavailable"


@dataclass(frozen=True)
class PlusExtrasEntitlement:
    state: PlusExtrasState
    grace_until: datetime | None = None
    # "no_plus", "plus_unreachable", "plus_outdated", "no_license", "tier"
    # or "expired"
    reason: str | None = None

    @property
    def available(self) -> bool:
        return self.state in (PlusExtrasState.ACTIVE, PlusExtrasState.GRACE)


EXTRAS_UNAVAILABLE = PlusExtrasEntitlement(PlusExtrasState.UNAVAILABLE, reason="no_plus")

_cache_lock = threading.Lock()
_cached: Optional[tuple[float, PlusExtrasEntitlement]] = None


def clear_plus_extras_cache() -> None:
    """Forget the cached answer (after the licence changes)."""
    global _cached
    with _cache_lock:
        _cached = None


def clear_plus_capabilities_cache() -> None:
    """Forget what the sidecar said it supports (tests, or a Plus upgrade)."""
    global _capabilities
    with _capabilities_lock:
        _capabilities = None


def get_plus_extras_entitlement(session: Session) -> PlusExtrasEntitlement:
    """The extras' state, cached per process for five minutes."""
    global _cached
    now = time.monotonic()
    with _cache_lock:
        if _cached is not None and now - _cached[0] < CACHE_SECONDS:
            return _cached[1]
    result = _resolve(session)
    with _cache_lock:
        _cached = (now, result)
    return result


CAPABILITIES_PATH = "/api/v1/plus/capabilities"
CAPABILITIES_CACHE_SECONDS = 600
CAPABILITIES_RETRY_SECONDS = 30
CAPABILITIES_TIMEOUT_SECONDS = 2.0

_capabilities_lock = threading.Lock()
_capabilities: Optional[tuple[float, Optional[frozenset[str]]]] = None


def _declared_features(module: Any) -> frozenset[str]:
    return frozenset(getattr(module, "SUPPORTED_CORE_FEATURES", ()) or ())


def _inline_features() -> frozenset[str]:
    """Features the compiled Plus module declares (it exports them, and so
    does its _version submodule)."""
    for name in ("app.plus.plus_features", "app.plus._version"):
        try:
            features = _declared_features(import_module(name))
        except ImportError:
            continue
        if features:
            return features
    return frozenset()


def _fetch_sidecar_features(service_url: str) -> Optional[frozenset[str]]:
    """Ask the sidecar. An empty set means it answered without sharing_v1
    (or predates the endpoint: 404); None means it could not be reached."""
    try:
        response = httpx.get(
            f"{service_url.rstrip('/')}{CAPABILITIES_PATH}",
            timeout=CAPABILITIES_TIMEOUT_SECONDS,
        )
    except httpx.HTTPError as exc:
        logger.warning("Plus sidecar capabilities unavailable: %s", type(exc).__name__)
        return None
    if response.status_code == 404:
        return frozenset()
    if response.status_code != 200:
        logger.warning("Plus sidecar capabilities answered %s", response.status_code)
        return None
    try:
        features = response.json().get("features") or []
    except (ValueError, AttributeError):
        return frozenset()
    return frozenset(str(f) for f in features if isinstance(f, str))


def _sidecar_features(service_url: str) -> Optional[frozenset[str]]:
    """The sidecar's features, cached ten minutes (thirty seconds after a
    failed request, so a sidecar that starts late is noticed soon)."""
    global _capabilities
    now = time.monotonic()
    with _capabilities_lock:
        if _capabilities is not None:
            fetched_at, features = _capabilities
            ttl = CAPABILITIES_CACHE_SECONDS if features is not None else CAPABILITIES_RETRY_SECONDS
            if now - fetched_at < ttl:
                return features
    features = _fetch_sidecar_features(service_url)
    with _capabilities_lock:
        _capabilities = (now, features)
    return features


def _plus_supports_sharing() -> Optional[bool]:
    """None when Plus is absent or the sidecar can't be reached; otherwise
    whether this Plus build declares sharing_v1."""
    from app.plus import (  # local import: avoids a startup cycle
        PLUS_AVAILABLE,
        PLUS_MODE,
        PLUS_SERVICE_URL,
    )

    if not PLUS_AVAILABLE:
        return None
    if PLUS_MODE == "inline":
        return SHARING_FEATURE in _inline_features()
    features = _sidecar_features(PLUS_SERVICE_URL)
    if features is None:
        return None
    return SHARING_FEATURE in features


def _parse(raw: Any) -> Optional[datetime]:
    if not raw:
        return None
    try:
        value = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    except ValueError:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _resolve(session: Session) -> PlusExtrasEntitlement:
    from app.core.plus_capability import (  # local import: avoids a startup cycle
        SUPPORTER_TIERS,
        _claim_is_current,
        _decode_claim_unverified,
    )
    from app.plus import PLUS_AVAILABLE  # local import: avoids a startup cycle

    supported = _plus_supports_sharing()
    if supported is None:
        if PLUS_AVAILABLE:
            return PlusExtrasEntitlement(PlusExtrasState.UNAVAILABLE, reason="plus_unreachable")
        return EXTRAS_UNAVAILABLE
    if not supported:
        return PlusExtrasEntitlement(PlusExtrasState.UNAVAILABLE, reason="plus_outdated")

    instance = session.execute(select(InstanceDetail)).scalars().first()
    if instance is None or not instance.signed_license:
        return PlusExtrasEntitlement(PlusExtrasState.UNAVAILABLE, reason="no_license")

    claim = _read_claim(instance.signed_license, str(instance.install_id), _decode_claim_unverified)
    if claim is None or claim.get("tier") not in SUPPORTER_TIERS:
        return PlusExtrasEntitlement(PlusExtrasState.EXPIRED, reason="tier")
    if _claim_is_current(claim):
        return PlusExtrasEntitlement(PlusExtrasState.ACTIVE)

    ends = [
        moment
        for moment in (
            _parse(claim.get("signed_license_expires_at")),
            _parse(claim.get("subscription_expires_at")),
        )
        if moment is not None
    ]
    if ends:
        grace_until = max(ends) + GRACE_PERIOD
        if datetime.now(timezone.utc) <= grace_until:
            return PlusExtrasEntitlement(PlusExtrasState.GRACE, grace_until=grace_until)
    return PlusExtrasEntitlement(PlusExtrasState.EXPIRED, reason="expired")


def _read_claim(signed_license: str, install_id: str, decode_unverified) -> Optional[dict]:
    """The licence claim, or None if it can't be trusted.

    Inline mode verifies the signature, claim and installation binding with
    the compiled Plus module, as get_plus_factory does, but leaves the dates
    to _resolve so an expired licence still gets its grace period. Every
    Plus build that declares sharing_v1 accepts ``check_expiry``. Proxy mode
    reads the claim unverified, as _resolve_tier does; the sidecar checks the
    licence itself on every sharing route.
    """
    try:
        security = import_module("app.plus.core.security")
    except ImportError:
        return decode_unverified(signed_license)
    try:
        claim = security.verify_license_signature(
            signed_license_base64=signed_license,
            install_id=install_id,
            check_expiry=False,
        )
    except Exception:  # noqa: BLE001 - tampered, other installation or not configured
        return None
    return claim if isinstance(claim, dict) else None
