"""
User-related models.
"""
import uuid
from datetime import datetime
from typing import TYPE_CHECKING, List, Optional, Union

from pydantic import EmailStr, HttpUrl, field_validator
from sqlalchemy import Column, ForeignKey, Integer, text
from sqlalchemy import Enum as SQLAlchemyEnum
from sqlmodel import CheckConstraint, Field, Index, Relationship, String

from .base import BaseModel, TimestampMixin
from .enums import Theme, UserRole

if TYPE_CHECKING:
    from app.models.integration import Integration

    from .activity import Activity
    from .activity_group import ActivityGroup
    from .analytics import WritingStreak
    from .entry import Entry
    from .external_identity import ExternalIdentity
    from .goal import Goal, GoalLog
    from .goal_category import GoalCategory
    from .journal import Journal
    from .moment import Moment
    from .mood import Mood
    from .mood_group import MoodGroup
    from .person import Person
    from .person_group import PersonGroup
    from .prompt import Prompt
    from .tag import Tag


class User(BaseModel, table=True):
    """
    User model
    """
    __tablename__ = "user"

    email: EmailStr = Field(
        sa_column=Column(String(255), unique=True, nullable=False)
    )
    password: str = Field(..., min_length=8)  # Hashed password
    name: str = Field(..., max_length=100, sa_column=Column(String(100), nullable=False))
    role: UserRole = Field(
        default=UserRole.USER,
        sa_column=Column(
            SQLAlchemyEnum(
                UserRole,
                name="user_role_enum",
                native_enum=True,
                values_callable=lambda x: [e.value for e in x]
            ),
            nullable=False,
            server_default=text("'user'")
        )
    )
    is_active: bool = Field(default=True)
    # Raised whenever every refresh token for this user must stop working: a
    # password change (any of the three paths) or "Sign out all devices".
    # Refresh tokens carry it as the "tv" claim; /auth/refresh rejects a token
    # whose "tv" differs. Tokens issued before this column existed have no
    # "tv" and count as 0.
    token_version: int = Field(
        default=0,
        sa_column=Column(
            Integer, nullable=False, server_default=text("0"), default=0
        ),
    )
    profile_picture_url: Optional[HttpUrl] = Field(
        default=None,
        sa_column=Column(String(512), nullable=True)
    )
    last_login_at: Optional[datetime] = None

    # Relations
    journals: List["Journal"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )
    user_prompts: List["Prompt"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )
    settings: Optional["UserSettings"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan", "uselist": False}
    )
    tags: List["Tag"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )
    people: List["Person"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"},
    )
    person_groups: List["PersonGroup"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"},
    )
    writing_streak: Optional["WritingStreak"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan", "uselist": False}
    )
    external_identities: List["ExternalIdentity"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )
    entries: List["Entry"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )
    moments: List["Moment"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )
    integrations: List["Integration"] = Relationship(
                back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )

    activities: List["Activity"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )
    activity_groups: List["ActivityGroup"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )
    moods: List["Mood"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )
    mood_groups: List["MoodGroup"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )
    goals: List["Goal"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )
    goal_categories: List["GoalCategory"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )
    goal_logs: List["GoalLog"] = Relationship(
        back_populates="user",
        sa_relationship_kwargs={"cascade": "all, delete-orphan"}
    )

    # Table constraints and indexes
    __table_args__ = (
        # Index for quickly filtering active/inactive users.
        Index('idx_user_active', 'is_active'),
        # Constraints
        CheckConstraint("length(name) > 0", name='check_name_not_empty'),
    )

    @field_validator('role', mode='before')
    @classmethod
    def validate_role(cls, v: Union[str, UserRole]) -> UserRole:
        """
        Coerce string role values to UserRole enum.

        This validator handles backward compatibility for databases where role
        is stored as a string (VARCHAR) and ensures proper enum deserialization.
        """
        if isinstance(v, UserRole):
            return v
        if isinstance(v, str):
            try:
                return UserRole(v)
            except ValueError as exc:
                raise ValueError(
                    f"Invalid role: {v}. Must be one of: {[r.value for r in UserRole]}"
                ) from exc
        raise ValueError(f"Role must be a string or UserRole enum, got {type(v)}")

    @field_validator('email')
    @classmethod
    def validate_email(cls, v):
        if v is None:
            return v
        return str(v).lower().strip()

    @field_validator('name')
    @classmethod
    def validate_name(cls, v):
        if not v or len(v.strip()) == 0:
            raise ValueError('Name cannot be empty')
        return v.strip()


class UserSettings(TimestampMixin, table=True):
    """
    User settings and preferences.
    """
    __tablename__ = "user_settings"

    id: Optional[int] = Field(default=None, primary_key=True)
    user_id: uuid.UUID = Field(
        sa_column=Column(
            ForeignKey("user.id", ondelete="CASCADE"),
            unique=True,
            nullable=False
        )
    )
    daily_prompt_enabled: bool = Field(default=True)
    time_zone: str = Field(default="UTC", max_length=50)
    push_notifications: bool = Field(default=True)
    reminder_time: Optional[str] = Field(None, max_length=5)  # HH:MM format
    writing_goal_daily: int = Field(default=500, ge=1, le=10000)  # Words per day (default: 500)
    start_of_week_day: int = Field(default=0, ge=0, le=6)  # 0=Monday ... 6=Sunday
    time_format: str = Field(default="system", max_length=20)  # system, twelve_hour, twenty_four_hour
    temperature_unit: str = Field(default="celsius", max_length=20)  # celsius, fahrenheit
    theme: str = Field(default="light", max_length=20)  # light, dark, auto

    # Relations
    user: "User" = Relationship(back_populates="settings")

    # Table constraints and indexes
    __table_args__ = (
        # Constraints
        CheckConstraint('writing_goal_daily > 0', name='check_goal_positive'),
        CheckConstraint('start_of_week_day >= 0 AND start_of_week_day <= 6', name='check_start_of_week_day_valid'),
        CheckConstraint("time_format IN ('system', 'twelve_hour', 'twenty_four_hour')", name='check_time_format_valid'),
        CheckConstraint("temperature_unit IN ('celsius', 'fahrenheit')", name='check_temperature_unit_valid'),
        CheckConstraint("theme IN ('light', 'dark', 'auto')", name='check_theme_valid'),
    )

    @field_validator('theme')
    @classmethod
    def validate_theme(cls, v):
        """Validate theme using Theme enum."""
        allowed_themes = {theme.value for theme in Theme}
        if v not in allowed_themes:
            raise ValueError(f'Invalid theme: {v}. Must be one of {sorted(allowed_themes)}')
        return v

    @field_validator('time_format')
    @classmethod
    def validate_time_format(cls, v):
        allowed_formats = {'system', 'twelve_hour', 'twenty_four_hour'}
        if v not in allowed_formats:
            raise ValueError(f'time_format must be one of {sorted(allowed_formats)}')
        return v

    @field_validator('temperature_unit')
    @classmethod
    def validate_temperature_unit(cls, v):
        allowed_units = {'celsius', 'fahrenheit'}
        if v not in allowed_units:
            raise ValueError(f'temperature_unit must be one of {sorted(allowed_units)}')
        return v

    @field_validator('time_zone')
    @classmethod
    def validate_timezone(cls, v):
        """Validate that timezone is a valid IANA timezone identifier."""
        if not v:
            return v
        from app.core.time_utils import validate_timezone
        if not validate_timezone(v):
            import re
            # Allow UTC offsets as a fallback
            if re.fullmatch(r'UTC([+-]\d{1,2})?(:[0-5]\d)?', v):
                return v
            raise ValueError(f'Invalid timezone: "{v}". Must be a valid IANA timezone name (e.g., "America/New_York") or a UTC offset (e.g., "UTC-5").')
        return v

    @field_validator('reminder_time')
    @classmethod
    def validate_reminder_time(cls, v):
        if v and not v.strip():
            return None
        if v:
            import re
            # Validate time format (HH:MM)
            if not re.match(r'^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$', v.strip()):
                raise ValueError('reminder_time must be in HH:MM format')
            return v.strip()
        return v
