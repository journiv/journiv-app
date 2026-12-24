"""
Journal sharing: memberships and the activity log.

The owner of a journal is always ``Journal.user_id``; membership rows hold
only the other people (co-owners, writers, viewers) and pending invitations.
Status and role are strings with CHECK constraints rather than native enums,
so new values need no ALTER TYPE.
"""
import uuid
from datetime import datetime
from enum import StrEnum
from typing import Optional

from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Uuid,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlmodel import JSON, CheckConstraint, Field, Index

from app.core.time_utils import utc_now

from .base import BaseModel

JSONType = JSONB().with_variant(JSON, "sqlite")


class MembershipRole(StrEnum):
    CO_OWNER = "co_owner"
    WRITER = "writer"
    VIEWER = "viewer"


class MembershipStatus(StrEnum):
    INVITED = "invited"
    ACTIVE = "active"
    DECLINED = "declined"
    CANCELLED = "cancelled"
    LEFT = "left"
    REMOVED = "removed"


# Rows in these states are "current": at most one per (journal, user).
CURRENT_MEMBERSHIP_STATUSES = (MembershipStatus.INVITED, MembershipStatus.ACTIVE)

_CURRENT_WHERE = "status IN ('invited', 'active')"


class JournalMembership(BaseModel, table=True):
    """A non-owner's place in a journal, or an invitation to one.

    An ``invited`` row grants nothing. Old rows (declined, left, removed...)
    are kept as history; inviting someone again creates a new row.
    """

    __tablename__ = "journal_membership"

    journal_id: uuid.UUID = Field(
        sa_column=Column(ForeignKey("journal.id", ondelete="CASCADE"), nullable=False)
    )
    user_id: uuid.UUID = Field(
        sa_column=Column(ForeignKey("user.id", ondelete="CASCADE"), nullable=False)
    )
    role: str = Field(sa_column=Column(String(16), nullable=False))
    status: str = Field(sa_column=Column(String(16), nullable=False))
    invited_by_user_id: Optional[uuid.UUID] = Field(
        default=None,
        sa_column=Column(ForeignKey("user.id", ondelete="SET NULL"), nullable=True),
    )
    invited_at: datetime = Field(
        default_factory=utc_now,
        sa_column=Column(DateTime(timezone=True), nullable=False),
    )
    joined_at: Optional[datetime] = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
    ended_at: Optional[datetime] = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
    # The member's own preferences for this journal (the owner's live on Journal)
    is_favorite: bool = Field(
        default=False,
        sa_column=Column(Boolean, nullable=False, server_default=text("false")),
    )
    is_archived: bool = Field(
        default=False,
        sa_column=Column(Boolean, nullable=False, server_default=text("false")),
    )
    position: Optional[int] = Field(
        default=None, sa_column=Column(Integer, nullable=True)
    )
    include_in_timeline: bool = Field(
        default=True,
        sa_column=Column(Boolean, nullable=False, server_default=text("true")),
    )

    __table_args__ = (
        CheckConstraint(
            "role IN ('co_owner', 'writer', 'viewer')",
            name="check_journal_membership_role",
        ),
        CheckConstraint(
            "status IN ('invited', 'active', 'declined', 'cancelled', 'left', 'removed')",
            name="check_journal_membership_status",
        ),
        Index(
            "uq_journal_membership_current",
            "journal_id",
            "user_id",
            unique=True,
            sqlite_where=text(_CURRENT_WHERE),
            postgresql_where=text(_CURRENT_WHERE),
        ),
        Index("idx_journal_membership_user_status", "user_id", "status"),
        Index("idx_journal_membership_journal_status", "journal_id", "status"),
    )


class JournalActivityAction(StrEnum):
    MEMBER_INVITED = "member_invited"
    INVITATION_ACCEPTED = "invitation_accepted"
    INVITATION_DECLINED = "invitation_declined"
    INVITATION_CANCELLED = "invitation_cancelled"
    MEMBER_ROLE_CHANGED = "member_role_changed"
    MEMBER_REMOVED = "member_removed"
    MEMBER_LEFT = "member_left"
    OWNERSHIP_TRANSFER_PROPOSED = "ownership_transfer_proposed"
    OWNERSHIP_TRANSFER_CANCELLED = "ownership_transfer_cancelled"
    OWNERSHIP_TRANSFERRED = "ownership_transferred"
    CO_EDITING_CHANGED = "co_editing_changed"
    ENTRY_DELETED_BY_MODERATOR = "entry_deleted_by_moderator"
    SHARING_STOPPED = "sharing_stopped"


class JournalActivity(BaseModel, table=True):
    """Append-only log of sharing events. Never stores titles, text or filenames.

    ``action`` is checked in code against JournalActivityAction, not with a
    CHECK constraint, so Plus can add actions without a migration.
    """

    __tablename__ = "journal_activity"

    journal_id: uuid.UUID = Field(
        sa_column=Column(ForeignKey("journal.id", ondelete="CASCADE"), nullable=False)
    )
    actor_user_id: Optional[uuid.UUID] = Field(
        default=None,
        sa_column=Column(ForeignKey("user.id", ondelete="SET NULL"), nullable=True),
    )
    action: str = Field(sa_column=Column(String(48), nullable=False))
    target_user_id: Optional[uuid.UUID] = Field(
        default=None, sa_column=Column(Uuid, nullable=True)
    )
    target_entry_id: Optional[uuid.UUID] = Field(
        default=None, sa_column=Column(Uuid, nullable=True)
    )
    extra: Optional[dict] = Field(default=None, sa_column=Column(JSONType, nullable=True))

    __table_args__ = (
        Index("idx_journal_activity_journal_created", "journal_id", "created_at"),
    )
