"""
Shared moment lookup helpers.

``get_editable_moment`` is for author-only changes; ``get_owned_moment`` finds
the author's own moment; ``get_visible_moment`` is for reads. All go through
the access layer and answer a moment the caller can't see as missing.
"""
import uuid
from typing import Any, Optional

from sqlmodel import Session, col, select

from app.core.access import (
    EXTRAS_UNAVAILABLE,
    Capability,
    moments_authored_by,
    moments_visible_to,
    require,
    resolve_access,
)
from app.models.entry import Entry
from app.models.moment import Moment


class MomentNotFoundError(Exception):
    """Raised when a moment is not found for the user."""


def _get_moment(
    session: Session,
    moment_id: uuid.UUID,
    condition,
    options: Optional[list[Any]],
) -> Moment:
    statement = (
        select(Moment)
        .outerjoin(Entry, col(Entry.moment_id) == col(Moment.id))
        .where(col(Moment.id) == moment_id, condition)
    )
    if options:
        statement = statement.options(*options)
    moment = session.exec(statement).first()
    if not moment:
        raise MomentNotFoundError("Moment not found")
    return moment


def get_owned_moment(
    session: Session,
    user_id: uuid.UUID,
    moment_id: uuid.UUID,
    *,
    options: Optional[list[Any]] = None,
) -> Moment:
    """The user's own moment, while they can still see it."""
    return _get_moment(session, moment_id, moments_authored_by(user_id), options)


def get_editable_moment(
    session: Session,
    user_id: uuid.UUID,
    moment_id: uuid.UUID,
) -> Moment:
    """The user's own moment, for changing it or what is attached to it
    (tags, people, moods, media). When its entry is in a journal where they
    may no longer write (they became a viewer), that is a 403."""
    moment = get_owned_moment(session, user_id, moment_id)
    journal_id = session.exec(
        select(Entry.journal_id).where(col(Entry.moment_id) == moment_id)
    ).first()
    if journal_id is not None:
        # EDIT_OWN never depends on Plus, so its state isn't looked up
        require(
            resolve_access(session, user_id, journal_id, entitlement=EXTRAS_UNAVAILABLE),
            Capability.EDIT_OWN,
        )
    return moment


def get_visible_moment(
    session: Session,
    user_id: uuid.UUID,
    moment_id: uuid.UUID,
    *,
    options: Optional[list[Any]] = None,
) -> Moment:
    """Any moment the user can see: their own, or one with a visible entry."""
    return _get_moment(session, moment_id, moments_visible_to(user_id), options)
