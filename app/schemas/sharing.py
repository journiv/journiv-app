"""Schemas for shared journals."""
import uuid
from datetime import datetime
from typing import List, Literal, Optional

from pydantic import BaseModel

from app.schemas.journal import UserSummary


class OwnedSharedJournal(BaseModel):
    """A journal the user owns that has other active members."""
    id: uuid.UUID
    title: str
    member_count: int
    # Entries by other members, deleted with the journal
    other_members_entry_count: int


class DeletionImpactResponse(BaseModel):
    """What deleting the account would remove beyond the user's own data."""
    # The user's own entries in journals other people own (deleted with the account)
    entries_in_others_journals: int
    others_journal_count: int
    # Journals the user owns that other people write in; deleting the account
    # deletes their entries too, unless ownership is transferred first
    owned_shared_journals: List[OwnedSharedJournal]


class JournalDeletionImpactResponse(BaseModel):
    """What deleting one journal removes, for its confirmation (§5.7.6)."""
    entries_by_you: int
    # Entries by other members, deleted with the journal; their moments
    # stay with them as quick logs
    entries_by_others: int
    # Active members other than the owner
    member_count: int


MemberRole = Literal["co_owner", "writer", "viewer"]


class UserSearchResult(BaseModel):
    """Someone you can invite (any active user, D12)."""
    id: uuid.UUID
    name: str
    email: str


class MemberResponse(BaseModel):
    """A person in a journal. The owner comes first, with role "owner"."""
    user_id: uuid.UUID
    name: str
    # Only for callers who can invite
    email: Optional[str] = None
    role: Literal["owner", "co_owner", "writer", "viewer"]
    status: Literal["active", "invited"]
    invited_at: Optional[datetime] = None
    joined_at: Optional[datetime] = None


class InviteRequest(BaseModel):
    user_id: uuid.UUID
    # co_owner is a Plus extra with its own route: 403 plus_required here
    role: MemberRole


class RoleChangeRequest(BaseModel):
    # writer <-> viewer; any change to or from co_owner is a Plus route
    role: MemberRole


class MyMembershipUpdate(BaseModel):
    include_in_timeline: bool


class TransferRequest(BaseModel):
    user_id: uuid.UUID


class InvitationResponse(BaseModel):
    """An invitation addressed to you: to join a journal (kind "member") or
    to become its owner (kind "ownership")."""
    kind: Literal["member", "ownership"]
    # Set for kind "member": accept or decline it under /invitations
    membership_id: Optional[uuid.UUID] = None
    journal_id: uuid.UUID
    journal_title: str
    journal_color: Optional[str] = None
    journal_icon: Optional[str] = None
    owner: UserSummary
    invited_by: Optional[UserSummary] = None
    # The role you are invited as; for "ownership", your current role
    role: MemberRole
    invited_at: datetime
