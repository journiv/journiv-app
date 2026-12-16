"""
Markdown Sync tracked-file model.

The sync state: one row per file Journiv has written into a vault.
`entity_kind` + `entity_id` replace an earlier `moment_id` + `source_media_id`
pair — stub files had no identity column at all, so a Person rename or
delete could not be reconciled safely. One generic pair covers every kind.
"""
import uuid
from datetime import datetime
from typing import Optional

from sqlalchemy import BigInteger, Column, ForeignKey
from sqlalchemy import Enum as SAEnum
from sqlmodel import Field, Index, UniqueConstraint

from app.models.base import BaseModel
from app.models.enums import SyncEntityKind, SyncFileKind


class SyncTargetFile(BaseModel, table=True):
    """One file Journiv has written into a vault, and what it represents."""
    __tablename__ = "sync_target_files"

    sync_target_id: uuid.UUID = Field(
        sa_column=Column(ForeignKey("sync_targets.id", ondelete="CASCADE"), nullable=False, index=True)
    )

    kind: SyncFileKind = Field(
        sa_column=Column(
            SAEnum(SyncFileKind, name="sync_file_kind_enum", values_callable=lambda x: [e.value for e in x]),
            nullable=False,
        )
    )
    entity_kind: SyncEntityKind = Field(
        default=SyncEntityKind.NONE,
        sa_column=Column(
            SAEnum(SyncEntityKind, name="sync_entity_kind_enum", values_callable=lambda x: [e.value for e in x]),
            nullable=False,
        ),
    )
    # The Journiv row this file represents; null for base/readme.
    entity_id: Optional[uuid.UUID] = Field(default=None)

    relative_path: str = Field(nullable=False)

    # sha256 of the bytes Journiv last wrote — the complete file, frontmatter
    # included (section 4.3's `SyncTargetFile.content_hash`, distinct from
    # the in-file `journiv_body_hash`, which covers only the rendered body).
    content_hash: str = Field(nullable=False)
    # sha256 of the render inputs; notes only.
    input_fingerprint: Optional[str] = Field(default=None)

    # Recorded immediately after Journiv's own write, so Journiv never
    # mistakes its own output for drift on the next run.
    disk_size: Optional[int] = Field(default=None, sa_column=Column(BigInteger, nullable=True))
    # Nanoseconds since the epoch: far past a 32-bit integer.
    disk_mtime_ns: Optional[int] = Field(default=None, sa_column=Column(BigInteger, nullable=True))

    byte_size: int = Field(default=0, sa_column=Column(BigInteger, nullable=False))
    written_at: datetime = Field(nullable=False)

    __table_args__ = (
        Index("idx_sync_target_files_entity", "sync_target_id", "entity_kind", "entity_id"),
        UniqueConstraint("sync_target_id", "relative_path", name="uq_sync_target_file_path"),
        Index("idx_sync_target_files_kind", "sync_target_id", "kind"),
    )
