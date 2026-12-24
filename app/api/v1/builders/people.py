import uuid
from typing import Iterable

from fastapi.responses import JSONResponse
from sqlmodel import Session, col, select

from app.core.exceptions import ConcurrentModificationError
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


def concurrent_modification_response(session: Session, exc: ConcurrentModificationError) -> JSONResponse:
    """The 409 for a save that would discard someone else's edit. ``detail``
    stays the message; who edited last and when are additive."""
    last_editor = user_summaries(session, [exc.last_edited_by_user_id]).get(
        exc.last_edited_by_user_id  # type: ignore[arg-type]
    )
    return JSONResponse(
        status_code=409,
        content={
            "detail": str(exc),
            "current_updated_at": exc.current_updated_at.isoformat() if exc.current_updated_at else None,
            "last_edited_by": last_editor.model_dump(mode="json") if last_editor else None,
        },
    )
