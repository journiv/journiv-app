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

from sqlalchemy import (
    ColumnElement,
    Select,
    and_,
    case,
    exists,
    false,
    func,
    or_,
    select,
    union,
)
from sqlalchemy.orm import Session
from sqlmodel import col

from app.models.entry import Entry
from app.models.journal import Journal
from app.models.journal_membership import JournalMembership, MembershipStatus
from app.models.moment import Moment, MomentMedia

from .client_features import memberships_condition, memberships_shown


def _active_membership_journal_ids(user_id: uuid.UUID, *, timeline_only: bool = False) -> Select:
    conditions = [
        col(JournalMembership.user_id) == user_id,
        col(JournalMembership.status) == MembershipStatus.ACTIVE.value,
        memberships_condition(),
    ]
    if timeline_only:
        conditions.append(col(JournalMembership.include_in_timeline).is_(True))
    return select(col(JournalMembership.journal_id)).where(*conditions).correlate(None)


def _owned_journal_ids(user_id: uuid.UUID) -> Select:
    return select(col(Journal.id)).where(col(Journal.user_id) == user_id).correlate(None)


# These builders are uncorrelated (correlate(None)): they are placed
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
    if not memberships_shown():
        # An older app would show what others wrote in your journal as yours
        return and_(col(Entry.journal_id).in_(journals), col(Entry.user_id) == user_id)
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


def only_sees_own_moments(session: Session, user_id: uuid.UUID) -> bool:
    """Whether nobody else's moments can be visible to this user: they are not
    a member of anyone's journal, and nobody ever joined one of theirs. Any
    membership row counts, whatever its status, because entries stay behind
    when a member leaves and after a transfer. Erring towards False is safe."""
    others = select(col(JournalMembership.id)).where(
        or_(
            and_(
                col(JournalMembership.user_id) == user_id,
                col(JournalMembership.status) == MembershipStatus.ACTIVE.value,
            ),
            col(JournalMembership.journal_id).in_(_owned_journal_ids(user_id)),
        )
    )
    return session.execute(others.limit(1)).first() is None


def moments_visible_to_fast(
    session: Session, user_id: uuid.UUID, *, journal_ids: Select | None = None
) -> ColumnElement[bool]:
    """moments_visible_to for lists ordered or limited by date. The plain rule
    can't use the (user_id, date) indexes, so it reads every moment on the
    server. When only the user's own moments can match, saying so brings the
    index back; the rule itself still applies."""
    rule = moments_visible_to(user_id, journal_ids=journal_ids)
    if only_sees_own_moments(session, user_id):
        return and_(col(Moment.user_id) == user_id, rule)
    return rule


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
    return _media_moment_matches(moments_visible_to(user_id))


def _media_moment_matches(rule: ColumnElement[bool]) -> ColumnElement[bool]:
    """Check only the media row's own moment. ``IN (every visible moment)``
    gives the same answer, but reads every moment on the server for each
    signed photo request."""
    return exists(
        select(col(Moment.id))
        .outerjoin(Entry, col(Entry.moment_id) == col(Moment.id))
        .where(col(Moment.id) == col(MomentMedia.moment_id), rule)
        .correlate(MomentMedia)
    )


# Authorship. Personal views (drafts, memories, the media library) and
# author-only writes need "mine" *and* "still visible": a member who left a
# journal can no longer reach what they wrote there (D13).


def entries_authored_by(user_id: uuid.UUID) -> ColumnElement[bool]:
    """For a statement that selects Entry: the user's own visible entries."""
    return and_(col(Entry.user_id) == user_id, entries_visible_to(user_id))


def by_this_author(user_id: uuid.UUID) -> ColumnElement[bool]:
    """Narrows a statement over Moment that is already limited to what the user
    can see to the moments they wrote. On its own it decides nothing."""
    return col(Moment.user_id) == user_id


def moments_authored_by(user_id: uuid.UUID) -> ColumnElement[bool]:
    """For a statement with ``Moment LEFT OUTER JOIN Entry`` (as
    moments_visible_to): the user's own visible moments."""
    return and_(col(Moment.user_id) == user_id, moments_visible_to(user_id))


def authored_moment_ids(user_id: uuid.UUID) -> Select:
    """IDs of the user's own visible moments, for statements without the join."""
    return (
        select(col(Moment.id))
        .outerjoin(Entry, col(Entry.moment_id) == col(Moment.id))
        .where(moments_authored_by(user_id))
        .correlate(None)
    )


def media_authored_by(user_id: uuid.UUID) -> ColumnElement[bool]:
    """For a statement that selects MomentMedia: media on the user's own
    visible moments."""
    return _media_moment_matches(moments_authored_by(user_id))


def moment_record_owned_by(user_id: uuid.UUID) -> ColumnElement[bool]:
    """Moments the user created, whether or not they can still see them.

    Only for bookkeeping that must find every row the user wrote, such as
    idempotency keys. Never use it to decide what to show or change.
    """
    return col(Moment.user_id) == user_id


def journal_archived_for(user_id: uuid.UUID) -> ColumnElement[bool]:
    """The user's own "archived" flag for a journal, for a statement that has
    Journal in its FROM clause: the journal's flag for its owner, the
    membership's for a member (sharing plan §5.6)."""
    member_archived = (
        select(col(JournalMembership.is_archived))
        .where(
            col(JournalMembership.journal_id) == col(Journal.id),
            col(JournalMembership.user_id) == user_id,
            col(JournalMembership.status) == MembershipStatus.ACTIVE.value,
        )
        .correlate(Journal)
        .scalar_subquery()
    )
    return case(
        (col(Journal.user_id) == user_id, col(Journal.is_archived)),
        else_=func.coalesce(member_archived, false()),
    )


def journals_owned_by(user_id: uuid.UUID) -> ColumnElement[bool]:
    """For a statement that selects Journal: journals the user owns."""
    return col(Journal.user_id) == user_id


def entry_record_owned_by(user_id: uuid.UUID) -> ColumnElement[bool]:
    """Entries the user wrote, whether or not they can still see them. Only
    for bookkeeping (what deleting the account removes); never to decide
    what to show or change."""
    return col(Entry.user_id) == user_id
