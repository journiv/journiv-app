"""
Media service for file upload and processing.
"""
import asyncio
import json
import logging
import mimetypes
import os
import subprocess
import tempfile
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path, PurePosixPath
from typing import Any, BinaryIO, Dict, Optional, Tuple

import magic
from fastapi import UploadFile
from sqlalchemy import update
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlmodel import Session, col, func, or_, select

from app.core.access import (
    AccessDenied,
    AccessError,
    media_authored_by,
    media_visible_to,
    moment_record_owned_by,
    moments_authored_by,
)
from app.core.config import get_settings
from app.core.database import get_session_context
from app.core.exceptions import (
    FileTooLargeError,
    FileValidationError,
    InvalidFileTypeError,
    InvalidMediaTypeError,
    MediaNotFoundError,
)
from app.core.logging_config import log_error, log_file_upload, log_info, log_warning
from app.core.media_signing import (
    _extract_media_id_from_source,
    attach_signed_urls,
    attach_signed_urls_with_original_fallback,
    signed_url_for_journiv,
)
from app.models.entry import Entry
from app.models.enums import MediaType, UploadStatus
from app.models.integration import Integration, IntegrationProvider
from app.models.moment import Moment, MomentMedia
from app.schemas.entry import MomentMediaResponse
from app.schemas.media import (
    MediaBatchSignError,
    MediaBatchSignRequest,
    MediaBatchSignResponse,
    MediaBatchSignResult,
)
from app.schemas.media_library import MediaLibraryItem
from app.schemas.moment import MomentMediaThumbnail, PeopleMatch
from app.services.audio_waveform import extract_waveform
from app.services.media_storage_service import MediaStorageService
from app.services.moment_lookup import MomentNotFoundError, get_editable_moment
from app.utils.import_export.media_handler import MediaHandler
from app.utils.quill_delta import extract_media_sources

try:
    from PIL import Image as PILImage
    from PIL import ImageOps as PILImageOps
    Image = PILImage
except ImportError:
    Image = None

# Register HEIF support for HEIC images
try:
    from pillow_heif import register_heif_opener
    register_heif_opener()
    _HEIF_SUPPORT = True
except ImportError:
    _HEIF_SUPPORT = False

# Structured logging
logger = logging.getLogger(__name__)
settings = get_settings()


class ImmichIntegrationNotConnectedError(Exception):
    """Raised when Immich integration is not connected."""


class ImmichIntegrationInactiveError(Exception):
    """Raised when Immich integration is inactive."""


@dataclass
class _AudioRelocation:
    """A file moved from the video directory to the audio directory.

    `moved` is False when the audio path already held the same content (the same
    bytes were reclassified earlier); the source is then only removed once the
    database commit has succeeded.
    """
    old_relative: str
    new_relative: str
    old_path: Path
    new_path: Path
    moved: bool


@dataclass
class _AudioConversion:
    """An audio file re-encoded as AAC in an M4A container.

    `created` is False when the M4A already existed (identical bytes were
    converted earlier) and was adopted. The source is removed only once the
    database commit has succeeded; a created M4A is removed if it failed.
    """
    old_relative: str
    new_relative: str
    old_path: Path
    new_path: Path
    file_size: int
    created: bool


class MediaService:
    """Service class for media operations."""

    # Constants for thumbnail and media processing
    THUMBNAIL_SIZE = (300, 300)
    THUMBNAIL_QUALITY = 85
    FFMPEG_DEFAULT_TIMEOUT = 300
    FFPROBE_DEFAULT_TIMEOUT = 300
    VIDEO_THUMBNAIL_SEEK_TIME = "00:00:01"

    # Containers whose sniffed MIME cannot say audio from video, mapped to the
    # MIME an audio-only file in that container should carry.
    # libmagic's name for an M4A-branded MP4; stored under the standard type.
    NORMALISED_AUDIO_MIME = {"audio/x-m4a": "audio/mp4"}

    AV_CONTAINER_AUDIO_MIME = {
        "video/webm": "audio/webm",
        "audio/webm": "audio/webm",
        "video/mp4": "audio/mp4",
        "audio/mp4": "audio/mp4",
    }

    # Audio codecs that not every browser can play back: iOS Safari fails on
    # browser-recorded WebM/Opus. Audio in these is re-encoded to AAC-LC in an
    # M4A container, which plays everywhere.
    CONVERT_TO_M4A_CODECS = frozenset({"opus", "vorbis"})
    M4A_BITRATE_PER_CHANNEL = 64_000

    # Use MediaHandler constants to avoid duplication
    MIME_TYPE_MAP = MediaHandler.MIME_TYPE_MAP
    IMAGE_EXTENSIONS = MediaHandler.IMAGE_EXTENSIONS
    VIDEO_EXTENSIONS = MediaHandler.VIDEO_EXTENSIONS
    AUDIO_EXTENSIONS = MediaHandler.AUDIO_EXTENSIONS

    # HEIC/HEIF support — delegate to MediaHandler as single source of truth
    HEIC_EXTENSIONS = MediaHandler.HEIC_EXTENSIONS
    HEIC_MIME_TYPES = MediaHandler.HEIC_MIME_TYPES
    DISPLAY_VERSION_QUALITY = 82  # WebP quality for display versions

    def __init__(self, session: Optional[Session] = None):
        self.session = session
        self.settings = settings
        # Ensure media_root is always an absolute path to avoid path resolution issues
        self.media_root = Path(self.settings.media_root).resolve()
        self.media_root.mkdir(parents=True, exist_ok=True)

        # Initialize media storage service for unified storage
        self.media_storage_service = MediaStorageService(self.media_root, session)

        # Cache libmagic detector if available; fall back to best-effort detection
        try:
            self._magic = magic.Magic(mime=True)
        except Exception as exc:
            logger.warning("libmagic unavailable: %s", exc)
            self._magic = None

        # Build allowlists for MIME types and extensions from settings for configurability
        self.allowed_mime_types = {mime.lower() for mime in (self.settings.allowed_media_types or [])}
        self.allowed_extensions = {ext.lower() for ext in (self.settings.allowed_file_extensions or [])}

    def _get_session(self, session: Optional[Session]) -> Session:
        effective = session or self.session
        if effective is None:
            raise ValueError("Database session is required for this operation")
        return effective

    def _normalize_media_type(self, media_type: MediaType | str) -> str:
        """Normalize media type to lowercase string value."""
        if isinstance(media_type, MediaType):
            return media_type.value.lower()
        return str(media_type).lower()

    def _discard_saved_upload(self, media_info: Dict[str, Any], user_id: uuid.UUID) -> None:
        try:
            self.media_storage_service.delete_media(
                relative_path=media_info["file_path"],
                checksum=media_info["checksum"],
                user_id=str(user_id),
                force=True,
            )
        except (RuntimeError, OSError) as exc:
            log_warning(f"Failed to remove a refused upload: {exc}")

    def _get_moment_for_user(
        self,
        session: Session,
        moment_id: uuid.UUID,
        user_id: uuid.UUID,
    ) -> Moment:
        try:
            return get_editable_moment(session, user_id, moment_id)
        except MomentNotFoundError:
            log_warning(f"Moment not found for user {user_id}: {moment_id}")
            raise

    def _get_media_path(self, filename: str, media_type: MediaType | str) -> Path:
        """Get the full path for a media file."""
        media_type_lower = self._normalize_media_type(media_type)
        if media_type_lower == "image":
            return self.media_root / "images" / filename
        elif media_type_lower == "video":
            return self.media_root / "videos" / filename
        elif media_type_lower == "audio":
            return self.media_root / "audio" / filename
        else:
            return self.media_root / filename

    def _get_thumbnail_path(
        self,
        filename: str,
        media_type: Optional[MediaType | str] = None,
        user_id: Optional[str] = None
    ) -> Optional[Path]:
        """Get the thumbnail path for a media file in standardized format.

        Returns None for media types that cannot generate thumbnails.
        """
        if media_type is None:
            return None

        media_type_lower = self._normalize_media_type(media_type)
        if user_id:
            if '/' in user_id or '\\' in user_id or '..' in user_id:
                raise ValueError("user_id contains invalid path characters")
            if media_type_lower == "image":
                return self.media_root / user_id / "images" / "thumbnails" / filename
            elif media_type_lower == "video":
                return self.media_root / user_id / "videos" / "thumbnails" / filename
            elif media_type_lower == "audio":
                return self.media_root / user_id / "audio" / "thumbnails" / filename
            else:
                return None

        if media_type_lower == "image":
            return self.media_root / "images" / "thumbnails" / filename
        elif media_type_lower == "video":
            return self.media_root / "videos" / "thumbnails" / filename
        elif media_type_lower == "audio":
            return self.media_root / "audio" / "thumbnails" / filename
        else:
            # Unknown media types cannot generate thumbnails
            return None

    def _get_immich_base_url(self, session: Session, user_id: uuid.UUID) -> str | None:
        immich_integration = session.exec(
            select(Integration)
            .where(Integration.user_id == user_id)
            .where(Integration.provider == IntegrationProvider.IMMICH)
        ).first()
        return immich_integration.base_url if immich_integration else None

    def get_immich_base_url(self, user_id: uuid.UUID) -> str | None:
        session = self._get_session(self.session)
        return self._get_immich_base_url(session, user_id)

    def get_immich_integration(self, session: Session, user_id: uuid.UUID) -> Integration | None:
        return session.exec(
            select(Integration)
            .where(Integration.user_id == user_id)
            .where(Integration.provider == IntegrationProvider.IMMICH)
        ).first()

    def require_active_immich_integration(self, session: Session, user_id: uuid.UUID) -> Integration:
        integration = self.get_immich_integration(session, user_id)
        if not integration:
            raise ImmichIntegrationNotConnectedError(
                "Immich integration not connected. Please connect in Settings."
            )
        if not integration.is_active:
            raise ImmichIntegrationInactiveError(
                "Immich integration is inactive. Please reconnect in Settings."
            )
        return integration

    def get_signed_moment_media(
        self,
        session: Session,
        user_id: uuid.UUID,
        moment_id: uuid.UUID,
        *,
        include_incomplete: bool = False,
    ) -> list[MomentMediaResponse]:
        media_items = session.exec(
            select(MomentMedia)
            .where(
                col(MomentMedia.moment_id) == moment_id,
                media_visible_to(user_id),
            )
            .order_by(col(MomentMedia.created_at), col(MomentMedia.id))
        ).all()
        moment = session.get(Moment, moment_id) if media_items else None
        # The "open in Immich" link is only for the author: the address of
        # someone's own Immich (often on their home network) isn't shared.
        immich_base_url = (
            self._get_immich_base_url(session, user_id)
            if moment is not None and moment.user_id == user_id
            else None
        )
        signed_media: list[MomentMediaResponse] = []
        for media_item in media_items:
            try:
                response = MomentMediaResponse.model_validate(media_item)
                response = MomentMediaResponse.model_validate(
                    attach_signed_urls_with_original_fallback(
                        response,
                        media_item,
                        str(user_id),
                        include_incomplete=include_incomplete,
                        external_base_url=immich_base_url,
                    )
                )
                signed_media.append(response)
            except Exception as exc:
                log_warning(
                    exc,
                    message="Failed to sign moment media item",
                    user_id=str(user_id),
                    moment_id=str(moment_id),
                    media_id=str(getattr(media_item, "id", "")),
                )
        return signed_media

    def get_media_library(
        self,
        session: Session,
        user_id: uuid.UUID,
        *,
        limit: int = 60,
        cursor_logged_at_utc: Optional[datetime] = None,
        cursor_id: Optional[uuid.UUID] = None,
        journal_id: Optional[uuid.UUID] = None,
        media_type: Optional[MediaType] = None,
        mood_ids: Optional[list[uuid.UUID]] = None,
        person_ids: Optional[list[uuid.UUID]] = None,
        people_match: PeopleMatch = PeopleMatch.any,
        tag_ids: Optional[list[uuid.UUID]] = None,
        activity_ids: Optional[list[uuid.UUID]] = None,
        goal_id: Optional[uuid.UUID] = None,
    ) -> Tuple[list[MediaLibraryItem], Optional[datetime], Optional[uuid.UUID]]:
        """
        A flat, paginated view of the user's completed media across all moments.

        Ordered newest-first by the owning moment's timestamp so a moment's
        photos stay together and the grid reads like the Timeline. Draft moments
        are excluded, exactly as the Timeline excludes them. Only ``completed``
        media appears — pending/failed items are still visible in the reader but
        would be noise in a browse wall.

        The entity-scope filters (mood, person, tag, activity, goal) narrow to
        media of the moments ``GET /moments`` would list for the same scope.
        """
        # Imported here: moment_service reaches back into this module.
        from app.services.moment_service import MomentService

        statement = (
            select(
                MomentMedia,
                col(Moment.logged_date_tz),
                col(Moment.logged_at_utc),
                col(Moment.logged_timezone),
            )
            .join(Moment, col(MomentMedia.moment_id) == Moment.id)
            .where(
                moments_authored_by(user_id),
                col(MomentMedia.upload_status) == UploadStatus.COMPLETED,
            )
        )

        if journal_id:
            statement = statement.join(
                Entry, col(Entry.moment_id) == Moment.id
            ).where(col(Entry.journal_id) == journal_id)
        else:
            # Exclude draft moments the same way the Timeline does: a moment with
            # no entry is a quick log and stays; a moment whose entry is a draft
            # is hidden.
            statement = statement.outerjoin(
                Entry, col(Entry.moment_id) == Moment.id
            ).where(
                (col(Entry.id).is_(None)) | (col(Entry.is_draft).is_(False))
            )

        statement = MomentService(session).apply_scope_filters(
            statement,
            user_id=user_id,
            mood_ids=mood_ids,
            person_ids=person_ids,
            people_match=people_match,
            tag_ids=tag_ids,
            activity_ids=activity_ids,
            goal_id=goal_id,
        )

        if media_type is not None:
            statement = statement.where(
                col(MomentMedia.media_type) == media_type
            )

        if cursor_logged_at_utc is not None and cursor_id is not None:
            statement = statement.where(
                (col(Moment.logged_at_utc) < cursor_logged_at_utc)
                | (
                    (col(Moment.logged_at_utc) == cursor_logged_at_utc)
                    & (col(MomentMedia.id) < cursor_id)
                )
            )

        statement = statement.order_by(
            col(Moment.logged_at_utc).desc(),
            col(MomentMedia.id).desc(),
        ).limit(limit + 1)

        rows = list(session.exec(statement))
        next_cursor_logged_at_utc: Optional[datetime] = None
        next_cursor_id: Optional[uuid.UUID] = None
        if len(rows) > limit:
            _, last_logged_at, _, _ = rows[limit - 1]
            last_media = rows[limit - 1][0]
            next_cursor_logged_at_utc = last_logged_at
            next_cursor_id = last_media.id
            rows = rows[:limit]

        immich_base_url = self._get_immich_base_url(session, user_id)
        items: list[MediaLibraryItem] = []
        for media_item, logged_date_tz, logged_at_utc, logged_timezone in rows:
            try:
                signed = MomentMediaResponse.model_validate(media_item)
                signed = attach_signed_urls(
                    signed,
                    str(user_id),
                    external_base_url=immich_base_url,
                )
                items.append(
                    MediaLibraryItem(
                        id=signed.id,
                        moment_id=media_item.moment_id,
                        media_type=signed.media_type,
                        mime_type=signed.mime_type,
                        width=signed.width,
                        height=signed.height,
                        duration=signed.duration,
                        alt_text=signed.alt_text,
                        upload_status=signed.upload_status,
                        signed_url=signed.signed_url,
                        signed_thumbnail_url=signed.signed_thumbnail_url,
                        signed_url_expires_at=signed.signed_url_expires_at,
                        signed_thumbnail_expires_at=signed.signed_thumbnail_expires_at,
                        created_at=signed.created_at,
                        logged_date_tz=logged_date_tz,
                        logged_at_utc=logged_at_utc,
                        logged_timezone=logged_timezone,
                    )
                )
            except Exception as exc:
                log_warning(
                    exc,
                    message="Failed to sign media library item",
                    user_id=str(user_id),
                    media_id=str(getattr(media_item, "id", "")),
                )
        return items, next_cursor_logged_at_utc, next_cursor_id

    def get_moment_media_thumbnails(
        self,
        session: Session,
        user_id: uuid.UUID,
        moment_ids: list[uuid.UUID],
    ) -> tuple[dict[uuid.UUID, int], dict[uuid.UUID, list[MomentMediaThumbnail]]]:
        if not moment_ids:
            return {}, {}
        media_items = session.exec(
            select(MomentMedia)
            .where(
                col(MomentMedia.moment_id).in_(moment_ids),
                media_visible_to(user_id),
            )
            .order_by(col(MomentMedia.created_at).desc())
        ).all()
        immich_base_url = self._get_immich_base_url(session, user_id)
        media_counts: dict[uuid.UUID, int] = {}
        media_map: dict[uuid.UUID, list[MomentMediaThumbnail]] = {}
        for media_item in media_items:
            if media_item.moment_id is None:
                continue
            media_counts[media_item.moment_id] = media_counts.get(media_item.moment_id, 0) + 1

            # Generate signed URLs for this media item
            response = MomentMediaResponse.model_validate(media_item)
            response = attach_signed_urls(
                response,
                str(user_id),
                include_incomplete=True,
                external_base_url=immich_base_url,
            )

            # Add thumbnail to the list for this moment
            thumbnail = MomentMediaThumbnail(
                id=response.id,
                media_type=response.media_type,
                signed_thumbnail_url=response.signed_thumbnail_url,
            )

            if media_item.moment_id not in media_map:
                media_map[media_item.moment_id] = []
            media_map[media_item.moment_id].append(thumbnail)
        return media_counts, media_map

    def _detect_mime(self, file_content: bytes) -> str:
        """Detect MIME type from bytes, used for uploaded content."""
        try:
            return magic.from_buffer(file_content, mime=True)
        except (ImportError, Exception):
            # Fallback to MediaHandler.detect_mime using a temporary file if needed,
            # but since we have bytes, we'll try to guess from common headers or just return octet-stream
            # for backward compatibility with the existing _detect_mime behavior.
            return "application/octet-stream"

    def _generate_filename(self, original_filename: str, user_id: str) -> str:
        """Generate a unique filename with sanitized original name."""
        safe_original = MediaHandler.sanitize_filename(original_filename)
        file_extension = Path(safe_original).suffix.lower()
        unique_id = str(uuid.uuid4())
        return f"{user_id}_{unique_id}{file_extension}"

    async def save_uploaded_file(
        self,
        original_filename: str,
        user_id: str,
        media_type: MediaType,
        file_content: Optional[bytes] = None,
        file_path: Optional[str] = None,
        file_stream: Optional[BinaryIO] = None,
        file_size_override: Optional[int] = None,
        mime_type_override: Optional[str] = None
    ) -> Dict[str, Any]:
        """
        Save an uploaded file using unified MediaStorageService.

        Args:
            original_filename: Original filename from upload
            user_id: User UUID string
            media_type: MediaType enum
            file_content: File content as bytes (optional)
            file_path: Path to file on disk (optional, for large files)
            file_stream: File-like object for streaming uploads (optional)
            file_size_override: Optional size override for file_stream (bytes)
            mime_type_override: Optional MIME type override (used with file_stream)

        Returns:
            Dict with file metadata
        """
        if not file_content and not file_path and file_stream is None:
            raise ValueError("Either file_content, file_path, or file_stream must be provided")
        if sum(bool(value) for value in (file_content, file_path, file_stream)) > 1:
            raise ValueError("Only one of file_content, file_path, or file_stream can be provided")

        # Determine media type directory
        media_type_lower = self._normalize_media_type(media_type)
        if media_type_lower == "image":
            media_type_dir = "images"
        elif media_type_lower == "video":
            media_type_dir = "videos"
        elif media_type_lower == "audio":
            media_type_dir = "audio"
        else:
            raise InvalidMediaTypeError(
                f"Invalid or unrecognized media type: original={media_type!r}, normalized={media_type_lower!r}"
            )

        # Get file extension
        safe_original = MediaHandler.sanitize_filename(original_filename)
        extension = Path(safe_original).suffix or ".bin"

        # Prepare source stream
        source_stream = None
        should_close_stream = False

        try:
            if file_path:
                file_obj = Path(file_path)
                if not file_obj.exists():
                    raise ValueError(f"File not found: {file_path}")
                file_size = file_obj.stat().st_size
                source_stream = file_obj.open('rb')
                should_close_stream = True
                header = source_stream.read(2048)
                source_stream.seek(0)
                mime_type = self._detect_mime(header)
            elif file_stream is not None:
                source_stream = file_stream
                should_close_stream = False
                if file_size_override is not None:
                    file_size = file_size_override
                else:
                    try:
                        if source_stream.seekable():
                            source_stream.seek(0, 2)
                            file_size = source_stream.tell()
                            source_stream.seek(0)
                        else:
                            raise ValueError("file_size_override required for non-seekable streams")
                    except Exception as exc:
                        raise ValueError(f"Failed to determine stream size: {exc}") from exc
                if mime_type_override:
                    mime_type = mime_type_override
                else:
                    if not source_stream.seekable():
                        raise ValueError("mime_type_override required for non-seekable streams")
                    header = source_stream.read(2048)
                    source_stream.seek(0)
                    mime_type = self._detect_mime(header)
            else:
                if file_content is None:
                    raise ValueError("file_content is required when file_path and file_stream are not provided")
                source_stream = BytesIO(file_content)
                file_size = len(file_content)
                mime_type = self._detect_mime(file_content)

            # Store using storage service (per-user deduplication)
            # Run synchronously - file I/O is blocking anyway
            relative_path, checksum, was_deduplicated = await asyncio.to_thread(
                self.media_storage_service.store_media,
                source=source_stream,
                user_id=user_id,
                media_type=media_type_dir,
                extension=extension,
                checksum=None  # Will be calculated
            )

            full_file_path = self.media_storage_service.get_full_path(relative_path)

            return {
                "filename": Path(relative_path).name,
                "file_path": relative_path,
                "original_filename": safe_original,
                "file_size": file_size,
                "mime_type": mime_type,
                "thumbnail_path": None,  # Will be generated in background
                "media_type": media_type,
                "upload_status": UploadStatus.PENDING,
                "checksum": checksum,
                "full_file_path": str(full_file_path),  # For background processing
                "was_deduplicated": was_deduplicated
            }
        finally:
            if should_close_stream and source_stream:
                source_stream.close()

    async def get_media_info(self, file_path: str) -> Dict[str, Any]:
        """Get detailed information about a media file."""
        path = Path(file_path)
        if not path.exists():
            raise MediaNotFoundError("Media file not found")

        # Get file stats
        stat = path.stat()
        file_size = stat.st_size

        # Get MIME type using centralized MediaHandler
        mime_type = MediaHandler.detect_mime(path)

        # Get media type from MIME type, falling back to extension when needed
        suffix = path.suffix.lower()
        if mime_type.startswith('image/'):
            media_type = MediaType.IMAGE
        elif mime_type.startswith('video/'):
            media_type = MediaType.VIDEO
        elif mime_type.startswith('audio/'):
            media_type = MediaType.AUDIO
        else:
            # Fallback to extension-based detection using class constants
            if suffix in self.IMAGE_EXTENSIONS:
                media_type = MediaType.IMAGE
                mime_type = self.MIME_TYPE_MAP.get(suffix, "image/jpeg")
            elif suffix in self.VIDEO_EXTENSIONS:
                media_type = MediaType.VIDEO
                mime_type = self.MIME_TYPE_MAP.get(suffix, "video/mp4")
            elif suffix in self.AUDIO_EXTENSIONS:
                media_type = MediaType.AUDIO
                mime_type = self.MIME_TYPE_MAP.get(suffix, "audio/mpeg")
            else:
                media_type = MediaType.UNKNOWN
                mime_type = "application/octet-stream"

        # Get dimensions for images and videos
        width = None
        height = None
        duration = None

        if media_type == MediaType.IMAGE and Image is not None:
            try:
                with Image.open(path) as img:
                    width, height = self._oriented_size(img)
            except Exception:
                pass
        elif media_type == MediaType.VIDEO:
            # Extract video dimensions using helper method
            dimensions = self._get_video_dimensions(path)
            if dimensions:
                width = dimensions.get("width")
                height = dimensions.get("height")

        return {
            "file_path": str(path),
            "file_size": file_size,
            "mime_type": mime_type,
            "media_type": media_type,
            "width": width,
            "height": height,
            "duration": duration,
            "created_at": datetime.fromtimestamp(stat.st_ctime),
            "modified_at": datetime.fromtimestamp(stat.st_mtime)
        }

    def _validate_file_internal(self, file_content: bytes, filename: str) -> Tuple[bool, str]:
        """Core validation logic shared by all validation methods."""
        try:
            # Check file size using shared utility
            if not MediaHandler.validate_file_size(len(file_content), self.settings.max_file_size_mb):
                return False, f"File size exceeds maximum limit of {self.settings.max_file_size_mb}MB"

            # Check MIME type and extension using shared MediaHandler logic
            mime_type = self._detect_mime(file_content)
            allowed_mime_types = self.settings.allowed_media_types or []
            if not MediaHandler.validate_media_type(mime_type, allowed_mime_types):
                return False, f"Mime type {mime_type} not allowed"

            file_ext = Path(filename).suffix.lower()
            allowed_extensions = self.settings.allowed_file_extensions or []
            if allowed_extensions and file_ext not in allowed_extensions:
                return False, f"File extension {file_ext} not allowed"

            return True, "File is valid"
        except Exception as e:
            log_error(e)
            return False, "File validation failed"

    def validate_file_sync(self, file_content: bytes, filename: str) -> Tuple[bool, str]:
        """Validate file content and extension synchronously.

        This is the core validation logic used by both sync and async methods.
        """
        return self._validate_file_internal(file_content, filename)

    async def validate_file(self, file_content: bytes, filename: str) -> Tuple[bool, str]:
        """Async wrapper for validate_file_sync."""
        return self._validate_file_internal(file_content, filename)

    def get_supported_formats(self) -> Dict[str, list]:
        """Get supported file formats from configuration."""
        # Group extensions by media type using class constants
        formats = {"images": [], "videos": [], "audio": []}

        # Map extensions to media types based on class constants
        for ext in self.allowed_extensions:
            ext_lower = ext.lower()
            if ext_lower in self.IMAGE_EXTENSIONS:
                formats["images"].append(ext)
            elif ext_lower in self.VIDEO_EXTENSIONS:
                formats["videos"].append(ext)
            elif ext_lower in self.AUDIO_EXTENSIONS:
                formats["audio"].append(ext)

        return formats

    async def _check_file_size(self, file: UploadFile) -> None:
        """Check if file size is within limits."""
        if hasattr(file, 'size') and file.size:
            if not MediaHandler.validate_file_size(file.size, self.settings.max_file_size_mb):
                raise FileTooLargeError(
                    f"File too large. Maximum size: {self.settings.max_file_size_mb}MB"
                )

    async def _read_file_content(self, file: UploadFile) -> bytes:
        """Read file content from UploadFile."""
        try:
            content = await file.read()
            return content
        except Exception as e:
            log_error(e, request_id="", user_email="")
            raise FileValidationError("Failed to read file") from None

    def _validate_file_content(self, file_content: bytes, filename: str) -> None:
        """Validate file content and raise appropriate exceptions if invalid.

        This method uses the centralized validation logic and converts
        the result to appropriate exceptions.
        """
        is_valid, error_message = self._validate_file_internal(file_content, filename)

        if not is_valid:
            # Convert validation message to appropriate exception
            normalized_msg = (error_message or "").lower()
            if "file size" in normalized_msg or "exceeds" in normalized_msg:
                raise FileTooLargeError(error_message)
            elif "mime type" in normalized_msg:
                raise InvalidFileTypeError(error_message)
            elif "extension" in normalized_msg:
                raise FileValidationError(error_message)
            else:
                # Generic validation error
                raise FileValidationError(error_message or "File validation failed")

    def _validate_streamed_upload(self, file_size: int, filename: str, header_bytes: bytes) -> None:
        """Validate size, MIME type, and extension for streamed uploads."""
        if not MediaHandler.validate_file_size(file_size, self.settings.max_file_size_mb):
            raise FileTooLargeError(
                f"File size exceeds maximum limit of {self.settings.max_file_size_mb}MB"
            )

        allowed_mime_types = {mime.lower() for mime in (self.settings.allowed_media_types or [])} or self.allowed_mime_types
        allowed_extensions = {ext.lower() for ext in (self.settings.allowed_file_extensions or [])} or self.allowed_extensions

        mime_type = self._detect_mime(header_bytes)
        if allowed_mime_types and mime_type.lower() not in allowed_mime_types:
            raise InvalidFileTypeError(f"Mime type {mime_type} not allowed")

        file_ext = Path(filename).suffix.lower()
        if allowed_extensions and file_ext not in allowed_extensions:
            raise FileValidationError(f"File extension {file_ext} not allowed")

    def _detect_media_type(self, file_content: bytes) -> MediaType:
        """Detect media type from file content."""
        try:
            mime_type = self._detect_mime(file_content)

            if mime_type.startswith('image/'):
                return MediaType.IMAGE
            elif mime_type.startswith('video/'):
                return MediaType.VIDEO
            elif mime_type.startswith('audio/'):
                return MediaType.AUDIO
            else:
                raise InvalidFileTypeError("Unsupported media type")
        except Exception as e:
            if isinstance(e, InvalidFileTypeError):
                raise
            log_error(e, request_id="", user_email="")
            raise FileValidationError("Failed to determine media type") from None

    @classmethod
    def _name_for_stored_file(
        cls, filename: Optional[str], stored_path: Optional[str]
    ) -> Optional[str]:
        """`filename` with its extension changed to the stored file's.

        A voice note uploaded as `note.webm` and stored as AAC downloads as
        `note.m4a`. A name without a recognised media extension keeps all of it
        and gains the stored one.
        """
        if not filename or not stored_path:
            return filename
        stored_suffix = PurePosixPath(stored_path).suffix.lower()
        current_suffix = PurePosixPath(filename).suffix
        if not stored_suffix or current_suffix.lower() == stored_suffix:
            return filename
        if current_suffix.lower() in (
            cls.IMAGE_EXTENSIONS | cls.VIDEO_EXTENSIONS | cls.AUDIO_EXTENSIONS
        ):
            filename = filename[: -len(current_suffix)]
        return f"{filename}{stored_suffix}"

    @staticmethod
    def _needs_display_version(file_path: Path, mime_type: str) -> bool:
        """
        Check if a file needs a web-compatible display version.

        Args:
            file_path: Path to the file
            mime_type: MIME type of the file

        Returns:
            True if file is HEIC/HEIF and needs WebP display version
        """
        ext = file_path.suffix.lower()
        return ext in MediaService.HEIC_EXTENSIONS or mime_type in MediaService.HEIC_MIME_TYPES

    @staticmethod
    def _build_display_path(original_path: Path) -> Path:
        """
        Build path for display version file.

        Pattern: {checksum}_display.webp
        Example: /data/media/abc123/images/def456.heic -> /data/media/abc123/images/def456_display.webp

        Args:
            original_path: Path to original file

        Returns:
            Path to display version file
        """
        stem = original_path.stem  # filename without extension
        parent = original_path.parent
        return parent / f"{stem}_display.webp"

    def _generate_heic_display_version(self, heic_path: Path) -> Optional[Path]:
        """
        Generate WebP display version from HEIC/HEIF file.

        Args:
            heic_path: Path to HEIC/HEIF file

        Returns:
            Path to generated WebP file, or None if generation failed
        """
        if not _HEIF_SUPPORT or not Image:
            log_warning(f"HEIF/PIL support not available, cannot generate display version for {heic_path}")
            return None

        display_path = self._build_display_path(heic_path)
        tmp_path = display_path.with_suffix(".tmp.webp")

        try:
            with PILImage.open(heic_path) as img:
                # pillow-heif applies the HEIF rotation on decode; this covers
                # any residual EXIF orientation so the WebP is upright.
                img = PILImageOps.exif_transpose(img)
                if img.mode not in ('RGB', 'RGBA'):
                    img = img.convert('RGB')

                img.save(
                    tmp_path,
                    format='WEBP',
                    quality=self.DISPLAY_VERSION_QUALITY,
                    method=6,
                )

            tmp_path.rename(display_path)
            log_info(f"Generated WebP display version: {display_path}")
            return display_path

        except Exception as e:
            log_warning(f"Failed to generate display version for {heic_path}: {e}")
            tmp_path.unlink(missing_ok=True)
            display_path.unlink(missing_ok=True)
            return None

    async def upload_media(
        self,
        file: UploadFile,
        user_id: uuid.UUID,
        moment_id: uuid.UUID,
        alt_text: Optional[str] = None,
        session: Optional[Session] = None
    ) -> Dict[str, Any]:
        """
        Upload and process a media file.

        This is the main entry point for media upload that handles all business logic.
        Media is always owned by a Moment via moment_id.

        Args:
            file: The uploaded file
            user_id: ID of the user uploading the file
            moment_id: ID of the moment to attach media to
            alt_text: Optional alt text for the media
            session: Optional database session for creating media record

        Returns:
            Dict containing media information or database record

        Raises:
            FileTooLargeError: If file exceeds size limit
            FileValidationError: If file validation fails
            InvalidFileTypeError: If file type is not supported
            MomentNotFoundError: If moment doesn't exist
        """
        # 1. Check file size before reading (if provided by upload implementation)
        await self._check_file_size(file)

        # 2. Prefer single-write streaming when the underlying file is seekable
        filename = file.filename or "unknown"
        source_stream = file.file
        file_size = file.size if hasattr(file, "size") and file.size else None
        header_bytes = b""
        use_temp_fallback = not source_stream.seekable()

        if not use_temp_fallback:
            try:
                if file_size is None:
                    source_stream.seek(0, 2)
                    file_size = source_stream.tell()
                    source_stream.seek(0)
                header_bytes = source_stream.read(2048)
                source_stream.seek(0)
            except Exception:
                use_temp_fallback = True

        if file_size is None:
            use_temp_fallback = True

        temp_file = None
        temp_path = None

        # Outer try-finally ensures temp file cleanup on ANY exception
        try:
            if use_temp_fallback:
                if source_stream.seekable():
                    try:
                        source_stream.seek(0)
                    except Exception:
                        pass
                temp_file = tempfile.NamedTemporaryFile(delete=False)
                temp_path = Path(temp_file.name)
                file_size = 0
                header_bytes = b""
                max_bytes = self.settings.max_file_size_mb * 1024 * 1024

                try:
                    while True:
                        chunk = await file.read(1024 * 1024)
                        if not chunk:
                            break
                        if not header_bytes:
                            header_bytes = chunk[:2048]
                        file_size += len(chunk)
                        if file_size > max_bytes:
                            raise FileTooLargeError(
                                f"File size exceeds maximum limit of {self.settings.max_file_size_mb}MB"
                            )
                        temp_file.write(chunk)
                finally:
                    if temp_file is not None:
                        temp_file.close()

            # 3. Validate file content and detect media type
            if file_size is None:
                raise ValueError("Unable to determine uploaded file size")
            self._validate_streamed_upload(file_size, filename, header_bytes)
            media_type = self._detect_media_type(header_bytes)

            # 4. Verify moment exists and belongs to user (short-lived session)
            with get_session_context() as validation_session:
                self._get_moment_for_user(validation_session, moment_id, user_id)

            # 5. Save file
            if use_temp_fallback:
                media_info = await self.save_uploaded_file(
                    original_filename=filename,
                    user_id=str(user_id),
                    media_type=media_type,
                    file_path=str(temp_path)
                )
            else:
                media_info = await self.save_uploaded_file(
                    original_filename=filename,
                    user_id=str(user_id),
                    media_type=media_type,
                    file_stream=source_stream,
                    file_size_override=file_size,
                    mime_type_override=self._detect_mime(header_bytes)
                )
        finally:
            # Always cleanup temp file if it was created
            if use_temp_fallback and temp_path is not None and temp_path.exists():
                temp_path.unlink()

        media_record = None
        full_file_path_result = None

        # Finalize DB write in a short-lived session to avoid holding connections during file I/O.
        with get_session_context() as db_session:
            # Saving a large file takes a while: they may have been removed from
            # the journal, or become a viewer, since the check above
            try:
                self._get_moment_for_user(db_session, moment_id, user_id)
            except (AccessError, MomentNotFoundError):
                if media_info.get("file_path") and not media_info.get("was_deduplicated"):
                    self._discard_saved_upload(media_info, user_id)
                raise

            # Check if MomentMedia record already exists for this moment and checksum
            # This prevents duplicate media within the same moment
            checksum = media_info.get("checksum")
            if checksum and isinstance(checksum, str) and checksum.strip():
                existing_entry_media = db_session.exec(
                    select(MomentMedia).where(
                        MomentMedia.moment_id == moment_id,
                        MomentMedia.checksum == checksum
                    )
                ).first()

                if existing_entry_media:
                    log_info(
                        "Media already associated with target, returning existing record",
                        user_id=str(user_id),
                        moment_id=str(moment_id),
                        checksum=checksum[:16] if (checksum and len(checksum) >= 16) else checksum,
                        media_id=str(existing_entry_media.id)
                    )
                    full_file_path_result = str(self.media_storage_service.get_full_path(existing_entry_media.file_path))
                    db_session.expunge(existing_entry_media)
                    media_record = existing_entry_media

            # Only process new media if no existing record was found
            if media_record is None:
                # Try to find existing media with the same checksum for this user
                existing_media = None
                if checksum:
                    stmt = (
                        select(MomentMedia)
                        .join(Moment, col(MomentMedia.moment_id) == Moment.id)
                        .where(
                            col(MomentMedia.checksum) == checksum,
                            moment_record_owned_by(user_id),
                        )
                    )
                    existing_media = db_session.exec(stmt).first()

                if existing_media:
                    if (
                        not media_info.get("was_deduplicated")
                        and media_info.get("file_path")
                        and media_info.get("file_path") != existing_media.file_path
                    ):
                        try:
                            self.media_storage_service.delete_media(
                                relative_path=media_info["file_path"],
                                checksum=media_info["checksum"],
                                user_id=str(user_id),
                                force=True,
                            )
                        except (RuntimeError, OSError) as delete_exc:
                            log_warning(f"Failed to cleanup duplicate uploaded file: {delete_exc}")
                    # Reuse existing media metadata, create new record for this moment
                    original_filename = media_info["original_filename"]
                    if existing_media.mime_type != media_info.get("mime_type"):
                        # Stored in another format (a voice note converted to
                        # M4A): name the download after the file it serves.
                        original_filename = self._name_for_stored_file(
                            original_filename, existing_media.file_path
                        )
                    media_record = MomentMedia(
                        moment_id=moment_id,
                        media_type=existing_media.media_type,
                        file_path=existing_media.file_path,
                        original_filename=original_filename,
                        file_size=existing_media.file_size,
                        mime_type=existing_media.mime_type,
                        thumbnail_path=existing_media.thumbnail_path,
                        display_path=existing_media.display_path,
                        alt_text=alt_text,
                        upload_status=existing_media.upload_status,
                        file_metadata=existing_media.file_metadata,
                        checksum=existing_media.checksum,
                        width=existing_media.width,
                        height=existing_media.height,
                        duration=existing_media.duration,
                        waveform_peaks=existing_media.waveform_peaks,
                    )
                    log_info(
                        "Reused deduplicated media",
                        user_id=str(user_id),
                        checksum=(
                            media_info['checksum'][:16]
                            if (media_info.get('checksum') and len(media_info['checksum']) >= 16)
                            else media_info.get('checksum')
                        )
                    )
                else:
                    # Create new media record
                    media_record = MomentMedia(
                        moment_id=moment_id,
                        media_type=media_type,
                        file_path=media_info["file_path"],
                        original_filename=media_info["original_filename"],
                        file_size=media_info["file_size"],
                        mime_type=media_info["mime_type"],
                        thumbnail_path=media_info["thumbnail_path"],
                        alt_text=alt_text,
                        upload_status=UploadStatus.PENDING,
                        file_metadata=media_info.get("file_metadata"),
                        checksum=media_info.get("checksum"),
                    )

                try:
                    db_session.add(media_record)
                    db_session.commit()
                    db_session.refresh(media_record)

                    log_file_upload(
                        media_info.get("original_filename")
                        or media_info.get("file_path")
                        or "unknown",
                        media_info["file_size"],
                        True,
                        request_id="",
                        user_email=str(user_id),
                    )
                    db_session.expunge(media_record)

                except IntegrityError as exc:
                    db_session.rollback()
                    # Check if this is the duplicate moment_media constraint violation
                    error_str = str(exc)
                    if "uq_moment_media_moment_checksum" in error_str:
                        # Race condition: media was created by concurrent request
                        checksum_value = media_info.get("checksum")
                        if checksum_value:
                            existing = db_session.exec(
                                select(MomentMedia).where(
                                    MomentMedia.moment_id == moment_id,
                                    MomentMedia.checksum == checksum_value
                                )
                            ).first()
                            if existing:
                                log_info(
                                    "Media already associated with moment (race condition), using existing record",
                                    user_id=str(user_id),
                                    moment_id=str(moment_id),
                                    checksum=checksum_value[:16] if len(checksum_value) >= 16 else checksum_value,
                                    media_id=str(existing.id)
                                )
                                full_file_path_result = str(self.media_storage_service.get_full_path(existing.file_path))
                                db_session.expunge(existing)
                                media_record = existing

                        if media_record is None:
                            # If checksum is missing or existing record not found, log and re-raise
                            log_warning(
                                "IntegrityError for moment_media constraint but existing record not found",
                                user_id=str(user_id),
                                moment_id=str(moment_id),
                                checksum=checksum_value[:16] if checksum_value and len(checksum_value) >= 16 else None
                            )

                    if media_record is None:
                        # Re-raise if it's a different IntegrityError or existing record not found
                        # But cleanup first if not deduplicated to avoid orphaned files
                        if not media_info.get("was_deduplicated") and media_info.get("file_path"):
                            try:
                                self.media_storage_service.delete_media(
                                    relative_path=media_info["file_path"],
                                    checksum=media_info["checksum"],
                                    user_id=str(user_id),
                                    force=True
                                )
                                log_info(f"Cleaned up orphaned file after IntegrityError: {media_info['file_path']}", user_id=str(user_id))
                            except (RuntimeError, OSError) as delete_exc:
                                log_warning(f"Failed to cleanup uploaded file after IntegrityError: {delete_exc}")
                        raise
                except SQLAlchemyError as exc:
                    db_session.rollback()
                    log_error(exc)
                    # Only delete file if it wasn't deduplicated
                    if not media_info.get("was_deduplicated"):
                        # Force delete since DB record was never committed
                        try:
                            self.media_storage_service.delete_media(
                                relative_path=media_info["file_path"],
                                checksum=media_info["checksum"],
                                user_id=str(user_id),
                                force=True  # Force deletion since no DB record exists
                            )
                        except (RuntimeError, OSError) as delete_exc:
                            log_warning(f"Failed to cleanup uploaded file after DB error: {delete_exc}")
                    raise

            self._refresh_moment_media_count(db_session, moment_id, commit=True)

        # Return after context manager has exited
        return {
            "media_record": media_record,
            "full_file_path": full_file_path_result or media_info["full_file_path"],
        }

    def _commit(self) -> None:
        """Commit database changes with proper error handling."""
        session = self._get_session(self.session)
        try:
            session.commit()
        except SQLAlchemyError as exc:
            session.rollback()
            log_error(exc)
            raise

    def _refresh_moment_media_count(
        self,
        session: Session,
        moment_id: uuid.UUID,
        *,
        commit: bool = False,
    ) -> None:
        """Recalculate and persist denormalized media_count for a moment.

        Always written as one UPDATE from the database's own count. Comparing
        against the in-session Moment first was unsafe: the media_count
        triggers change the row behind the ORM's back, so a stale in-session
        value could match the true count while the stored one did not, and
        the write was skipped. The ORM statement also syncs any loaded Moment.
        """
        total_media = int(
            session.exec(
                select(func.count(MomentMedia.id)).where(MomentMedia.moment_id == moment_id)
            ).one()
            or 0
        )
        session.execute(
            update(Moment)
            .where(col(Moment.id) == moment_id)
            .values(media_count=total_media)
        )
        if commit:
            session.commit()

    def _get_media_by_id(self, media_id: str, user_id: str) -> MomentMedia:
        """Get media record by ID with ownership validation."""
        try:
            media_uuid = uuid.UUID(media_id)
        except ValueError:
            raise MediaNotFoundError("Invalid media ID format") from None

        session = self._get_session(self.session)
        statement = select(MomentMedia).where(
            MomentMedia.id == media_uuid,
            media_authored_by(uuid.UUID(user_id)),
        )

        media = session.exec(statement).first()
        if not media:
            log_warning(f"Media not found for user {user_id}: {media_id}")
            raise MediaNotFoundError("Media not found")
        return media


    def process_uploaded_file(self, media_id: str, file_path: str, user_id: str) -> None:
        """
        Process uploaded media file with metadata extraction and thumbnail generation.

        Args:
            media_id: UUID of the media record
            file_path: Absolute or relative path to the uploaded file
            user_id: ID of the user who uploaded the file
        """
        try:
            # Validate inputs
            if not media_id or not file_path or not user_id:
                raise ValueError("media_id, file_path, and user_id are required")

            session = self._get_session(self.session)

            # Get media record with ownership validation
            media = self._get_media_by_id(media_id, user_id)

            # If media is already completed, skip re-processing to avoid race conditions
            # in duplicate uploads and unnecessary work
            if media.upload_status == UploadStatus.COMPLETED:
                log_info("Media already completed, skipping re-processing", media_id=media_id, user_id=user_id)
                return

            # Update status to processing with transaction isolation
            try:
                media.processing_error = None
                media.upload_status = UploadStatus.PROCESSING
                media.updated_at = datetime.now(timezone.utc)
                session.add(media)
                session.flush()  # Ensure changes are visible immediately
                self._commit()
            except Exception:
                session.rollback()
                raise

            # Resolve file path with error handling
            try:
                actual_file_path = self._resolve_file_path(file_path, media.file_path)
            except Exception as e:
                error_message = f"Failed to resolve file path: {e}"
                log_error(error_message, media_id=media_id, user_id=user_id)
                self._mark_processing_failed(media_id, error_message)
                return

            if not actual_file_path.exists() and media.file_path:
                # A duplicate upload can be queued against a path the file has
                # since been moved away from (audio reclassification).
                recorded_path = self.media_root / media.file_path
                if recorded_path.exists():
                    actual_file_path = recorded_path

            if not actual_file_path.exists():
                error_message = f"Uploaded file not found at {actual_file_path}"
                log_error(error_message, media_id=media_id, user_id=user_id)
                self._mark_processing_failed(media_id, error_message)
                return

            # Extract metadata with error handling
            try:
                metadata = self._extract_metadata_sync(actual_file_path)
            except Exception as e:
                error_message = f"Failed to extract metadata: {e}"
                log_error(error_message, media_id=media_id, user_id=user_id)
                self._mark_processing_failed(media_id, error_message)
                return

            # libmagic cannot tell an audio-only WebM/MP4 from a video, so the
            # container's streams decide. This may reclassify the file as audio
            # and move it to the audio directory (see _relocate_to_audio_dir).
            stream_error = self._analyse_audio_video(actual_file_path, metadata)
            if stream_error:
                log_error(stream_error, media_id=media_id, user_id=user_id)
                self._mark_processing_failed(media_id, stream_error)
                return

            relocation: Optional[_AudioRelocation] = None
            if metadata.get('media_type') == MediaType.AUDIO.value:
                try:
                    relocation = self._relocate_to_audio_dir(media, actual_file_path)
                except OSError as e:
                    error_message = f"Failed to move audio file to its directory: {e}"
                    log_error(error_message, media_id=media_id, user_id=user_id)
                    self._mark_processing_failed(media_id, error_message)
                    return
                if relocation:
                    actual_file_path = relocation.new_path
                    metadata['relocation'] = relocation

            conversion: Optional[_AudioConversion] = None
            if (
                metadata.get('media_type') == MediaType.AUDIO.value
                and metadata.get('audio_codec') in self.CONVERT_TO_M4A_CODECS
            ):
                current_relative = relocation.new_relative if relocation else media.file_path
                conversion = self._convert_audio_to_m4a(
                    actual_file_path, current_relative, metadata, media_id=media_id
                )
                if conversion:
                    actual_file_path = conversion.new_path
                    metadata['conversion'] = conversion

            # Generate thumbnail with error handling
            thumbnail_path = None
            media_type_value = metadata.get('media_type')
            try:
                has_existing_thumbnail = False
                if media.thumbnail_path:
                    full_thumbnail_path = (self.media_root / media.thumbnail_path).resolve()
                    try:
                        full_thumbnail_path.relative_to(self.media_root.resolve())
                        if full_thumbnail_path.exists():
                            has_existing_thumbnail = True
                    except ValueError:
                        # Path is not within media_root
                        pass

                if not has_existing_thumbnail:
                    media_type_enum = MediaType(media_type_value)
                    if media_type_enum in {MediaType.IMAGE, MediaType.VIDEO}:
                        try:
                            thumbnail_path = self._generate_thumbnail(str(actual_file_path), media_type_enum)
                        except Exception as e:
                            log_warning(f"Thumbnail generation failed for {media_id}: {e}",
                                      media_id=media_id, user_id=user_id)
                            # Continue without thumbnail - not critical
            except Exception:
                # Invalid media type - skip thumbnail generation
                pass

            # Generate display version for HEIC/HEIF files (skip if already exists,
            # e.g. Immich import downloads the preview from the remote server)
            display_path = None
            try:
                has_existing_display = False
                if media.display_path:
                    full_display_path = (self.media_root / media.display_path).resolve()
                    try:
                        full_display_path.relative_to(self.media_root.resolve())
                        if full_display_path.exists():
                            has_existing_display = True
                    except ValueError:
                        pass

                if not has_existing_display:
                    mime_type = metadata.get('mime_type', '')
                    if self._needs_display_version(actual_file_path, mime_type):
                        display_path_obj = self._generate_heic_display_version(actual_file_path)
                        if display_path_obj:
                            display_path = str(display_path_obj.relative_to(self.media_root))
                            log_info(f"Generated display version for HEIC file: {display_path}",
                                    media_id=media_id, user_id=user_id)
            except Exception as e:
                log_warning(f"Display version generation failed for {media_id}: {e}",
                          media_id=media_id, user_id=user_id)
                # Continue without display version - not critical

            # Update database with processed data in a transaction
            committed = False
            try:
                session.begin_nested()  # Create savepoint for atomic update
                self._update_media_metadata(media_id, metadata, thumbnail_path, display_path)
                session.commit()  # Commit the nested transaction
                committed = True
                self._finish_audio_relocation(relocation, committed=True)
                self._finish_audio_conversion(conversion, committed=True)
                log_file_upload(
                    media.original_filename or media.file_path or "unknown",
                    media.file_size or 0,
                    True,
                    request_id="",
                    user_email=user_id,
                )
            except Exception as e:
                session.rollback()
                if not committed:
                    # The record still points at the old path: drop the M4A and
                    # put the file back.
                    self._finish_audio_conversion(conversion, committed=False)
                    self._finish_audio_relocation(relocation, committed=False)
                error_message = f"Failed to update media metadata: {e}"
                log_error(error_message, media_id=media_id, user_id=user_id)
                self._mark_processing_failed(media_id, error_message)

        except MediaNotFoundError:
            # The row was committed by the upload request but is not yet visible to
            # this worker's database connection (WAL / cross-process visibility lag,
            # common on SQLite over a shared volume). This is transient: propagate so
            # the Celery task retries instead of silently leaving the media PENDING.
            # We deliberately do NOT call _mark_processing_failed here — it needs the
            # same row and would be a no-op anyway.
            log_warning(
                f"Media {media_id} not visible to worker yet; signalling retry",
                media_id=media_id, user_id=user_id,
            )
            raise

        except Exception as e:
            log_error(f"File processing failed for {media_id}: {e}",
                     media_id=media_id, user_id=user_id, exc_info=True)
            try:
                self._mark_processing_failed(media_id, str(e))
            except Exception as mark_error:
                log_error(f"Failed to mark processing as failed for {media_id}: {mark_error}",
                         media_id=media_id, user_id=user_id)

    def _analyse_audio_video(self, path: Path, metadata: Dict[str, Any]) -> Optional[str]:
        """Settle audio-vs-video, duration and waveform for time-based media.

        Mutates `metadata` in place. Returns an error message when the file must
        not be completed, None otherwise.
        """
        if metadata.get("media_type") not in (MediaType.AUDIO.value, MediaType.VIDEO.value):
            return None

        sniffed_mime = (metadata.get("mime_type") or "").lower()
        if sniffed_mime in self.NORMALISED_AUDIO_MIME:
            sniffed_mime = metadata["mime_type"] = self.NORMALISED_AUDIO_MIME[sniffed_mime]
        ambiguous = sniffed_mime in self.AV_CONTAINER_AUDIO_MIME
        probe = self.probe_streams(path)

        if not probe["ok"]:
            if ambiguous:
                # Completing it with the sniffed "video" is the bug this guards
                # against, and a failed probe is when it is most likely.
                return (
                    "We couldn't tell whether this file is audio or video. "
                    "Try attaching it again."
                )
        else:
            if ambiguous:
                if not probe["has_audio"] and not probe["has_video"]:
                    return "This file has no playable audio or video stream. Try attaching it again."
                if probe["has_video"] and metadata["media_type"] == MediaType.AUDIO.value:
                    # The upload was stored in the audio directory. Completing it
                    # as audio would serve a video with the wrong type and player.
                    return "This file contains video. Attach it as a video instead."
                if probe["has_audio"] and not probe["has_video"]:
                    metadata["media_type"] = MediaType.AUDIO.value
                    metadata["mime_type"] = self.AV_CONTAINER_AUDIO_MIME[sniffed_mime]
                    metadata["dimensions"] = None
            if probe["duration"] is not None:
                metadata["duration"] = probe["duration"]
            metadata["audio_codec"] = probe.get("audio_codec")
            metadata["audio_channels"] = probe.get("audio_channels")

        if metadata["media_type"] == MediaType.AUDIO.value:
            waveform = extract_waveform(
                path, getattr(self.settings, "ffmpeg_timeout", self.FFMPEG_DEFAULT_TIMEOUT)
            )
            if waveform is not None:
                metadata["waveform_peaks"] = waveform.peaks
                # Browser recordings carry no container duration; the decoded
                # length is the fallback.
                if metadata.get("duration") is None:
                    metadata["duration"] = waveform.duration
        return None

    def _relocate_to_audio_dir(
        self, media: MomentMedia, current_path: Path
    ) -> Optional[_AudioRelocation]:
        """Move a reclassified file from the video directory to the audio one.

        The file was stored before it could be inspected, so an audio-only WebM
        lands under `videos/`. A record whose `file_path` disagrees with its type
        breaks signing, thumbnails and export, so the path must follow the type.

        The caller commits the record and then calls `_finish_audio_relocation`,
        which puts the file back if the commit failed. The move is not atomic
        with the database, which is why the compensation exists.
        """
        if not media.file_path:
            return None
        old_relative = PurePosixPath(media.file_path)
        if old_relative.parent.name == "audio":
            return None
        new_relative = old_relative.parent.parent / "audio" / old_relative.name
        old_path = current_path
        new_path = self.media_root / str(new_relative)

        if new_path.exists():
            # Identical bytes were already reclassified (storage is keyed by
            # checksum). Adopt that copy; the source goes after the commit.
            moved = False
        else:
            new_path.parent.mkdir(parents=True, exist_ok=True)
            os.replace(old_path, new_path)
            moved = True
        log_info(
            "Reclassified media as audio; "
            f"{'moved' if moved else 'adopted existing file for'} {old_relative} -> {new_relative}",
            media_id=str(media.id),
        )
        return _AudioRelocation(
            old_relative=str(old_relative),
            new_relative=str(new_relative),
            old_path=old_path,
            new_path=new_path,
            moved=moved,
        )

    def _finish_audio_relocation(
        self, relocation: Optional[_AudioRelocation], *, committed: bool
    ) -> None:
        """Settle a relocation once the database outcome is known."""
        if relocation is None:
            return
        try:
            if committed:
                if not relocation.moved:
                    relocation.old_path.unlink(missing_ok=True)
            elif relocation.moved:
                relocation.old_path.parent.mkdir(parents=True, exist_ok=True)
                os.replace(relocation.new_path, relocation.old_path)
                log_warning(
                    "Reclassification commit failed; moved file back "
                    f"{relocation.new_relative} -> {relocation.old_relative}"
                )
        except OSError as exc:
            log_error(
                f"Failed to settle audio relocation {relocation.old_relative} -> "
                f"{relocation.new_relative}: {exc}"
            )

    def _convert_audio_to_m4a(
        self,
        source: Path,
        source_relative: Optional[str],
        metadata: Dict[str, Any],
        *,
        media_id: str,
    ) -> Optional[_AudioConversion]:
        """Re-encode audio as AAC-LC in an M4A container beside the source.

        The M4A keeps the source's checksum-derived name with a new extension,
        and the record keeps the upload's checksum, so per-user deduplication
        and reference counting still key on the uploaded bytes. Updates
        `metadata` (MIME, duration) on success.

        Returns None when conversion fails: the recording is then kept in its
        original container rather than lost, which most browsers still play.
        """
        if not source_relative:
            return None
        new_relative = str(PurePosixPath(source_relative).with_suffix(".m4a"))
        new_path = self.media_root / new_relative
        # Opus in an `.m4a` is its own target (samefile also catches `.M4A` on a
        # case-insensitive disk). Adopting it would delete the recording.
        if new_path.exists() and new_path.samefile(source):
            log_warning(
                f"Not converting {source_relative}: it is already named .m4a",
                media_id=media_id,
            )
            return None

        def is_aac(probe: Dict[str, Any]) -> bool:
            return probe["ok"] and probe["has_audio"] and probe["audio_codec"] == "aac"

        created = False
        if new_path.exists():
            # Normally an earlier run's output, but adopting it deletes the
            # original on commit, so it must be what this would have written.
            probe = self.probe_streams(new_path)
            if not is_aac(probe):
                log_warning(
                    f"Not adopting {new_relative}: it is not readable AAC; keeping {source_relative}",
                    media_id=media_id,
                )
                return None
        else:
            channels = min(int(metadata.get("audio_channels") or 1), 2)
            # Unique, so a concurrent conversion of the same bytes cannot write
            # into this one's output between its probe and its rename.
            tmp_path = new_path.with_name(f"{new_path.name}.{uuid.uuid4().hex}.tmp")
            cmd = [
                "ffmpeg", "-v", "error", "-nostdin", "-y",
                "-i", str(source),
                "-map", "0:a:0",
                "-c:a", "aac",
                "-ac", str(channels),
                "-b:a", str(self.M4A_BITRATE_PER_CHANNEL * channels),
                # moov first: players can start before the whole file arrives.
                "-movflags", "+faststart",
                "-f", "ipod",
                str(tmp_path),
            ]
            timeout = getattr(self.settings, "ffmpeg_timeout", self.FFMPEG_DEFAULT_TIMEOUT)
            try:
                result = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
                if result.returncode != 0:
                    raise RuntimeError(result.stderr.strip() or f"ffmpeg exited {result.returncode}")
                probe = self.probe_streams(tmp_path)
                if not is_aac(probe):
                    raise RuntimeError("converted file has no readable AAC stream")
                os.replace(tmp_path, new_path)
            except Exception as exc:
                tmp_path.unlink(missing_ok=True)
                log_warning(
                    f"Audio conversion to M4A failed; keeping {source_relative}: {exc}",
                    media_id=media_id,
                )
                return None
            created = True
        if probe["duration"] is not None:
            metadata["duration"] = probe["duration"]

        metadata["mime_type"] = "audio/mp4"
        log_info(
            f"{'Converted' if created else 'Adopted existing conversion of'} "
            f"{source_relative} -> {new_relative}",
            media_id=media_id,
        )
        return _AudioConversion(
            old_relative=source_relative,
            new_relative=new_relative,
            old_path=source,
            new_path=new_path,
            file_size=new_path.stat().st_size,
            created=created,
        )

    def _finish_audio_conversion(
        self, conversion: Optional[_AudioConversion], *, committed: bool
    ) -> None:
        """Settle a conversion once the database outcome is known."""
        if conversion is None:
            return
        try:
            if committed:
                conversion.old_path.unlink(missing_ok=True)
            elif conversion.created:
                conversion.new_path.unlink(missing_ok=True)
        except OSError as exc:
            log_error(
                f"Failed to settle audio conversion {conversion.old_relative} -> "
                f"{conversion.new_relative}: {exc}"
            )

    def _resolve_file_path(self, passed_path: Optional[str], db_relative_path: Optional[str]) -> Path:
        """
        Resolve the on-disk location of the uploaded file.

        Args:
            passed_path: Path provided by the caller (absolute or relative)
            db_relative_path: Relative path stored in the database

        Returns:
            pathlib.Path to the file location.
        """
        if passed_path:
            candidate = Path(passed_path)
            if not candidate.is_absolute():
                candidate = self.media_root / candidate
            return candidate

        if not db_relative_path:
            raise ValueError("Missing media file path in database")

        return self.media_root / db_relative_path

    def _extract_metadata_sync(self, file_path: Path) -> Dict[str, Any]:
        """Synchronous metadata extraction."""
        try:
            # Get MIME type
            if self._magic:
                mime_type = self._magic.from_file(str(file_path))
            else:
                # Fallback to file extension detection
                mime_type = self._get_mime_type_from_extension(file_path)

            # Determine media type
            if mime_type.startswith('image/'):
                media_type = "image"
                dimensions = self._get_image_dimensions(file_path)
            elif mime_type.startswith('video/'):
                media_type = "video"
                dimensions = self._get_video_dimensions(file_path)
            elif mime_type.startswith('audio/'):
                media_type = "audio"
                dimensions = None
            else:
                media_type = MediaType.UNKNOWN.value  # Default to unknown for unrecognized types
                dimensions = None

            return {
                "media_type": media_type,
                "mime_type": mime_type,
                "dimensions": dimensions
            }

        except Exception as e:
            log_error(f"Failed to extract metadata from {file_path}: {e}")
            return {
                "media_type": MediaType.UNKNOWN.value,  # Default to unknown for unrecognized types
                "mime_type": "application/octet-stream",
                "dimensions": None
            }

    def _get_mime_type_from_extension(self, file_path: Path) -> str:
        """Fallback MIME type detection from file extension using class constants."""
        extension = file_path.suffix.lower()
        return self.MIME_TYPE_MAP.get(extension, 'application/octet-stream')

    @staticmethod
    def _oriented_size(img) -> Tuple[int, int]:
        """Return (width, height) as displayed, honouring the EXIF orientation tag.

        Orientations 5-8 rotate the image by 90/270 degrees, so the stored
        pixel dimensions are swapped relative to what browsers render.
        """
        width, height = img.size
        try:
            orientation = img.getexif().get(0x0112, 1)
        except Exception:
            orientation = 1
        if orientation in (5, 6, 7, 8):
            return height, width
        return width, height

    def _get_image_dimensions(self, file_path: Path) -> Optional[Dict[str, int]]:
        """Get image dimensions."""
        if not Image:
            return None

        try:
            with Image.open(file_path) as img:
                width, height = self._oriented_size(img)
                return {"width": width, "height": height}
        except Exception as e:
            log_error(f"Failed to get image dimensions: {e}")
            return None

    def _run_ffprobe_json(self, file_path: Path, args: list[str]) -> Optional[Dict[str, Any]]:
        """Run ffprobe with JSON output; None on timeout, failure or bad output."""
        cmd = ["ffprobe", "-v", "error", "-print_format", "json", *args, str(file_path)]
        # Use configurable timeout from settings or class constant
        timeout = getattr(self.settings, 'ffprobe_timeout', self.FFPROBE_DEFAULT_TIMEOUT)
        try:
            result = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
            if result.returncode == 0:
                return json.loads(result.stdout)
            log_warning(f"FFprobe exited {result.returncode} for {file_path}")
        except subprocess.TimeoutExpired:
            log_error(f"FFprobe timeout for {file_path}")
        except Exception as e:
            log_error(f"FFprobe failed for {file_path}: {e}")
        return None

    def _get_video_dimensions(self, file_path: Path) -> Optional[Dict[str, int]]:
        """Get video dimensions using FFprobe."""
        data = self._run_ffprobe_json(
            file_path, ["-show_streams", "-select_streams", "v:0"]
        )
        if data and data.get('streams'):
            stream = data['streams'][0]
            return {
                "width": stream.get('width', 0),
                "height": stream.get('height', 0)
            }
        return None

    def probe_streams(self, file_path: Path) -> Dict[str, Any]:
        """Inspect a container's streams with ffprobe.

        WebM and MP4 are containers: libmagic reports `video/*` for an
        audio-only file, so the streams are the authority on audio vs video.
        The result is three-state on purpose — `ok=False` means the probe itself
        failed and says nothing about what the file contains, which is not the
        same as "probed, no video stream". Never raises.

        `duration` is None when the container carries none, which is normal for
        browser (`MediaRecorder`) recordings. `audio_codec` and `audio_channels`
        describe the first audio stream (None without one).
        """
        result: Dict[str, Any] = {
            "ok": False, "has_video": False, "has_audio": False, "duration": None,
            "audio_codec": None, "audio_channels": None,
        }
        data = self._run_ffprobe_json(
            file_path,
            ["-show_entries",
             "stream=codec_type,codec_name,channels"
             ":stream_disposition=attached_pic:format=duration"],
        )
        if data is None:
            return result

        has_video = has_audio = False
        for stream in data.get("streams") or []:
            codec_type = stream.get("codec_type")
            if codec_type == "audio":
                if not has_audio:
                    result["audio_codec"] = stream.get("codec_name")
                    result["audio_channels"] = stream.get("channels")
                has_audio = True
            elif codec_type == "video":
                # Cover art embedded in an audio file is not a video stream.
                if not (stream.get("disposition") or {}).get("attached_pic"):
                    has_video = True

        duration = None
        raw_duration = (data.get("format") or {}).get("duration")
        try:
            if raw_duration is not None:
                parsed = float(raw_duration)
                if parsed >= 0:
                    duration = parsed
        except (TypeError, ValueError):
            pass  # "N/A" or absent

        result.update(ok=True, has_video=has_video, has_audio=has_audio, duration=duration)
        return result

    def _generate_thumbnail(self, file_path: str, media_type: MediaType | str) -> Optional[str]:
        """Generate thumbnail synchronously."""
        file_path_obj = Path(file_path)

        # Determine thumbnail directory based on media type
        media_type_value = media_type.value if isinstance(media_type, MediaType) else media_type

        if media_type_value == "image":
            thumbnail_dir = file_path_obj.parent / "thumbnails"
            thumbnail_path = thumbnail_dir / f"thumb_{file_path_obj.name}"
            self._generate_image_thumbnail(file_path_obj, thumbnail_path)
        elif media_type_value == "video":
            thumbnail_dir = file_path_obj.parent / "thumbnails"
            thumbnail_name = file_path_obj.stem
            thumbnail_path = thumbnail_dir / f"thumb_{thumbnail_name}.jpg"
            self._generate_video_thumbnail(file_path_obj, thumbnail_path)
        else:
            return None

        return str(thumbnail_path)

    def _generate_image_thumbnail(self, image_path: Path, thumbnail_path: Path):
        """Generate image thumbnail using PIL."""
        if not Image:
            raise Exception("PIL not available for image thumbnail generation")

        try:
            thumbnail_path.parent.mkdir(parents=True, exist_ok=True)

            with Image.open(image_path) as img:
                # Bake in EXIF orientation; thumbnails are re-encoded without EXIF
                # so the rotation would otherwise be lost. Skip when unrotated so
                # JPEG decoding stays deferred (thumbnail() drafts it).
                try:
                    orientation = img.getexif().get(0x0112, 1)
                except Exception:
                    orientation = 1
                if orientation not in (None, 0, 1):
                    if img.format == "JPEG":
                        # Cheap downscaled decode before exif_transpose loads pixels;
                        # swap the requested box for 90/270 degree orientations.
                        size = self.THUMBNAIL_SIZE
                        if orientation in (5, 6, 7, 8):
                            size = (size[1], size[0])
                        img.draft("RGB", size)
                    img = PILImageOps.exif_transpose(img)

                # Convert to RGB if necessary
                if img.mode in ('RGBA', 'LA', 'P'):
                    img = img.convert('RGB')

                # Create thumbnail using class constants
                img.thumbnail(self.THUMBNAIL_SIZE, Image.Resampling.LANCZOS)
                img.save(thumbnail_path, "JPEG", quality=self.THUMBNAIL_QUALITY, optimize=True)
        except Exception as e:
            log_error(f"Failed to generate image thumbnail: {e}")
            raise

    def _generate_video_thumbnail(self, video_path: Path, thumbnail_path: Path):
        """Generate video thumbnail using FFmpeg."""
        try:
            thumbnail_path.parent.mkdir(parents=True, exist_ok=True)

            cmd = [
                "ffmpeg",
                "-threads", "1",           # Use single thread to minimize memory usage
                "-hide_banner",            # Suppress banner
                "-loglevel", "error",      # Suppress warnings
                "-nostats",                # Suppress stats
                "-ss", self.VIDEO_THUMBNAIL_SEEK_TIME, # Seek BEFORE input (fast seek / input seeking)
                "-i", str(video_path),
                "-vframes", "1",
                "-vf", f"scale={self.THUMBNAIL_SIZE[0]}:{self.THUMBNAIL_SIZE[1]}",
                "-f", "image2",
                "-y",
                str(thumbnail_path)
            ]

            # Use configurable timeout from settings or class constant
            timeout = getattr(self.settings, 'ffmpeg_timeout', self.FFMPEG_DEFAULT_TIMEOUT)
            result = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)

            if result.returncode != 0:
                # If we still fail, log the stderr but truncate if too long
                err_msg = result.stderr[:1000] + "..." if len(result.stderr) > 1000 else result.stderr
                log_error(f"FFmpeg failed: {err_msg}")
                raise Exception(f"FFmpeg failed with return code {result.returncode}")

        except subprocess.TimeoutExpired:
            log_error(f"FFmpeg timeout for {video_path}")
            raise Exception("FFmpeg timeout") from None
        except Exception as e:
            log_error(f"Failed to generate video thumbnail: {e}")
            raise

    def _update_media_metadata(
        self,
        media_id: str,
        metadata: Dict[str, Any],
        thumbnail_path: Optional[str],
        display_path: Optional[str] = None
    ):
        """Update media record with processed metadata."""
        try:
            media_uuid = uuid.UUID(media_id)
            session = self._get_session(self.session)
            media = session.get(MomentMedia, media_uuid)
            if not media:
                log_error(f"Media record not found: {media_id}")
                return

            # Update metadata
            media_type_value = metadata["media_type"]
            try:
                media.media_type = MediaType(media_type_value)
            except Exception:
                media.media_type = media_type_value
            media.mime_type = metadata["mime_type"]
            media.upload_status = UploadStatus.COMPLETED
            media.processing_error = None
            media.updated_at = datetime.now(timezone.utc)

            # Update dimensions if available
            if metadata.get("dimensions"):
                media.width = metadata["dimensions"].get("width")
                media.height = metadata["dimensions"].get("height")

            if metadata.get("duration") is not None:
                media.duration = metadata["duration"]
            if "waveform_peaks" in metadata:
                media.waveform_peaks = metadata["waveform_peaks"]

            relocation: Optional[_AudioRelocation] = metadata.get("relocation")
            conversion: Optional[_AudioConversion] = metadata.get("conversion")
            latest = conversion or relocation
            if latest is not None:
                old_relatives = [
                    change.old_relative for change in (relocation, conversion) if change is not None
                ]
                final_relative = latest.new_relative
                media.file_path = final_relative
                if conversion is not None:
                    media.file_size = conversion.file_size
                    media.original_filename = self._name_for_stored_file(
                        media.original_filename, final_relative
                    )
                # Duplicate uploads of the same bytes share one stored file.
                siblings = session.exec(
                    select(MomentMedia).where(
                        col(MomentMedia.file_path).in_(old_relatives),
                        MomentMedia.id != media.id,
                    )
                ).all()
                for sibling in siblings:
                    sibling.file_path = final_relative
                    if conversion is not None:
                        # A completed sibling is never reprocessed, so it must
                        # describe the new file here.
                        sibling.file_size = conversion.file_size
                        sibling.mime_type = metadata["mime_type"]
                        sibling.original_filename = self._name_for_stored_file(
                            sibling.original_filename, final_relative
                        )
                    session.add(sibling)

            # Update thumbnail path if generated
            if thumbnail_path:
                media.thumbnail_path = self._relative_thumbnail_path(Path(thumbnail_path))

            # Update display path if generated (HEIC/HEIF files)
            if display_path:
                media.display_path = display_path

            session.add(media)
            self._commit()

        except Exception as e:
            log_error(f"Failed to update media metadata for {media_id}: {e}")
            raise

    def _mark_processing_failed(self, media_id: str, error_message: str):
        """Mark media processing as failed."""
        try:
            media_uuid = uuid.UUID(media_id)
            session = self._get_session(self.session)
            media = session.get(MomentMedia, media_uuid)
            if media:
                media.upload_status = UploadStatus.FAILED
                media.processing_error = error_message
                media.updated_at = datetime.now(timezone.utc)
                session.add(media)
                self._commit()
        except Exception as e:
            log_error(f"Failed to mark processing as failed for {media_id}: {e}")

    def _relative_thumbnail_path(self, path: Path) -> str:
        """Convert absolute thumbnail path to a path relative to the media root."""
        try:
            resolved_path = path.resolve()
            resolved_root = self.media_root.resolve()
            return str(resolved_path.relative_to(resolved_root))
        except ValueError as e:
            # Path is not relative to media_root - log warning and return absolute path
            log_warning(f"Thumbnail path {path} is not within media_root {self.media_root}: {e}")
            return str(path)
        except Exception as e:
            # Unexpected error - log and return original path
            log_error(f"Failed to resolve thumbnail path {path}: {e}")
            return str(path)

    def get_media_by_id(self, media_id: uuid.UUID, user_id: uuid.UUID, session: Session) -> MomentMedia:
        """Get media record by ID with ownership validation.

        Args:
            media_id: UUID of the media record
            user_id: UUID of the user requesting the media
            session: Database session

        Returns:
            MomentMedia record

        Raises:
            MediaNotFoundError: If media not found or user doesn't have access
        """
        statement = select(MomentMedia).where(
            col(MomentMedia.id) == media_id, media_visible_to(user_id)
        )
        media = session.exec(statement).first()
        if not media:
            raise MediaNotFoundError("Media not found")
        return media

    def get_owned_media_by_id(
        self, media_id: uuid.UUID, user_id: uuid.UUID, session: Session
    ) -> MomentMedia:
        """Media on the user's own moment, for changes (author only). Media
        the user can see but didn't add is a 403."""
        media = session.exec(
            select(MomentMedia).where(
                col(MomentMedia.id) == media_id, media_authored_by(user_id)
            )
        ).first()
        if media:
            get_editable_moment(session, user_id, media.moment_id)
            return media
        self.get_media_by_id(media_id, user_id, session)  # 404 if not visible
        raise AccessDenied("Only the person who added it can change it", "not_author")

    @staticmethod
    def media_author_id(session: Session, media: MomentMedia) -> uuid.UUID:
        """Who added the media: its moment's author."""
        author_id = session.exec(
            select(col(Moment.user_id)).where(col(Moment.id) == media.moment_id)
        ).one()
        return author_id

    def get_media_file_path(self, media: MomentMedia) -> Path:
        """Get the full file path for a media record with validation.

        Args:
            media: MomentMedia record

        Returns:
            Path object to the media file

        Raises:
            MediaNotFoundError: If file doesn't exist
        """
        if not media.file_path:
            raise MediaNotFoundError("Media file not available")

        root = self.media_root.resolve()
        full_path = (root / media.file_path).resolve()

        # Validate path to prevent directory traversal
        try:
            full_path.relative_to(root)
        except ValueError:
            raise MediaNotFoundError("Invalid file path") from None

        if not full_path.exists():
            raise MediaNotFoundError("Media file not found")

        return full_path

    def get_media_thumbnail_path(self, media: MomentMedia) -> Path:
        """Get the full thumbnail path for a media record with validation.

        Args:
            media: MomentMedia record

        Returns:
            Path object to the thumbnail file

        Raises:
            MediaNotFoundError: If thumbnail doesn't exist
        """
        if not media.thumbnail_path:
            raise MediaNotFoundError("Thumbnail not found")

        root = self.media_root.resolve()
        full_path = (root / media.thumbnail_path).resolve()

        # Validate path to prevent directory traversal
        try:
            full_path.relative_to(root)
        except ValueError:
            raise MediaNotFoundError("Invalid thumbnail path") from None

        if not full_path.exists():
            raise MediaNotFoundError("Thumbnail not found")

        return full_path

    def _safe_delete_auxiliary_file(self, rel_path: str, label: str) -> None:
        """Delete an auxiliary file (thumbnail, display version) with path-traversal protection."""
        try:
            root = self.media_root.resolve()
            full_path = (root / rel_path).resolve()
            try:
                full_path.relative_to(root)
            except ValueError:
                log_warning(f"Path traversal blocked for {label} file: {rel_path}")
                return
            if full_path.exists():
                full_path.unlink(missing_ok=True)
                log_info(f"Deleted {label} file: {rel_path}")
        except Exception as e:
            log_error(f"Failed to delete {label} file: {e}")

    def _get_immich_asset_usage_count(
        self,
        session: Session,
        asset_id: str,
        user_id: uuid.UUID,
        *,
        exclude_media_id: Optional[uuid.UUID] = None,
    ) -> int:
        statement = (
            select(func.count(MomentMedia.id))
            .join(Moment, MomentMedia.moment_id == Moment.id)
            .where(
                MomentMedia.external_asset_id == asset_id,
                MomentMedia.external_provider == "immich",
                moment_record_owned_by(user_id),
            )
        )
        if exclude_media_id is not None:
            statement = statement.where(MomentMedia.id != exclude_media_id)
        return session.exec(statement).one()

    def _should_remove_immich_asset(
        self,
        session: Session,
        media: MomentMedia,
        user_id: uuid.UUID,
    ) -> bool:
        if not (
            media.external_provider == "immich"
            and not media.file_path
            and media.external_asset_id
        ):
            return False
        usage_count = self._get_immich_asset_usage_count(
            session,
            media.external_asset_id,
            user_id,
            exclude_media_id=media.id,
        )
        return usage_count == 0

    def _build_file_deletion_info(self, media: MomentMedia, *, force: bool = False) -> Optional[dict]:
        if not (media.file_path and (media.checksum or force)):
            return None
        return {
            "file_path": media.file_path,
            "checksum": media.checksum,
            "thumbnail_path": media.thumbnail_path,
            "display_path": media.display_path,
            "force": force,
        }

    def _trigger_immich_album_removal(self, user_id: uuid.UUID, asset_ids: list[str]) -> None:
        if not asset_ids:
            return
        try:
            from app.core.celery_app import celery_app

            celery_app.send_task(
                "app.integrations.tasks.remove_assets_from_album_task",
                args=[str(user_id), "immich", asset_ids],
            )
        except Exception as exc:
            log_warning(f"Failed to trigger asset removal task: {exc}")

    @staticmethod
    def _file_path_in_use(session: Session, file_path: str) -> bool:
        """True when a remaining MomentMedia row still points at this primary file.

        Fails safe: if the check errors, the file is kept.
        """
        try:
            count = session.exec(
                select(func.count(MomentMedia.id)).where(
                    col(MomentMedia.file_path) == file_path
                )
            ).one()
        except SQLAlchemyError as exc:
            log_warning(f"Could not check references for {file_path}; keeping file: {exc}")
            return True
        return bool(count)

    @staticmethod
    def _auxiliary_file_in_use(session: Session, rel_path: str) -> bool:
        """True when a remaining MomentMedia row still points at this thumbnail/display file.

        Fails safe: if the check itself errors, the file is treated as in use
        (a leaked file is recoverable, a deleted shared one is not).
        """
        try:
            count = session.exec(
                select(func.count(MomentMedia.id)).where(
                    or_(
                        col(MomentMedia.thumbnail_path) == rel_path,
                        col(MomentMedia.display_path) == rel_path,
                    )
                )
            ).one()
        except SQLAlchemyError as exc:
            log_warning(f"Could not check references for {rel_path}; keeping file: {exc}")
            return True
        return bool(count)

    def _delete_media_file_with_reference_count(self, user_id: uuid.UUID, file_info: dict, session: Session) -> None:
        from app.services.media_storage_service import (
            MediaStorageService as RuntimeMediaStorageService,
        )

        # Runs only after the deleting transaction has committed (see
        # delete_media_files_post_commit), so the removed row no longer counts.
        # Deduplicated uploads copy thumbnail_path/display_path onto their own
        # row, so an auxiliary file goes only when nothing else references it.
        for key, label in (("thumbnail_path", "thumbnail"), ("display_path", "display version")):
            aux_path = file_info.get(key)
            if aux_path and not self._auxiliary_file_in_use(session, aux_path):
                self._safe_delete_auxiliary_file(aux_path, label)

        # Only the last row to point at a file_path may take the file with it.
        # Checked for every delete, not just forced ones: storage reference-counts
        # by checksum, so a remaining row without a checksum (legacy, imports)
        # that shares this file_path would be invisible to it.
        if self._file_path_in_use(session, file_info["file_path"]):
            log_info(
                "Keeping media file still referenced by another record",
                relative_path=file_info["file_path"],
            )
            return

        try:
            storage_service = RuntimeMediaStorageService(self.media_root, session)
            storage_service.delete_media(
                relative_path=file_info["file_path"],
                checksum=file_info["checksum"],
                user_id=str(user_id),
                force=bool(file_info.get("force")),
            )
        except Exception as exc:
            log_warning(f"Failed to delete media file {file_info['file_path']}: {exc}")

    def delete_media_files_post_commit(
        self, user_id: uuid.UUID, media_files: list[dict], immich_assets: list[str]
    ) -> None:
        if not media_files and not immich_assets:
            return
        try:
            with get_session_context() as fresh_session:
                for file_info in media_files:
                    self._delete_media_file_with_reference_count(user_id, file_info, fresh_session)
                self._trigger_immich_album_removal(user_id, immich_assets)
        except Exception as exc:
            log_warning(f"Error during post-commit media cleanup: {exc}")

    def delete_orphaned_media_for_delta(
        self,
        moment_id: uuid.UUID,
        user_id: uuid.UUID,
        old_delta: Optional[dict],
        new_delta: dict,
        *,
        session: Optional[Session] = None,
    ) -> tuple[list[dict], list[str]]:
        effective_session = self._get_session(session)
        if old_delta is None or new_delta is None:
            return [], []

        media_items = effective_session.exec(
            select(MomentMedia).where(MomentMedia.moment_id == moment_id)
        ).all()
        source_to_media: dict[str, MomentMedia] = {}
        for media in media_items:
            if media.file_path:
                source_to_media[media.file_path] = media
            source_to_media[str(media.id)] = media

        # Compare media identities, not raw strings. The new delta is normalized
        # to bare media ids, but a stored delta can still hold the hydrated
        # signed URL (entries saved before create-time normalization, imports).
        # Diffing raw strings would then never match the removed embed to its
        # MomentMedia row, and the removed image would survive the save.
        media_by_id = {str(media.id): media for media in media_items}
        immich_by_asset_id = {
            str(media.external_asset_id): str(media.id)
            for media in media_items
            if media.external_provider == IntegrationProvider.IMMICH.value
            and media.external_asset_id
        }

        def identity(source: str) -> str:
            if source in source_to_media:
                return str(source_to_media[source].id)
            return _extract_media_id_from_source(
                source, media_by_id, immich_by_asset_id
            ) or source

        old_ids = {identity(s) for s in extract_media_sources(old_delta)}
        new_ids = {identity(s) for s in extract_media_sources(new_delta)}
        orphaned_sources = old_ids - new_ids
        if not orphaned_sources:
            return [], []

        media_files_to_delete: list[dict] = []
        immich_assets_to_remove: list[str] = []
        removed_count = 0

        for source in orphaned_sources:
            media = source_to_media.get(source)
            if not media:
                continue

            force_delete = media.checksum is None
            file_info = self._build_file_deletion_info(media, force=force_delete)
            if file_info:
                media_files_to_delete.append(file_info)
            if self._should_remove_immich_asset(effective_session, media, user_id):
                if media.external_asset_id:
                    immich_assets_to_remove.append(media.external_asset_id)

            effective_session.delete(media)
            removed_count += 1
            log_info("Orphaned media deleted", media_id=str(media.id), user_id=str(user_id))

        if removed_count > 0:
            # Recount from the (flushed) MomentMedia rows rather than decrementing
            # by hand: production databases also have a DB trigger on
            # moment_media DELETE that decrements media_count, so a manual
            # decrement here double-counts (see alembic aa9a7125186b).
            self._refresh_moment_media_count(effective_session, moment_id)

        return media_files_to_delete, immich_assets_to_remove

    def delete_media_by_id_sync(
        self,
        media_id: uuid.UUID,
        user_id: uuid.UUID,
        session: Optional[Session] = None,
    ) -> bool:
        effective_session = self._get_session(session)
        media = self.get_owned_media_by_id(media_id, user_id, effective_session)
        file_info = self._build_file_deletion_info(media, force=media.checksum is None)
        asset_to_remove = (
            media.external_asset_id
            if self._should_remove_immich_asset(effective_session, media, user_id)
            else None
        )
        moment_id = media.moment_id

        try:
            effective_session.delete(media)
            effective_session.flush()
            # Recount from the (flushed) MomentMedia rows rather than decrementing
            # by hand: production databases also have a DB trigger on
            # moment_media DELETE that decrements media_count, so a manual
            # decrement here double-counts (see alembic aa9a7125186b).
            self._refresh_moment_media_count(effective_session, moment_id)
            effective_session.commit()
        except SQLAlchemyError as exc:
            effective_session.rollback()
            log_error(exc)
            raise

        files = [file_info] if file_info else []
        immich_assets = [asset_to_remove] if asset_to_remove else []
        self.delete_media_files_post_commit(user_id, files, immich_assets)
        return True

    async def delete_media_by_id(self, media_id: uuid.UUID, user_id: uuid.UUID, session: Session) -> None:
        """Delete media by ID including database record and filesystem file.

        Args:
            media_id: UUID of the media to delete
            user_id: UUID of the user requesting deletion
            session: Database session

        Raises:
            MediaNotFoundError: If media not found or user doesn't have access
        """
        self.delete_media_by_id_sync(media_id, user_id, session)

    @staticmethod
    def _parse_range_header(
        range_header: Optional[str],
        *,
        file_size: int,
    ) -> Optional[Dict[str, int]]:
        """Parse HTTP Range header and return normalized byte range metadata."""
        if not range_header:
            return None

        try:
            if not range_header.strip().startswith("bytes="):
                raise ValueError("Invalid range unit")

            range_val = range_header.strip().split("=")[1]
            start_str, end_str = range_val.split("-")

            if not start_str:
                suffix_len = int(end_str)
                if suffix_len <= 0:
                    raise ValueError("Invalid Range header")
                start = max(file_size - suffix_len, 0)
                end = file_size - 1
            elif not end_str:
                start = int(start_str)
                end = file_size - 1
            else:
                start = int(start_str)
                end = int(end_str)

            if end >= file_size:
                end = file_size - 1

            if start >= file_size or start > end:
                raise ValueError("Range not satisfiable")

            return {
                "start": start,
                "end": end,
                "length": end - start + 1,
            }
        except Exception:
            raise ValueError("Invalid Range header") from None

    def _resolve_servable_path_and_content_type(
        self,
        media: MomentMedia,
        *,
        allow_display_version: bool,
    ) -> tuple[Path, str]:
        """Resolve the file path and content type for serving media."""
        full_path = self.get_media_file_path(media)
        content_type: Optional[str] = None

        if allow_display_version and media.display_path:
            root = self.media_root.resolve()
            display_full_path = (root / media.display_path).resolve()
            try:
                display_full_path.relative_to(root)
            except ValueError:
                raise MediaNotFoundError("Invalid display file path") from None
            if display_full_path.exists():
                full_path = display_full_path
                content_type = "image/webp"

        if not content_type:
            content_type, _ = mimetypes.guess_type(str(full_path))
            content_type = content_type or media.mime_type or "application/octet-stream"

        return full_path, content_type

    async def _build_media_file_info(
        self,
        media: MomentMedia,
        *,
        range_header: Optional[str],
        allow_display_version: bool,
    ) -> Dict[str, Any]:
        full_path, content_type = self._resolve_servable_path_and_content_type(
            media,
            allow_display_version=allow_display_version,
        )

        try:
            stat_result = await asyncio.to_thread(os.stat, full_path)
            file_size = stat_result.st_size
        except FileNotFoundError:
            raise MediaNotFoundError("Media file not found on disk") from None

        return {
            "file_path": full_path,
            "file_size": file_size,
            "content_type": content_type,
            "filename": media.original_filename or full_path.name,
            "range_info": self._parse_range_header(range_header, file_size=file_size),
        }

    async def get_media_file_for_serving(
        self,
        media_id: uuid.UUID,
        user_id: uuid.UUID,
        session: Session,
        range_header: Optional[str] = None,
        *,
        allow_display_version: bool = False,
    ) -> Dict[str, Any]:
        """Get media file information for serving with optional range support.

        Args:
            media_id: UUID of the media record
            user_id: UUID of the user requesting the media
            session: Database session
            range_header: Optional Range header value
            allow_display_version: Serve a browser-compatible display copy when available.

        Returns:
            Dict with file_path, file_size, content_type, and optional range info

        Raises:
            MediaNotFoundError: If media not found or user doesn't have access
        """
        media = self.get_media_by_id(media_id, user_id, session)
        return await self._build_media_file_info(
            media,
            range_header=range_header,
            allow_display_version=allow_display_version,
        )

    async def process_moment_media(self, moment_id: uuid.UUID, user_id: uuid.UUID, session: Session) -> int:
        """Process all media files for a moment, generating thumbnails."""
        self._get_moment_for_user(session, moment_id, user_id)

        media_list = session.exec(
            select(MomentMedia).where(col(MomentMedia.moment_id) == moment_id)
        ).all()

        processed_count = 0

        # Process media files concurrently
        async def process_single_media(media: MomentMedia) -> bool:
            """Process a single media file and return True if successful."""
            if not media.thumbnail_path:
                try:
                    full_path = self.get_media_file_path(media)

                    # Run thumbnail generation in thread pool since it involves file I/O and subprocess calls
                    loop = asyncio.get_event_loop()
                    thumbnail_path = None
                    if media.media_type == MediaType.IMAGE:
                        thumbnail_path = await loop.run_in_executor(
                            None, self._generate_thumbnail, str(full_path), MediaType.IMAGE
                        )
                    elif media.media_type == MediaType.VIDEO:
                        thumbnail_path = await loop.run_in_executor(
                            None, self._generate_thumbnail, str(full_path), MediaType.VIDEO
                        )

                    if thumbnail_path:
                        media.thumbnail_path = self._relative_thumbnail_path(Path(thumbnail_path))
                        session.add(media)
                        return True
                except Exception as e:
                    log_error(f"Error processing media {media.id}: {e}",
                             media_id=str(media.id), user_id=str(user_id))
            return False

        # Process all media concurrently
        results = await asyncio.gather(
            *[process_single_media(media) for media in media_list],
            return_exceptions=True
        )

        # Count successful processing
        for result in results:
            if result is True:
                processed_count += 1

        # Commit all changes
        session.commit()
        return processed_count


    async def batch_sign_media(
        self,
        request: MediaBatchSignRequest,
        current_user_id: uuid.UUID,
        session: Session
    ) -> MediaBatchSignResponse:
        """
        Batch sign media URLs for Journiv and Immich assets.

        Optimized to fetch all necessary data in bulk and generate signatures.
        """
        if len(request.items) > 200:
            raise ValueError("Too many items to sign in one request (limit 200)")

        results: list[MediaBatchSignResult] = []
        errors: dict[tuple[str, str], str] = {}

        item_ids_to_query: list[uuid.UUID] = []

        # 1. Validate basic format and gather IDs
        for item in request.items:
            item_key = (item.id, item.variant)

            if item.variant not in ("original", "thumbnail"):
                errors[item_key] = "Unsupported variant"
                continue

            try:
                uid_obj = uuid.UUID(item.id)
            except ValueError:
                errors[item_key] = "Invalid media id format"
                continue

            item_ids_to_query.append(uid_obj)

        # 2. Fetch minimal data for validation: the caller's own media first,
        # then, only for IDs not found, other members' media they can see
        valid_media_map: dict[str, dict[str, object]] = {}
        columns = (
            MomentMedia.id,
            MomentMedia.upload_status,
            MomentMedia.external_provider,
            MomentMedia.external_asset_id,
            MomentMedia.file_path,
            MomentMedia.thumbnail_path,
            MomentMedia.media_type,
        )

        def _index(rows, author_of) -> None:
            for row in rows:
                media_id, upload_status, external_provider, external_asset_id, file_path, thumbnail_path, media_type = row[:7]
                media_data = {
                    "author_id": author_of(row),
                    "id": str(media_id),
                    "upload_status": upload_status,
                    "external_provider": external_provider,
                    "external_asset_id": external_asset_id,
                    "file_path": file_path,
                    "thumbnail_path": thumbnail_path,
                    "media_type": media_type,
                }
                # Index by internal ID, and by external ID if present; the
                # caller's own media wins
                valid_media_map.setdefault(str(media_id), media_data)
                if external_asset_id:
                    valid_media_map.setdefault(external_asset_id, media_data)

        if item_ids_to_query:

            def _matching(ids: list[uuid.UUID]):
                ids_str = [str(uid) for uid in ids]
                return or_(
                    col(MomentMedia.id).in_(ids),
                    col(MomentMedia.external_asset_id).in_(ids_str),
                )

            logger.info(f"Batch sign querying for {len(item_ids_to_query)} IDs for user {current_user_id}")
            logger.debug(f"Batch sign querying for IDs: {item_ids_to_query}")
            rows = session.exec(
                select(*columns)  # type: ignore[no-matching-overload]
                .where(_matching(item_ids_to_query))
                .where(media_authored_by(current_user_id))
            ).all()
            logger.info(f"Batch sign found {len(rows)} matching rows")
            logger.debug(f"Batch sign found matching rows: {rows}")
            _index(rows, lambda _row: current_user_id)

            missing = [uid for uid in item_ids_to_query if str(uid) not in valid_media_map]
            if missing:
                others = session.exec(
                    select(*columns, Moment.user_id)  # type: ignore[no-matching-overload]
                    .join(Moment, col(MomentMedia.moment_id) == Moment.id)
                    .where(_matching(missing))
                    .where(media_visible_to(current_user_id))
                ).all()
                _index(others, lambda row: row[7])

        # 3. Validate Immich integration once if needed. Immich media is
        # served with its author's integration (shared journals).
        immich_authors = {
            meta["author_id"]
            for meta in valid_media_map.values()
            if meta.get("external_provider") == "immich"
        }
        immich_active_by_author: dict[object, bool] = {}
        if current_user_id in immich_authors:
            integration = session.exec(
                select(Integration)
                .where(Integration.user_id == current_user_id)
                .where(Integration.provider == IntegrationProvider.IMMICH)
            ).first()
            immich_active_by_author[current_user_id] = bool(integration and integration.is_active)
        other_authors = immich_authors - {current_user_id}
        if other_authors:
            for integration in session.exec(
                select(Integration)
                .where(col(Integration.user_id).in_(other_authors))
                .where(Integration.provider == IntegrationProvider.IMMICH)
            ).all():
                immich_active_by_author[integration.user_id] = bool(integration.is_active)

        # 4. Generate signatures
        now = int(time.time())
        signed_url_ttl = self.settings.media_signed_url_ttl_seconds
        video_signed_url_ttl = self.settings.media_signed_url_video_ttl_seconds
        thumb_signed_url_ttl = self.settings.media_thumbnail_signed_url_ttl_seconds
        user_id_str = str(current_user_id)

        for item in request.items:
            item_key = (item.id, item.variant)
            if item_key in errors:
                continue

            media_meta = valid_media_map.get(item.id)
            if not media_meta:
                errors[item_key] = "Media not found"
                continue

            # Always use the Journiv internal ID for signing
            internal_media_id = media_meta["id"]
            upload_status = media_meta["upload_status"]
            external_provider = media_meta["external_provider"]
            external_asset_id = media_meta["external_asset_id"]
            file_path = media_meta["file_path"]
            thumbnail_path = media_meta["thumbnail_path"]
            media_type = media_meta["media_type"]

            if upload_status == UploadStatus.FAILED:
                errors[item_key] = "Media failed"
                continue

            if external_provider == "immich":
                has_local_copy = bool(thumbnail_path if item.variant == "thumbnail" else file_path)
                if not has_local_copy and not immich_active_by_author.get(media_meta["author_id"], False):
                    errors[item_key] = (
                        "Immich integration not active"
                        if media_meta["author_id"] == current_user_id
                        else "author_integration_unavailable"
                    )
                    continue
                if not external_asset_id:
                    errors[item_key] = "Missing external asset id"
                    continue

                # Enforce COMPLETED status for all Immich assets
                # This handles:
                # 1. Copy-mode placeholders (PROCESSING) -> Not ready
                # 2. Link-only placeholders (PROCESSING) -> Not ready
                # 3. Copy-mode downloaded (COMPLETED) -> Ready
                # 4. Link-only processed (COMPLETED) -> Ready
                if upload_status != UploadStatus.COMPLETED:
                    errors[item_key] = "Media not ready"
                    continue

                # For copy-mode (local file), ensure thumbnail exists if requested
                if file_path and item.variant == "thumbnail" and not thumbnail_path:
                    errors[item_key] = "Thumbnail not available"
                    continue

                # Generate signed URL (works for both LINK_ONLY and COPY mode once ready)
                if item.variant == "thumbnail":
                    ttl_seconds = thumb_signed_url_ttl
                elif media_type == MediaType.VIDEO:
                    ttl_seconds = video_signed_url_ttl
                else:
                    ttl_seconds = signed_url_ttl
                expires_at = now + ttl_seconds
                signed_url = signed_url_for_journiv(
                    str(internal_media_id),
                    user_id_str,
                    item.variant,
                    expires_at,
                )
            elif external_provider is None:
                if upload_status != UploadStatus.COMPLETED:
                    errors[item_key] = "Media not ready"
                    continue
                if item.variant == "thumbnail" and not thumbnail_path:
                    errors[item_key] = "Thumbnail not available"
                    continue
                if item.variant == "original" and not file_path:
                    errors[item_key] = "Media file not available"
                    continue
                if item.variant == "thumbnail":
                    ttl_seconds = thumb_signed_url_ttl
                elif media_type == MediaType.VIDEO:
                    ttl_seconds = video_signed_url_ttl
                else:
                    ttl_seconds = signed_url_ttl
                expires_at = now + ttl_seconds
                signed_url = signed_url_for_journiv(
                    str(internal_media_id),
                    user_id_str,
                    item.variant,
                    expires_at,
                )
            else:
                errors[item_key] = "Unsupported external provider"
                continue

            results.append(
                MediaBatchSignResult(
                    id=item.id,
                    variant=item.variant,
                    signed_url=signed_url,
                    expires_at=expires_at,
                )
            )

        error_items = [
            MediaBatchSignError(
                id=item_id,
                variant=item_variant,
                error=error,
            )
            for (item_id, item_variant), error in errors.items()
        ]

        return MediaBatchSignResponse(results=results, errors=error_items)
