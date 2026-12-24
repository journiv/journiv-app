"""What an export, PDF or sync target may include (sharing plan §5.7.8).

- An all-data export is the caller's own content in journals they can still
  see, plus their quick logs.
- A journal export includes every author's published entries (and the
  caller's drafts) where the caller has EXPORT_ALL, and only the caller's
  entries where they have only EXPORT_OWN. A viewer can't export.
"""

import uuid
from dataclasses import dataclass, field
from typing import Iterable, Optional

from sqlalchemy import ColumnElement, and_, false, or_, select
from sqlalchemy.orm import Session
from sqlmodel import col

from app.core.access.capabilities import Capability
from app.core.access.entitlement import get_plus_extras_entitlement
from app.core.access.errors import AccessDenied, NotVisible
from app.core.access.policy import resolve_access
from app.core.access.queries import (
    entries_authored_by,
    entries_visible_to,
    moments_authored_by,
)
from app.models.entry import Entry
from app.models.journal import Journal


class ExportNotAllowed(AccessDenied):
    default_code = "export_not_allowed"
    default_message = "You can't export this journal"


@dataclass(frozen=True)
class ExportScope:
    user_id: uuid.UUID
    # None: an all-data export (no journal named)
    all_authors: frozenset[uuid.UUID] = field(default_factory=frozenset)
    own_only: frozenset[uuid.UUID] = field(default_factory=frozenset)
    all_data: bool = False

    @property
    def journal_ids(self) -> frozenset[uuid.UUID]:
        return self.all_authors | self.own_only

    def entries(self) -> ColumnElement[bool]:
        """For a statement that selects Entry."""
        if self.all_data:
            return entries_authored_by(self.user_id)
        conditions = []
        if self.all_authors:
            conditions.append(
                and_(col(Entry.journal_id).in_(self.all_authors), entries_visible_to(self.user_id))
            )
        if self.own_only:
            conditions.append(
                and_(col(Entry.journal_id).in_(self.own_only), entries_authored_by(self.user_id))
            )
        return or_(*conditions) if conditions else false()

    def moments(self) -> ColumnElement[bool]:
        """For a statement with ``Moment LEFT OUTER JOIN Entry``: quick logs
        only in an all-data export."""
        if self.all_data:
            return moments_authored_by(self.user_id)
        return and_(col(Entry.id).isnot(None), self.entries())


def journals_in_all_data(user_id: uuid.UUID) -> ColumnElement[bool]:
    """For a statement that selects Journal: your own journals, and the shared
    ones you wrote in. Your content is in no other."""
    return or_(
        col(Journal.user_id) == user_id,
        col(Journal.id).in_(select(col(Entry.journal_id)).where(entries_authored_by(user_id))),
    )


def resolve_export_scope(
    session: Session,
    user_id: uuid.UUID,
    journal_ids: Optional[Iterable[uuid.UUID]],
    *,
    skipped: Optional[list[uuid.UUID]] = None,
) -> ExportScope:
    """The scope for an export naming ``journal_ids`` (None or empty: all
    data). A journal the caller can't see is NotVisible; one they can see but
    not export is ExportNotAllowed.

    With ``skipped`` (a list to fill), such journals are left out and listed
    there instead: a sync run keeps going without them."""
    ids = list(dict.fromkeys(journal_ids or []))
    if not ids:
        return ExportScope(user_id=user_id, all_data=True)
    entitlement = get_plus_extras_entitlement(session)
    all_authors: set[uuid.UUID] = set()
    own_only: set[uuid.UUID] = set()
    for journal_id in ids:
        access = resolve_access(session, user_id, journal_id, entitlement=entitlement)
        if access is not None and access.can(Capability.EXPORT_ALL):
            all_authors.add(journal_id)
        elif access is not None and access.can(Capability.EXPORT_OWN):
            own_only.add(journal_id)
        elif skipped is not None:
            skipped.append(journal_id)
        elif access is None:
            raise NotVisible("Journal not found")
        else:
            raise ExportNotAllowed()
    return ExportScope(
        user_id=user_id, all_authors=frozenset(all_authors), own_only=frozenset(own_only)
    )


def check_export_request(
    session: Session, user_id: uuid.UUID, journal_ids: Optional[Iterable[uuid.UUID]]
) -> None:
    """Refuse, when the job is created, an export naming a journal the user
    can see but not export (a viewer): 403 export_not_allowed. A journal they
    can't see is left out when the job runs, as before sharing."""
    skipped: list[uuid.UUID] = []
    resolve_export_scope(session, user_id, journal_ids, skipped=skipped)
    for journal_id in skipped:
        if resolve_access(session, user_id, journal_id) is not None:
            raise ExportNotAllowed()
