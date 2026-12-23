"""
Media UUID -> vault path resolution.

Pure resolution only. Fetching an Immich original, or copying/hardlinking a
local file into the vault, is I/O the builder performs; this module only
decides *what a media row's vault filename and path should be*.
"""
import mimetypes
import re
from dataclasses import dataclass
from typing import Callable, Dict, List, Optional
from uuid import UUID

from app.services.markdown_vault.naming import (
    _guard_reserved_and_trailing,
    allocate_unique_names,
    fit_stem,
    strip_diacritics,
)

# Illegal on some filesystem, or (# ^ [ ]) meaningful inside an Obsidian
# wikilink, where "photo #3.jpg" would be read as a heading reference.
_ILLEGAL_FILENAME_CHARS = re.compile(r'[<>:"/\\|?*#^\[\]\x00-\x1f]')
_COLLISION_SUFFIX_LENGTH = 6
_MAX_EXTENSION_BYTES = 16

# A small explicit map for the media types Journiv actually stores, so the
# extension is stable across platforms rather than depending on the host's
# system mimetypes database (mimetypes.guess_extension can vary by OS).
_EXTENSION_BY_MIME_TYPE = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "image/heic": ".heic",
    "image/heif": ".heif",
    "video/mp4": ".mp4",
    "video/quicktime": ".mov",
    "video/webm": ".webm",
    "video/x-msvideo": ".avi",
    "audio/mpeg": ".mp3",
    "audio/mp4": ".m4a",
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/ogg": ".ogg",
    "audio/aac": ".aac",
}
_FALLBACK_EXTENSION = ".bin"


def extension_from_mime_type(mime_type: str) -> str:
    if mime_type in _EXTENSION_BY_MIME_TYPE:
        return _EXTENSION_BY_MIME_TYPE[mime_type]
    guessed = mimetypes.guess_extension(mime_type)
    return guessed if guessed else _FALLBACK_EXTENSION


def _clean_override_extension(override_extension: Optional[str]) -> str:
    if not override_extension:
        return ""
    clean = _ILLEGAL_FILENAME_CHARS.sub("", override_extension.lstrip(".")).strip()
    if clean and len(clean.encode("utf-8")) <= _MAX_EXTENSION_BYTES:
        return clean
    return ""


def sanitize_media_basename(name: str, *, override_extension: Optional[str] = None) -> str:
    """
    Sanitise an original filename for the vault: strip any path components a
    stored value might carry, drop illegal filename characters, normalise
    diacritics and collapse whitespace. Preserves case and the extension
    (unless `override_extension` is provided).
    """
    name = name.replace("\\", "/").rsplit("/", 1)[-1]
    stem, _, ext = name.rpartition(".")
    if not stem:
        stem, ext = ext, ""
    stem = strip_diacritics(stem).strip()
    stem = _ILLEGAL_FILENAME_CHARS.sub("", stem)
    stem = re.sub(r"\s+", " ", stem).strip().rstrip(" .")
    ext = _ILLEGAL_FILENAME_CHARS.sub("", ext).strip()
    if len(ext.encode("utf-8")) > _MAX_EXTENSION_BYTES:
        # Not a real extension; keep it as part of the name so it is cut
        # to fit like the rest.
        stem, ext = f"{stem}.{ext}", ""
    if override_extension is not None:
        clean_override = _clean_override_extension(override_extension)
        if clean_override:
            ext = clean_override
    stem = fit_stem(stem or "file", f".{ext}" if ext else "")
    # "CON.jpg" can't be created on Windows; guard it like a note name.
    stem = _guard_reserved_and_trailing(stem) or "file"
    return f"{stem}.{ext}" if ext else stem


@dataclass(frozen=True)
class MediaNamingInput:
    media_id: UUID
    original_filename: Optional[str]
    mime_type: str
    override_extension: Optional[str] = None


def media_basename(media: MediaNamingInput) -> str:
    """
    The provisional (pre-collision) vault filename for one media row: the
    sanitised original filename, or `{media-id}.{ext from mime_type}` when
    `original_filename` is null (FORMAT.md §6, step 1).
    """
    if media.original_filename:
        sanitized = sanitize_media_basename(
            media.original_filename,
            override_extension=media.override_extension,
        )
        if sanitized and sanitized != ".":
            return sanitized
    clean_override = _clean_override_extension(media.override_extension)
    ext = f".{clean_override}" if clean_override else extension_from_mime_type(media.mime_type)
    return f"{media.media_id}{ext}"


def resolve_media_filenames(media_items: List[MediaNamingInput]) -> Dict[UUID, str]:
    """
    Resolve vault filenames for every media row within one Moment folder,
    applying the collision rule (FORMAT.md §6, step 2): on a same-folder
    filename collision, ignoring case, every colliding row is suffixed with the first 6 hex
    characters of its own media id, so the result does not depend on
    processing order — the same rule the vault format uses for stub notes.
    """
    candidates = []
    for media in media_items:
        basename = media_basename(media)
        stem, dot, ext = basename.rpartition(".")
        if not dot or not stem:
            stem, ext = basename, ""
        candidates.append((media.media_id, stem, f".{ext}" if ext else ""))
    return allocate_unique_names(candidates, short_length=_COLLISION_SUFFIX_LENGTH)


def media_vault_path(moment_id: UUID, filename: str) -> str:
    """`Media/<full Moment UUID>/<filename>` (FORMAT.md §1)."""
    return f"Media/{moment_id}/{filename}"


def build_media_filename_resolver(
    filenames_by_id: Dict[str, str],
) -> Callable[[str, str], Optional[str]]:
    """
    Adapt a `{media_id: filename}` map into the `(media_type, media_id) ->
    filename | None` resolver `render_delta_to_markdown` expects. `media_type`
    is accepted but not consulted: a media id already identifies exactly one
    row, and a Delta embed that names the wrong kind for a given id is not
    this function's concern to detect.
    """

    def resolver(_media_type: str, media_id: str) -> Optional[str]:
        return filenames_by_id.get(media_id)

    return resolver


def is_immich_link_only(*, external_provider: Optional[str], file_path: Optional[str]) -> bool:
    """True for an Immich-linked asset with no local file (FORMAT.md §6)."""
    return external_provider == "immich" and file_path is None
