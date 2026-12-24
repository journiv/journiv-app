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

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import plus_sidecar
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
    # "no_plus", "plus_unreachable", "plus_outdated", "no_license",
    # "invalid_license", "tier" or "expired"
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
    plus_sidecar.clear()


def get_plus_extras_entitlement(session: Session) -> PlusExtrasEntitlement:
    """The extras' state, cached per process for five minutes."""
    global _cached
    from app.plus import PLUS_MODE, PLUS_SERVICE_URL  # avoids a startup cycle

    if PLUS_MODE == "proxy":
        # plus_sidecar has its own cache
        return _from_sidecar(plus_sidecar.get_status(PLUS_SERVICE_URL))
    now = time.monotonic()
    with _cache_lock:
        if _cached is not None and now - _cached[0] < CACHE_SECONDS:
            return _cached[1]
    result = _resolve(session)
    with _cache_lock:
        _cached = (now, result)
    return result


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


def plus_supports_sharing() -> Optional[bool]:
    """Whether this Plus build declares sharing_v1; None when Plus is absent
    or the sidecar can't be reached."""
    from app.plus import (  # local import: avoids a startup cycle
        PLUS_AVAILABLE,
        PLUS_MODE,
        PLUS_SERVICE_URL,
    )

    if not PLUS_AVAILABLE:
        return None
    if PLUS_MODE == "inline":
        return SHARING_FEATURE in _inline_features()
    status = plus_sidecar.get_status(PLUS_SERVICE_URL)
    return None if status is None else SHARING_FEATURE in status.features


def _from_sidecar(status: Optional[plus_sidecar.SidecarStatus]) -> PlusExtrasEntitlement:
    """The sidecar verified the licence; this process can't."""
    if status is None:
        return PlusExtrasEntitlement(PlusExtrasState.UNAVAILABLE, reason="plus_unreachable")
    if SHARING_FEATURE not in status.features:
        return PlusExtrasEntitlement(PlusExtrasState.UNAVAILABLE, reason="plus_outdated")
    try:
        state = PlusExtrasState(status.sharing_state or "")
    except ValueError:
        return PlusExtrasEntitlement(PlusExtrasState.UNAVAILABLE, reason="plus_outdated")
    return PlusExtrasEntitlement(
        state, grace_until=status.sharing_grace_until, reason=status.sharing_reason
    )


def _parse(raw: Any) -> Optional[datetime]:
    if not raw:
        return None
    try:
        value = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    except ValueError:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _resolve(session: Session) -> PlusExtrasEntitlement:
    """Inline mode: Plus runs in this process, or isn't there."""
    from app.core.plus_capability import (  # local import: avoids a startup cycle
        SUPPORTER_TIERS,
        _claim_is_current,
    )

    supported = plus_supports_sharing()
    if supported is None:
        return EXTRAS_UNAVAILABLE
    if not supported:
        return PlusExtrasEntitlement(PlusExtrasState.UNAVAILABLE, reason="plus_outdated")

    instance = session.execute(select(InstanceDetail)).scalars().first()
    if instance is None or not instance.signed_license:
        return PlusExtrasEntitlement(PlusExtrasState.UNAVAILABLE, reason="no_license")

    claim = _read_claim(instance.signed_license, str(instance.install_id))
    if claim is None:
        return PlusExtrasEntitlement(PlusExtrasState.EXPIRED, reason="invalid_license")
    if str(claim.get("tier") or "").strip().lower() not in SUPPORTER_TIERS:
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
        # From when it stopped being current. The signed licence is short-lived
        # and renewed while the subscription is active on this server, so a
        # moved or cancelled one doesn't last until the end of the paid year.
        grace_until = min(ends) + GRACE_PERIOD
        if datetime.now(timezone.utc) <= grace_until:
            return PlusExtrasEntitlement(PlusExtrasState.GRACE, grace_until=grace_until)
    return PlusExtrasEntitlement(PlusExtrasState.EXPIRED, reason="expired")


def _read_claim(signed_license: str, install_id: str) -> Optional[dict]:
    """The licence claim, or None if it can't be trusted.

    The compiled Plus module verifies the signature, claim and installation
    binding, as get_plus_factory does, but leaves the dates to _resolve so an
    expired licence still gets its grace period. Every Plus build that
    declares sharing_v1 accepts ``check_expiry``.
    """
    try:
        security = import_module("app.plus.core.security")
        claim = security.verify_license_signature(
            signed_license_base64=signed_license,
            install_id=install_id,
            check_expiry=False,
        )
    except Exception:  # noqa: BLE001 - tampered, other installation or not configured
        return None
    return claim if isinstance(claim, dict) else None
