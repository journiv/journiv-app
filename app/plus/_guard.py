"""Core's own rules for the Plus API, the same whether Plus runs in this
process or in the sidecar."""

import re
from typing import Annotated

from fastapi import Depends, HTTPException, Request, status
from sqlmodel import Session, col, select

from app.core.config import settings
from app.core.database import get_session
from app.core.rate_limiting import sharing_rate_limit

_CO_OWNER_INVITE = re.compile(r"/plus/sharing/journals/[^/]+/members/?$")


@sharing_rate_limit("invite")
def _count_invitation(request: Request) -> None:
    """Counts one invitation; raises when the user sent too many."""


def refuse_outdated_plus(session: Session) -> None:
    """503 when this server has shared journals but its Plus module predates
    them: it doesn't know who may see what."""
    from app.core.access.entitlement import plus_supports_sharing
    from app.models.journal_membership import JournalMembership

    if plus_supports_sharing() is not False:
        return
    if session.exec(select(col(JournalMembership.id)).limit(1)).first() is not None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "error": "plus_outdated",
                "message": "Update the Journiv Plus service to the same version as Journiv.",
            },
        )


def plus_route_guard(
    request: Request, session: Annotated[Session, Depends(get_session)]
) -> None:
    """Runs before every /api/v1/plus route."""
    from app.services.sharing.members import sharing_disabled

    path = request.scope["path"]
    if path.rstrip("/").endswith("/plus/capabilities"):
        return
    refuse_outdated_plus(session)
    if request.method == "POST" and _CO_OWNER_INVITE.search(path):
        if not settings.sharing_enabled:
            raise sharing_disabled()
        _count_invitation(request)
