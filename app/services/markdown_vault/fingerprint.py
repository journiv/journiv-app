"""
Per-Moment render-input fingerprint.

Correctness rests on a fingerprint of the actual values that go into the
rendered note — never on timestamps that stand in for them. `updated_at` is
maintained ad-hoc across this codebase and a watermark built on it silently
misses changes; hashing the render inputs
themselves is correct by construction: identical inputs mean an identical
note.

This module hashes a single JSON document with `sort_keys=True`, which
makes every nested object canonical in one pass: Postgres
JSONB does not preserve object key order while SQLite does, so two backends
can decode the same logical `content_delta` into differently-ordered dicts —
but `sort_keys=True` re-sorts every nested object's keys at every level in
one pass, so the two backends (and any DB row order) always produce byte-
identical output. Array order (the Delta `ops` sequence) is never reordered,
which is correct: it is semantically ordered data, not a set.
"""
import hashlib
import json
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any, Dict, Optional, Tuple
from uuid import UUID

from app.core.time_utils import ensure_utc

# Two separate constants: a renderer fix must force a
# re-render even though the fingerprint *definition* did not change, and a
# fingerprint definition change must force one even though the renderer's
# output for unchanged inputs did not change.
FINGERPRINT_VERSION = 1
RENDERER_VERSION = 2


@dataclass(frozen=True)
class EntityFingerprintRef:
    """
    A referenced Person/Tag/Journal/Mood/Activity. `stub_path` is the
    *resolved* vault path — not merely the id and name — so
    that a stub collision fan-out (a second same-named entity appearing)
    changes the fingerprint of every Moment linking to the affected entity,
    even though that entity's own id and name are unchanged. Moods and
    activities have no stub note; pass `stub_path=""` for them.
    """
    entity_id: UUID
    name: str
    stub_path: str


@dataclass(frozen=True)
class MediaFingerprintInput:
    media_id: UUID
    media_type: str
    file_path: Optional[str]
    display_path: Optional[str]
    original_filename: Optional[str]
    mime_type: str
    alt_text: Optional[str]
    upload_status: str
    external_provider: Optional[str]
    external_asset_id: Optional[str]
    # Pre-resolved by resolve_media_content_identity; a JSON-serializable value.
    content_identity: Any
    # Whether the local file is there to copy: a restored file must make the
    # note (and its media) sync again, though its checksum is unchanged.
    source_available: bool = True
    # Whether an on-disk display copy (e.g. WebP for HEIC/HEIF) is available
    # and will be exported in place of the original file.
    display_available: bool = False


@dataclass(frozen=True)
class GoalLogFingerprintInput:
    goal_log_id: UUID
    goal_id: UUID
    goal_title: str
    count: int
    status: str


@dataclass(frozen=True)
class MomentFingerprintInput:
    moment_id: UUID
    logged_at_utc: datetime
    logged_date_tz: date
    logged_timezone: str
    note: Optional[str]
    primary_mood_id: Optional[UUID]
    prompt_id: Optional[UUID]
    is_pinned: bool
    media_count: int
    latitude: Optional[float]
    longitude: Optional[float]
    location_json: Optional[Dict[str, Any]]
    weather_json: Optional[Dict[str, Any]]
    weather_summary: Optional[str]

    entry_id: Optional[UUID] = None
    entry_title: Optional[str] = None
    entry_journal_id: Optional[UUID] = None
    entry_is_draft: Optional[bool] = None
    entry_content_delta: Optional[Dict[str, Any]] = None

    media: Tuple[MediaFingerprintInput, ...] = ()
    people: Tuple[EntityFingerprintRef, ...] = ()
    tags: Tuple[EntityFingerprintRef, ...] = ()
    moods: Tuple[EntityFingerprintRef, ...] = ()
    activities: Tuple[EntityFingerprintRef, ...] = ()
    journal: Optional[EntityFingerprintRef] = None
    # The note shows the primary mood by name, and it need not be among
    # `moods` (those are only the linked ones).
    primary_mood: Optional[EntityFingerprintRef] = None
    goal_logs: Tuple[GoalLogFingerprintInput, ...] = ()
    prompt_text: Optional[str] = None
    # Only for another member's Moment, whose note names them
    author_name: Optional[str] = None

    config_generation: int = 0


def resolve_media_content_identity(
    *,
    checksum: Optional[str],
    source_stat: Optional[Tuple[int, int]] = None,
    external_asset_id: Optional[str] = None,
    external_created_at: Optional[datetime] = None,
) -> Any:
    """
    A media row's content identity, in order of preference:
    `checksum` when present; else the *source file's* `(st_size,
    st_mtime_ns)` (the caller `stat`s only rows whose checksum is null, so
    the common case costs nothing); else `(external_asset_id,
    external_created_at)` for a link-only asset with no local file.
    """
    if checksum:
        return {"checksum": checksum}
    if source_stat is not None:
        size, mtime_ns = source_stat
        return {"size": size, "mtime_ns": mtime_ns}
    if external_asset_id:
        return {
            "external_asset_id": external_asset_id,
            "external_created_at": (
                ensure_utc(external_created_at).isoformat(timespec="microseconds")
                if external_created_at
                else None
            ),
        }
    return None


def _entity_ref_dict(ref: EntityFingerprintRef) -> Dict[str, Any]:
    return {"id": str(ref.entity_id), "name": ref.name, "stub_path": ref.stub_path}


def _sorted_entity_refs(refs) -> list:
    return [_entity_ref_dict(r) for r in sorted(refs, key=lambda r: str(r.entity_id))]


def _media_dict(m: MediaFingerprintInput) -> Dict[str, Any]:
    return {
        "id": str(m.media_id),
        "media_type": m.media_type,
        "file_path": m.file_path,
        "display_path": m.display_path,
        "original_filename": m.original_filename,
        "mime_type": m.mime_type,
        "alt_text": m.alt_text,
        "upload_status": m.upload_status,
        "external_provider": m.external_provider,
        "external_asset_id": m.external_asset_id,
        "content_identity": m.content_identity,
        "source_available": m.source_available,
        "display_available": m.display_available,
    }


def build_fingerprint_document(m: MomentFingerprintInput) -> Dict[str, Any]:
    """The full canonical structure that gets hashed — see module docstring."""
    return {
        "schema": {
            "fingerprint_version": FINGERPRINT_VERSION,
            "renderer_version": RENDERER_VERSION,
            "config_generation": m.config_generation,
        },
        "moment": {
            "id": str(m.moment_id),
            "logged_at_utc": m.logged_at_utc,
            "logged_date_tz": m.logged_date_tz.isoformat(),
            "logged_timezone": m.logged_timezone,
            "note": m.note,
            "primary_mood_id": str(m.primary_mood_id) if m.primary_mood_id else None,
            "prompt_id": str(m.prompt_id) if m.prompt_id else None,
            "is_pinned": m.is_pinned,
            "media_count": m.media_count,
            "latitude": m.latitude,
            "longitude": m.longitude,
            "location_json": m.location_json,
            "weather_json": m.weather_json,
            "weather_summary": m.weather_summary,
        },
        "entry": (
            {
                "id": str(m.entry_id),
                "title": m.entry_title,
                "journal_id": str(m.entry_journal_id) if m.entry_journal_id else None,
                "is_draft": m.entry_is_draft,
                "content_delta": m.entry_content_delta,
            }
            if m.entry_id is not None
            else None
        ),
        "media": [_media_dict(x) for x in sorted(m.media, key=lambda x: str(x.media_id))],
        "people": _sorted_entity_refs(m.people),
        "tags": _sorted_entity_refs(m.tags),
        "moods": _sorted_entity_refs(m.moods),
        "activities": _sorted_entity_refs(m.activities),
        "journal": _entity_ref_dict(m.journal) if m.journal else None,
        "primary_mood": _entity_ref_dict(m.primary_mood) if m.primary_mood else None,
        "goal_logs": [
            {
                "id": str(g.goal_log_id),
                "goal_id": str(g.goal_id),
                "goal_title": g.goal_title,
                "count": g.count,
                "status": g.status,
            }
            for g in sorted(m.goal_logs, key=lambda g: str(g.goal_log_id))
        ],
        "prompt_text": m.prompt_text,
        # Left out for the user's own Moments, so existing vaults don't resync
        **({"author_name": m.author_name} if m.author_name is not None else {}),
    }


def _json_default(value: Any) -> Any:
    if isinstance(value, datetime):
        # Naive values are UTC here; astimezone() would read them as server-local.
        return ensure_utc(value).isoformat(timespec="microseconds")
    if isinstance(value, UUID):
        return str(value)
    raise TypeError(f"Object of type {type(value)!r} is not fingerprint-serializable")


def canonical_json(document: Any) -> str:
    """
    `sort_keys=True` recursively sorts every nested object's keys (not array
    order); `separators=(",", ":")` drops incidental whitespace;
    `ensure_ascii=False` keeps the byte-for-byte behaviour independent of
    locale; a fixed `default` renders datetimes/UUIDs the same way on every
    platform. Together this makes "the same logical state" always serialise
    to the same bytes, on any backend, in any DB row order.
    """
    return json.dumps(
        document,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        default=_json_default,
    )


def compute_fingerprint(m: MomentFingerprintInput) -> str:
    """`sha256:` + lowercase hex, matching the vault's own hash convention."""
    canonical = canonical_json(build_fingerprint_document(m))
    digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    return f"sha256:{digest}"
