"""
Shared moment lookup helpers.

``get_owned_moment`` is for author-only writes; ``get_visible_moment`` for
reads. Both go through the access layer, and both answer a moment the
caller can't see as missing.
"""
import uuid
from typing import Any, Optional

from sqlmodel import Session, col, select

from app.core.access import moments_authored_by, moments_visible_to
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


def get_visible_moment(
    session: Session,
    user_id: uuid.UUID,
    moment_id: uuid.UUID,
    *,
    options: Optional[list[Any]] = None,
) -> Moment:
    """Any moment the user can see: their own, or one with a visible entry."""
    return _get_moment(session, moment_id, moments_visible_to(user_id), options)
