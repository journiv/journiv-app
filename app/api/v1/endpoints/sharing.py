"""Shared journals: finding people, invitations, members and ownership
transfer (sharing plan §5.8, §5.10).

Errors carry ``detail = {"code", "message"}``. Basic sharing is free; the
co-owner role and the activity log are Journiv Plus routes.
"""
import uuid
from typing import Annotated, List

from fastapi import APIRouter, Depends, Query, Request, Response, status
from sqlmodel import Session

from app.api.dependencies import get_current_user
from app.api.v1.builders.journals import build_journal_response
from app.core.access import (
    Capability,
    NotAllowedChange,
    NotVisible,
    require,
    resolve_access,
)
from app.core.access.client_features import count_memberships_for_this_request
from app.core.access.errors import InvitationGone
from app.core.config import settings
from app.core.database import get_session
from app.core.exceptions import JournalNotFoundError
from app.core.rate_limiting import sharing_rate_limit
from app.models.user import User
from app.schemas.journal import JournalResponse
from app.schemas.sharing import (
    InvitationResponse,
    InviteRequest,
    JournalDeletionImpactResponse,
    MemberResponse,
    MyMembershipUpdate,
    RoleChangeRequest,
    TransferRequest,
    UserSearchResult,
)
from app.services.journal_service import JournalService
from app.services.sharing.deletion import journal_deletion_impact
from app.services.sharing.members import (
    MembershipService,
    search_users,
    sharing_disabled,
)

router = APIRouter(tags=["sharing"])

CurrentUser = Annotated[User, Depends(get_current_user)]
DbSession = Annotated[Session, Depends(get_session)]

_COMMON = {
    401: {"description": "Not authenticated"},
    404: {"description": "Journal not found, or not visible to you"},
}


def _journal_response(session: Session, journal_id: uuid.UUID, user_id: uuid.UUID) -> JournalResponse:
    try:
        view = JournalService(session).get_journal_view(journal_id, user_id)
    except JournalNotFoundError:
        raise NotVisible("Journal not found") from None
    return build_journal_response(view)


# --- finding people -------------------------------------------------------------


@router.get(
    "/users/search",
    response_model=List[UserSearchResult],
    responses={
        401: {"description": "Not authenticated"},
        403: {"description": "`sharing_disabled`"},
        422: {"description": "`q` must be 2 to 100 characters"},
        429: {"description": "Too many requests (60 a minute)"},
    },
)
@sharing_rate_limit("user_search")
async def search_people(
    request: Request,
    current_user: CurrentUser,
    session: DbSession,
    q: Annotated[str, Query(min_length=1, max_length=200)],
    limit: Annotated[int, Query(ge=1, le=10)] = 10,
):
    """Find someone to invite by name or email. Every signed-in user can
    find every active user this way."""
    if not settings.sharing_enabled:
        raise sharing_disabled()
    query = q.strip()
    if not 2 <= len(query) <= 100:
        raise NotAllowedChange("Search for 2 to 100 characters", "invalid_query")
    return search_users(session, current_user.id, query, limit)


# --- members ---------------------------------------------------------------------


@router.get(
    "/journals/{journal_id}/members",
    response_model=List[MemberResponse],
    responses=_COMMON,
)
async def list_members(journal_id: uuid.UUID, current_user: CurrentUser, session: DbSession):
    """The owner first, then members. Invitations and emails only for
    people who can invite."""
    return MembershipService(session, current_user.id).list_members(journal_id)


@router.post(
    "/journals/{journal_id}/members",
    response_model=MemberResponse,
    status_code=status.HTTP_201_CREATED,
    responses={
        **_COMMON,
        400: {"description": "`cannot_invite_self` or `cannot_invite_owner`"},
        403: {"description": "No right to invite, `sharing_disabled`, or `plus_required` (co_owner)"},
        409: {"description": "`already_member` or `already_invited`"},
        429: {"description": "Too many requests (30 an hour)"},
    },
)
@sharing_rate_limit("invite")
async def invite_member(
    request: Request,
    journal_id: uuid.UUID,
    body: InviteRequest,
    current_user: CurrentUser,
    session: DbSession,
):
    """Invite someone as a writer or viewer. They join when they accept."""
    return MembershipService(session, current_user.id).invite(journal_id, body.user_id, body.role)


# "me" is declared before "{user_id}" so it isn't read as an ID.
@router.patch(
    "/journals/{journal_id}/members/me",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={**_COMMON, 400: {"description": "`owner_always_in_timeline`"}},
)
async def update_my_membership(
    journal_id: uuid.UUID, body: MyMembershipUpdate, current_user: CurrentUser, session: DbSession
):
    """Show or hide a journal you're a member of in your timeline."""
    MembershipService(session, current_user.id).set_include_in_timeline(
        journal_id, body.include_in_timeline
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete(
    "/journals/{journal_id}/members/me",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={**_COMMON, 400: {"description": "`owner_cannot_leave`"}},
)
async def leave_journal(journal_id: uuid.UUID, current_user: CurrentUser, session: DbSession):
    """Leave a journal. Your entries stay in it, but you can no longer see them."""
    MembershipService(session, current_user.id).leave(journal_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch(
    "/journals/{journal_id}/members/{user_id}",
    response_model=MemberResponse,
    responses={
        **_COMMON,
        403: {"description": "No right to change roles, or `plus_required` (co_owner)"},
    },
)
async def change_member_role(
    journal_id: uuid.UUID,
    user_id: uuid.UUID,
    body: RoleChangeRequest,
    current_user: CurrentUser,
    session: DbSession,
):
    """Change a member or invitation between writer and viewer."""
    return MembershipService(session, current_user.id).change_role(journal_id, user_id, body.role)


@router.delete(
    "/journals/{journal_id}/members/{user_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={**_COMMON, 400: {"description": "`owner_cannot_leave`"}, 403: {"description": "No right"}},
)
async def remove_member(
    journal_id: uuid.UUID, user_id: uuid.UUID, current_user: CurrentUser, session: DbSession
):
    """Cancel an invitation or remove a member (yourself: leave). The
    removed member's entries stay in the journal."""
    MembershipService(session, current_user.id).remove(journal_id, user_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/journals/{journal_id}/unshare",
    response_model=JournalResponse,
    responses={**_COMMON, 403: {"description": "Only the owner can stop sharing"}},
)
async def stop_sharing(journal_id: uuid.UUID, current_user: CurrentUser, session: DbSession):
    """Remove every member and cancel every invitation. Their entries stay
    in the journal."""
    MembershipService(session, current_user.id).unshare(journal_id)
    return _journal_response(session, journal_id, current_user.id)


@router.get(
    "/journals/{journal_id}/deletion-impact",
    response_model=JournalDeletionImpactResponse,
    responses={**_COMMON, 403: {"description": "Only the owner can delete the journal"}},
)
async def get_journal_deletion_impact(
    journal_id: uuid.UUID, current_user: CurrentUser, session: DbSession
):
    """What deleting this journal removes: entries by you and by others, and
    how many members it has. For the delete confirmation."""
    access = resolve_access(session, current_user.id, journal_id)
    if access is None:
        raise NotVisible("Journal not found")
    require(access, Capability.DELETE_JOURNAL)
    return journal_deletion_impact(session, journal_id, current_user.id)


# --- ownership transfer ---------------------------------------------------------------


@router.post(
    "/journals/{journal_id}/transfer",
    response_model=JournalResponse,
    responses={
        **_COMMON,
        400: {"description": "`transfer_target_not_member`"},
        403: {"description": "Only the owner can transfer ownership"},
    },
)
async def propose_transfer(
    journal_id: uuid.UUID, body: TransferRequest, current_user: CurrentUser, session: DbSession
):
    """Offer ownership to an active member. They become the owner when they
    accept; you stay as a co-owner."""
    MembershipService(session, current_user.id).propose_transfer(journal_id, body.user_id)
    return _journal_response(session, journal_id, current_user.id)


@router.delete(
    "/journals/{journal_id}/transfer",
    response_model=JournalResponse,
    responses={**_COMMON, 403: {"description": "Only the owner"}},
)
async def cancel_transfer(journal_id: uuid.UUID, current_user: CurrentUser, session: DbSession):
    """Withdraw an ownership offer."""
    MembershipService(session, current_user.id).cancel_transfer(journal_id)
    return _journal_response(session, journal_id, current_user.id)


@router.post(
    "/journals/{journal_id}/transfer/accept",
    response_model=JournalResponse,
    responses={**_COMMON, 410: {"description": "The offer is no longer open"}},
)
async def accept_transfer(journal_id: uuid.UUID, current_user: CurrentUser, session: DbSession):
    """Become the owner of a journal offered to you."""
    count_memberships_for_this_request()
    MembershipService(session, current_user.id).accept_transfer(journal_id)
    return _journal_response(session, journal_id, current_user.id)


@router.post(
    "/journals/{journal_id}/transfer/decline",
    response_model=JournalResponse,
    responses=_COMMON,
)
async def decline_transfer(journal_id: uuid.UUID, current_user: CurrentUser, session: DbSession):
    """Turn down an ownership offer."""
    count_memberships_for_this_request()
    MembershipService(session, current_user.id).decline_transfer(journal_id)
    return _journal_response(session, journal_id, current_user.id)


# --- invitations addressed to me --------------------------------------------------------


@router.get(
    "/invitations",
    response_model=List[InvitationResponse],
    responses={401: {"description": "Not authenticated"}},
)
async def list_my_invitations(current_user: CurrentUser, session: DbSession):
    """Invitations to join journals, and ownership offers, addressed to you."""
    return MembershipService(session, current_user.id).list_invitations()


@router.post(
    "/invitations/{membership_id}/accept",
    response_model=JournalResponse,
    responses={
        401: {"description": "Not authenticated"},
        404: {"description": "Invitation not found"},
        410: {"description": "Declined, cancelled, or the membership has ended"},
    },
)
async def accept_invitation(membership_id: uuid.UUID, current_user: CurrentUser, session: DbSession):
    """Join the journal. Accepting again is fine."""
    # Whoever calls this knows about shared journals, header or not
    count_memberships_for_this_request()
    journal_id = MembershipService(session, current_user.id).accept_invitation(membership_id)
    try:
        return _journal_response(session, journal_id, current_user.id)
    except NotVisible:
        # Removed again, or the journal deleted, between joining and this answer
        raise InvitationGone("This journal is no longer shared with you") from None


@router.post(
    "/invitations/{membership_id}/decline",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={
        401: {"description": "Not authenticated"},
        404: {"description": "Invitation not found"},
        410: {"description": "No longer open"},
    },
)
async def decline_invitation(membership_id: uuid.UUID, current_user: CurrentUser, session: DbSession):
    """Turn down an invitation."""
    MembershipService(session, current_user.id).decline_invitation(membership_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
