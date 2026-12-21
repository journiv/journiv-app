"""Visibility as SQL, to compose into existing statements.

Never filter a fetched page in Python: hidden rows would still count
towards totals and pagination.

The rules (sharing plan §5.4):
- a journal is visible to its owner and to its active members;
- an entry is visible when its journal is, and it is published or yours;
- a moment with no entry (a quick log) is visible only to its author; a
  moment with an entry is visible when the entry is;
- media is visible when its moment is.
An ``invited`` membership grants nothing.
"""

import uuid

from sqlalchemy import ColumnElement, Select, and_, or_, select, union
from sqlmodel import col

from app.models.entry import Entry
from app.models.journal import Journal
from app.models.journal_membership import JournalMembership, MembershipStatus
from app.models.moment import Moment, MomentMedia


def _active_membership_journal_ids(user_id: uuid.UUID, *, timeline_only: bool = False) -> Select:
    conditions = [
        col(JournalMembership.user_id) == user_id,
        col(JournalMembership.status) == MembershipStatus.ACTIVE.value,
    ]
    if timeline_only:
        conditions.append(col(JournalMembership.include_in_timeline).is_(True))
    return select(col(JournalMembership.journal_id)).where(*conditions).correlate(None)


def _owned_journal_ids(user_id: uuid.UUID) -> Select:
    return select(col(Journal.id)).where(col(Journal.user_id) == user_id).correlate(None)


# Every builder here is uncorrelated (correlate(None)): they are placed
# inside statements that already select Journal, Entry or Moment, and must
# not silently bind to the outer row.


def visible_journal_ids(user_id: uuid.UUID) -> Select:
    """IDs of journals the user owns or is an active member of."""
    return select(
        union(_owned_journal_ids(user_id), _active_membership_journal_ids(user_id)).subquery()
    ).correlate(None)


def timeline_journal_ids(user_id: uuid.UUID) -> Select:
    """As visible_journal_ids, but only member journals shown in the timeline."""
    return select(
        union(
            _owned_journal_ids(user_id),
            _active_membership_journal_ids(user_id, timeline_only=True),
        ).subquery()
    ).correlate(None)


def entries_visible_to(
    user_id: uuid.UUID, *, journal_ids: Select | None = None
) -> ColumnElement[bool]:
    """For a statement that selects Entry. ``journal_ids`` defaults to
    visible_journal_ids; pass timeline_journal_ids for the timeline."""
    journals = journal_ids if journal_ids is not None else visible_journal_ids(user_id)
    return and_(
        col(Entry.journal_id).in_(journals),
        or_(col(Entry.is_draft).is_(False), col(Entry.user_id) == user_id),
    )


def moments_visible_to(
    user_id: uuid.UUID, *, journal_ids: Select | None = None
) -> ColumnElement[bool]:
    """For a statement with ``Moment LEFT OUTER JOIN Entry ON
    Entry.moment_id == Moment.id`` (join once; MomentService already does)."""
    return or_(
        and_(col(Entry.id).is_(None), col(Moment.user_id) == user_id),
        entries_visible_to(user_id, journal_ids=journal_ids),
    )


def visible_moment_ids(user_id: uuid.UUID) -> Select:
    """IDs of moments the user can see, for statements without the join."""
    return (
        select(col(Moment.id))
        .outerjoin(Entry, col(Entry.moment_id) == col(Moment.id))
        .where(moments_visible_to(user_id))
        .correlate(None)
    )


def media_visible_to(user_id: uuid.UUID) -> ColumnElement[bool]:
    """For a statement that selects MomentMedia."""
    return col(MomentMedia.moment_id).in_(visible_moment_ids(user_id))
