import uuid
from typing import Iterable

from sqlmodel import Session, col, select

from app.models.user import User
from app.schemas.journal import UserSummary

FORMER_MEMBER = "Former member"


def user_summaries(session: Session, user_ids: Iterable[uuid.UUID | None]) -> dict[uuid.UUID, UserSummary]:
    """Names for attribution, in one query. A user who no longer exists is
    "Former member"."""
    ids = {uid for uid in user_ids if uid is not None}
    if not ids:
        return {}
    names = dict(session.exec(select(col(User.id), col(User.name)).where(col(User.id).in_(ids))).all())
    return {uid: UserSummary(id=uid, name=names.get(uid, FORMER_MEMBER)) for uid in ids}
