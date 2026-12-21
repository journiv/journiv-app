"""
Entry schemas.
"""
import uuid
from datetime import datetime
from typing import Any, Dict, List, Literal, Optional, Union

from pydantic import BaseModel, Field, field_validator, model_validator

from app.models.enums import MediaType, UploadStatus
from app.schemas.base import TimestampMixin
from app.schemas.journal import UserSummary


class QuillOp(BaseModel):
    insert: Union[str, Dict[str, Any]]
    attributes: Optional[Dict[str, Any]] = None

    @field_validator("insert")
    @classmethod
    def validate_insert_content(cls, v):
        """Validate insert field based on type."""
        if isinstance(v, str):
            if len(v) > 100_000:
                raise ValueError("Text insert exceeds maximum size (100KB)")
        elif isinstance(v, dict):
            valid_keys = {'image', 'video', 'audio', 'formula', 'divider'}
            if not any(k in v for k in valid_keys):
                raise ValueError(
                    f"Invalid embed: must contain one of {valid_keys}, got {list(v.keys())}"
                )

            media_keys = [k for k in v.keys() if k in valid_keys]
            if len(media_keys) > 1:
                raise ValueError(f"Embed must have exactly one media key, got {media_keys}")
        return v

    @field_validator("attributes")
    @classmethod
    def validate_attributes_depth(cls, v):
        """Prevent deeply nested attributes (DoS protection)."""
        if v is None:
            return v

        def check_depth(obj, current_depth=0, max_depth=5):
            if current_depth > max_depth:
                raise ValueError(f"Attribute nesting exceeds maximum depth ({max_depth})")
            if isinstance(obj, dict):
                for value in obj.values():
                    check_depth(value, current_depth + 1, max_depth)
            elif isinstance(obj, list):
                for value in obj:
                    check_depth(value, current_depth + 1, max_depth)

        check_depth(v)
        return v


class QuillDelta(BaseModel):
    ops: List[QuillOp] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_ops_constraints(self) -> "QuillDelta":
        """
        Validate Delta structure constraints and ensure terminating newline.

        Ensures the terminating newline (Quill requirement) is present before
        enforcing the maximum op count to prevent off-by-one overflows.
        """
        # 1. Ensure delta ends with newline
        if not self.ops:
            self.ops = [QuillOp(insert="\n")]
        else:
            last_op = self.ops[-1]
            if not (isinstance(last_op.insert, str) and last_op.insert.endswith('\n')):
                self.ops.append(QuillOp(insert="\n"))

        # 2. Enforce size limit on the final state
        if len(self.ops) > 10_000:
            raise ValueError(f"Delta too large: {len(self.ops)} ops exceeds maximum (10,000)")

        return self



class EntryBase(BaseModel):
    """Base entry schema — content fields only. Metadata lives on Moment."""
    title: Optional[str] = None
    content_delta: Optional[QuillDelta] = None


class EntryCreate(EntryBase):
    """Entry creation schema."""
    journal_id: uuid.UUID
    moment_id: uuid.UUID
    primary_mood_id: Optional[uuid.UUID] = None


class EntryDraftCreate(EntryBase):
    """Draft entry creation schema."""
    journal_id: uuid.UUID
    moment_id: uuid.UUID
    primary_mood_id: Optional[uuid.UUID] = None


class EntryUpdate(BaseModel):
    """Entry update schema — content fields only."""
    title: Optional[str] = None
    content_delta: Optional[QuillDelta] = None
    journal_id: Optional[uuid.UUID] = None
    is_draft: Optional[bool] = None
    is_favorite: Optional[bool] = None
    expected_updated_at: Optional[datetime] = Field(
        default=None,
        description=(
            "The entry's `updated_at` as the client last saw it. When given, the "
            "update is refused with 409 if the entry has changed since, so a save "
            "cannot silently discard an edit made on another device. Omit it for "
            "last-write-wins."
        ),
    )


class EntryResponse(EntryBase, TimestampMixin):
    """Entry response schema."""
    id: uuid.UUID
    journal_id: uuid.UUID
    moment_id: uuid.UUID
    word_count: int
    is_draft: bool = False
    is_favorite: bool = False
    user_id: uuid.UUID
    public_id: Optional[str] = Field(
        default=None,
        description="Public URL-safe identifier (12 chars, generated on first publish)",
    )
    slug: Optional[str] = Field(
        default=None,
        description="URL slug generated from title (user-customizable)",
    )
    is_published: bool = Field(
        default=False,
        description="Whether this entry is publicly published",
    )
    is_indexed: bool = Field(
        default=False,
        description="Whether published entry should be indexed by search engines",
    )
    content_plain_text: Optional[str] = None
    created_at: datetime
    updated_at: datetime
    # Sharing (optional, so older clients ignore them). ``user_id`` is the author.
    author: Optional[UserSummary] = None
    last_edited_by: Optional[UserSummary] = None
    can_edit: bool = True
    can_delete: bool = True
    last_edited_by_user_id: Optional[uuid.UUID] = Field(default=None, exclude=True)


class EntryPreviewResponse(TimestampMixin):
    """Entry preview schema for listings (truncated content)."""
    id: uuid.UUID
    title: Optional[str] = None
    content_plain_text: Optional[str] = None
    journal_id: uuid.UUID
    moment_id: uuid.UUID
    word_count: int = 0
    is_draft: bool = False
    is_favorite: bool = False
    public_id: Optional[str] = Field(
        default=None,
        description="Public URL-safe identifier (12 chars, generated on first publish)",
    )
    slug: Optional[str] = Field(
        default=None,
        description="URL slug generated from title (user-customizable)",
    )
    is_published: bool = Field(
        default=False,
        description="Whether this entry is publicly published",
    )
    is_indexed: bool = Field(
        default=False,
        description="Whether published entry should be indexed by search engines",
    )
    created_at: datetime
    updated_at: datetime

    @model_validator(mode="after")
    def truncate_preview_content(self) -> "EntryPreviewResponse":
        if self.content_plain_text and len(self.content_plain_text) > 280:
            self.content_plain_text = self.content_plain_text[:280].rstrip() + "..."
        return self




class MomentMediaBase(BaseModel):
    """Base moment media schema."""
    media_type: MediaType
    file_path: Optional[str] = None
    original_filename: Optional[str] = None
    file_size: Optional[int] = None
    mime_type: str
    thumbnail_path: Optional[str] = None
    display_path: Optional[str] = None
    duration: Optional[float] = None
    width: Optional[int] = None
    height: Optional[int] = None
    alt_text: Optional[str] = None
    upload_status: UploadStatus = UploadStatus.PENDING
    file_metadata: Optional[str] = None


class MediaBase(MomentMediaBase):
    """Shared media base schema."""


class MomentMediaExternalFields(BaseModel):
    """External provider fields (internal use)."""
    external_provider: Optional[str] = None
    external_asset_id: Optional[str] = None
    external_url: Optional[str] = None
    external_created_at: Optional[datetime] = None
    external_metadata: Optional[Dict[str, Any]] = None


class MomentMediaCreate(MomentMediaBase, MomentMediaExternalFields):
    """Moment media creation schema."""
    moment_id: uuid.UUID
    checksum: Optional[str] = None


class MomentMediaCreateRequest(MomentMediaBase):
    """Moment media creation schema for public API."""
    moment_id: uuid.UUID
    checksum: Optional[str] = None


class MediaOrigin(BaseModel):
    """Optional origin metadata for external media."""
    source: Literal["internal", "immich"]
    external_id: Optional[str] = None
    external_url: Optional[str] = None


class MomentMediaExternalResponseFields(BaseModel):
    """External provider fields (excluded from response serialization)."""
    external_provider: Optional[str] = Field(default=None, exclude=True)
    external_asset_id: Optional[str] = Field(default=None, exclude=True)
    external_url: Optional[str] = Field(default=None, exclude=True)
    external_created_at: Optional[datetime] = Field(default=None, exclude=True)
    external_metadata: Optional[Dict[str, Any]] = Field(default=None, exclude=True)


class MediaResponseBase(MediaBase, MomentMediaExternalResponseFields, TimestampMixin):
    """Shared media response schema."""
    file_path: Optional[str] = Field(default=None, exclude=True)
    display_path: Optional[str] = Field(default=None, exclude=True)
    thumbnail_path: Optional[str] = Field(default=None, exclude=True)
    id: uuid.UUID
    created_at: datetime
    checksum: Optional[str] = None
    processing_error: Optional[str] = None
    # Audio only: 400 amplitude buckets, 0-100. None until processing has run.
    waveform_peaks: Optional[List[int]] = None
    signed_url: Optional[str] = None
    signed_thumbnail_url: Optional[str] = None
    signed_url_expires_at: Optional[int] = None
    signed_thumbnail_expires_at: Optional[int] = None
    origin: Optional[MediaOrigin] = None

    @model_validator(mode="after")
    def validate_source_presence(self):
        """Ensure media has either local or external source."""
        if self.upload_status in {UploadStatus.PENDING, UploadStatus.FAILED}:
            return self
        # Check local source
        has_local = self.file_path is not None and self.file_size is not None

        # Check external source
        has_external = self.external_provider is not None and (
            self.external_asset_id is not None or self.external_url is not None
        )

        if not (has_local or has_external):
            raise ValueError("Media must have either a local file or an external source")

        return self


class MomentMediaResponse(MediaResponseBase):
    """Media response schema — all media is moment-owned."""
    moment_id: uuid.UUID
