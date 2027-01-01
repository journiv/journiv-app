"""
Journal schemas.
"""
import uuid
from datetime import datetime
from typing import List, Literal, Optional

from pydantic import BaseModel, Field, field_validator

from app.models.enums import JournalColor
from app.schemas.base import TimestampMixin

ENTRY_TEMPLATE_MAX_LENGTH = 5000


def normalize_entry_template(value: Optional[str]) -> Optional[str]:
    """
    Unify line endings and drop trailing whitespace; leading whitespace and
    blank lines between questions are the writer's layout. Blank means no
    template.
    """
    if value is None:
        return None
    text = value.replace("\r\n", "\n").replace("\r", "\n").rstrip()
    return text or None


_ENTRY_TEMPLATE_DESCRIPTION = (
    "Plain text pre-filled into the body of every new entry written in this "
    "journal, e.g. a few fixed questions. Null or blank means no template."
)


class JournalBase(BaseModel):
    """Base journal schema."""
    title: str
    description: Optional[str] = None
    color: Optional[JournalColor] = None
    icon: Optional[str] = None
    entry_template: Optional[str] = Field(
        default=None,
        max_length=ENTRY_TEMPLATE_MAX_LENGTH,
        description=_ENTRY_TEMPLATE_DESCRIPTION,
    )

    @field_validator("entry_template")
    @classmethod
    def _normalize_entry_template(cls, v: Optional[str]) -> Optional[str]:
        return normalize_entry_template(v)


class JournalCreate(JournalBase):
    """Journal creation schema."""
    pass


class JournalUpdate(BaseModel):
    """Journal update schema.

    is_favorite and is_archived are the caller's own preferences: any member
    may set them. The other fields need the right to manage the journal.
    """
    title: Optional[str] = None
    description: Optional[str] = None
    color: Optional[JournalColor] = None
    icon: Optional[str] = None
    entry_template: Optional[str] = Field(
        default=None,
        max_length=ENTRY_TEMPLATE_MAX_LENGTH,
        description=(
            _ENTRY_TEMPLATE_DESCRIPTION
            + " Omit to leave unchanged; send null or an empty string to remove it."
        ),
    )
    is_favorite: Optional[bool] = None
    is_archived: Optional[bool] = None
    # Let members edit each other's entry titles and text
    co_editing: Optional[bool] = None

    @field_validator("entry_template")
    @classmethod
    def _normalize_entry_template(cls, v: Optional[str]) -> Optional[str]:
        return normalize_entry_template(v)


class UserSummary(BaseModel):
    """Who someone is, for attribution. ``name`` is "Former member" once the
    user no longer exists."""
    id: uuid.UUID
    name: str


class JournalPermissions(BaseModel):
    """What the caller may do in this journal. Clients must treat a missing
    object (an older server) as "you own this journal"."""
    can_create_entry: bool
    can_edit_others: bool
    can_delete_others: bool
    can_manage_journal: bool
    can_invite: bool
    can_change_roles: bool
    can_remove_members: bool
    can_manage_co_owners: bool
    can_transfer: bool
    can_stop_sharing: bool
    can_delete_journal: bool
    can_leave: bool
    can_export_all: bool
    can_export_own: bool
    can_publish: bool
    can_view_activity: bool


class PendingTransfer(BaseModel):
    to_user: UserSummary
    since: datetime


class JournalResponse(JournalBase, TimestampMixin):
    """Journal response schema.

    ``user_id`` is the owner. ``is_favorite``, ``is_archived`` and
    ``position`` are the caller's own preferences.
    """
    id: uuid.UUID
    user_id: uuid.UUID
    is_favorite: bool
    is_archived: bool
    position: Optional[int] = None
    entry_count: int
    total_words: int
    last_entry_at: Optional[datetime] = None
    created_at: datetime
    updated_at: datetime
    # Sharing (all optional, so older clients ignore them)
    is_shared: bool = False
    co_editing: bool = False
    access_role: Literal["owner", "co_owner", "writer", "viewer"] = "owner"
    owner: Optional[UserSummary] = None
    member_count: int = 0
    # Only for callers who can invite; otherwise null
    pending_invitation_count: Optional[int] = None
    # Only for the owner and the proposed new owner; otherwise null
    pending_transfer: Optional[PendingTransfer] = None
    include_in_timeline: bool = True
    permissions: Optional[JournalPermissions] = None


class JournalReorderItem(BaseModel):
    """Single journal reorder item."""
    id: uuid.UUID
    position: int = Field(..., ge=0, description="New position (0-indexed)")


class JournalReorderRequest(BaseModel):
    """Request to reorder multiple journals."""
    updates: List[JournalReorderItem] = Field(..., min_length=1, description="List of journal ID and position pairs")
