"""Whether the Plus sharing extras (co-owners, activity log) are available.

This gate exists to respect the licence; it is not a security boundary.
Basic sharing never depends on it.
"""

from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum

from sqlalchemy.orm import Session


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


def get_plus_extras_entitlement(session: Session) -> PlusExtrasEntitlement:  # noqa: ARG001
    """Always unavailable until the Plus sharing extras exist (sharing phase S2.4)."""
    return EXTRAS_UNAVAILABLE
