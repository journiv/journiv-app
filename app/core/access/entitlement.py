"""Whether the Plus sharing extras (co-owners, activity log) are available
(sharing plan §5.9).

This gate exists to respect the Journiv Plus licence; it is not a security
boundary. Basic sharing (search, invitations, writers and viewers,
co-editing, removing, leaving, stopping sharing, ownership transfer) never
depends on it. The Plus routes check the licence themselves as well.
"""

import threading
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from enum import StrEnum
from importlib import import_module
from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.instance_detail import InstanceDetail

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
    # "no_plus", "plus_outdated", "no_license", "tier" or "expired"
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


def _plus_supports_sharing() -> Optional[bool]:
    """None when Plus is absent; otherwise whether it declares sharing_v1."""
    from app.plus import (  # local import: avoids a startup cycle
        PLUS_AVAILABLE,
        PLUS_MODE,
    )

    if not PLUS_AVAILABLE:
        return None
    if PLUS_MODE != "inline":
        # Proxy mode asks the sidecar's /api/v1/plus/capabilities, which
        # arrives with the Plus sharing extras (phase S3). Until then a
        # sidecar has no extras to offer.
        return False
    try:
        version = import_module("app.plus._version")
    except ImportError:
        return False
    return SHARING_FEATURE in set(getattr(version, "SUPPORTED_CORE_FEATURES", ()) or ())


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

    supported = _plus_supports_sharing()
    if supported is None:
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

    Inline mode verifies the signature with the compiled Plus module (as
    get_plus_factory does). That check also rejects an expired licence, so
    on failure the claim is read again only to tell "expired" (the grace
    period applies) from "invalid": a failing claim that is not expired is
    invalid. Proxy mode reads the claim unverified, as _resolve_tier does.
    """
    from app.core.plus_capability import (
        _claim_is_current,  # local import: startup cycle
    )

    try:
        security = import_module("app.plus.core.security")
    except ImportError:
        return decode_unverified(signed_license)
    try:
        claim = security.verify_license_signature(
            signed_license_base64=signed_license, install_id=install_id
        )
    except Exception:  # noqa: BLE001 - expired, tampered or not configured
        claim = decode_unverified(signed_license)
        if claim is None or _claim_is_current(claim) or claim.get("install_id") != install_id:
            return None
    return claim if isinstance(claim, dict) else None
