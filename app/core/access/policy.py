"""Access to one journal: resolve it once, then require capabilities."""

import uuid
from dataclasses import dataclass

from sqlalchemy import and_, exists, select
from sqlalchemy.orm import Session, aliased
from sqlmodel import col

from app.models.journal import Journal
from app.models.journal_membership import JournalMembership, MembershipStatus

from .capabilities import Capability, capabilities_for
from .client_features import memberships_condition
from .entitlement import PlusExtrasEntitlement, get_plus_extras_entitlement
from .errors import AccessDenied, NotVisible
from .roles import JournalRole


@dataclass(frozen=True)
class JournalAccess:
    journal_id: uuid.UUID
    user_id: uuid.UUID
    role: JournalRole
    is_shared: bool
    co_editing: bool
    capabilities: frozenset[Capability]

    @property
    def is_owner(self) -> bool:
        return self.role is JournalRole.OWNER

    def can(self, capability: Capability) -> bool:
        return capability in self.capabilities


def resolve_access(
    session: Session,
    user_id: uuid.UUID,
    journal_id: uuid.UUID,
    *,
    entitlement: PlusExtrasEntitlement | None = None,
) -> JournalAccess | None:
    """The caller's access to a journal, or None if it doesn't exist or
    isn't visible to them. One query."""
    my_membership = and_(
        col(JournalMembership.journal_id) == col(Journal.id),
        col(JournalMembership.user_id) == user_id,
        col(JournalMembership.status) == MembershipStatus.ACTIVE.value,
        memberships_condition(),
    )
    other = aliased(JournalMembership)
    any_active_member = (
        exists()
        .where(
            col(other.journal_id) == col(Journal.id),
            col(other.status) == MembershipStatus.ACTIVE.value,
        )
        .correlate(Journal)
    )
    row = session.execute(
        select(
            col(Journal.user_id),
            col(Journal.co_editing),
            col(JournalMembership.role),
            any_active_member.label("is_shared"),
        )
        .select_from(Journal)
        .outerjoin(JournalMembership, my_membership)
        .where(col(Journal.id) == journal_id)
    ).first()
    if row is None:
        return None
    owner_id, co_editing, member_role, is_shared = row
    if owner_id == user_id:
        role = JournalRole.OWNER
    elif member_role is not None:
        role = JournalRole(member_role)
    else:
        return None

    if entitlement is None:
        entitlement = get_plus_extras_entitlement(session)
    return JournalAccess(
        journal_id=journal_id,
        user_id=user_id,
        role=role,
        is_shared=bool(is_shared),
        co_editing=bool(co_editing),
        capabilities=capabilities_for(
            role, co_editing=bool(co_editing), extras_available=entitlement.available
        ),
    )


def require(access: JournalAccess | None, capability: Capability) -> JournalAccess:
    """None → NotVisible (404); visible without the capability → AccessDenied (403)."""
    if access is None:
        raise NotVisible("Journal not found")
    if capability not in access.capabilities:
        raise AccessDenied()
    return access
