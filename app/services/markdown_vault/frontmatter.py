"""
Moment -> flat YAML frontmatter.

Frontmatter is flat only, in a fixed key order, with a key omitted entirely
rather than emitted as `null`. This module hand-rolls its own minimal YAML
emitter rather than a general-purpose library: the format needs exact control
over key order (for byte-stable output, which a later folder sync will
hash), forced quoting of wikilink values, and native (unquoted)
timestamp/date scalars so Obsidian's Properties UI treats them as dates — a
generic dumper's key sorting and quoting heuristics fight all three.
"""
import re
from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Any, List, Optional, Tuple
from uuid import UUID

from app.core.time_utils import ensure_utc

JOURNIV_SCHEMA_VERSION = 1

_YAML_RESERVED_WORDS = {"true", "false", "null", "yes", "no", "on", "off", "~", ""}
_NUMBER_LIKE_RE = re.compile(r"^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$")
_LEADING_INDICATOR_CHARS = set("?:-,[]{}#&*!|>'\"%@`")


class ForcedQuote(str):
    """A string that must always be double-quoted in the emitted YAML."""


def wikilink(stub_path: str) -> ForcedQuote:
    """`"People/Alice.md"` -> `"[[People/Alice]]"` (quoted, FORMAT.md §3)."""
    stem = stub_path[:-3] if stub_path.endswith(".md") else stub_path
    return ForcedQuote(f"[[{stem}]]")


def _needs_quoting(value: str) -> bool:
    if value != value.strip() or value == "":
        return True
    if any(ord(ch) < 0x20 or 0x7F <= ord(ch) <= 0x9F or ch in "\u2028\u2029" for ch in value):
        return True
    if value.lower() in _YAML_RESERVED_WORDS:
        return True
    if _NUMBER_LIKE_RE.match(value):
        return True
    if value[0] in _LEADING_INDICATOR_CHARS:
        return True
    if ": " in value or value.endswith(":"):
        return True
    if " #" in value:
        return True
    return False


_YAML_ESCAPES = {"\\": "\\\\", '"': '\\"', "\n": "\\n", "\r": "\\r", "\t": "\\t"}


def _escape_yaml_char(ch: str) -> str:
    if ch in _YAML_ESCAPES:
        return _YAML_ESCAPES[ch]
    code = ord(ch)
    # Other C0 controls, DEL, C1 controls and the Unicode line separators
    # would fold or break a double-quoted scalar.
    if code < 0x20 or 0x7F <= code <= 0x9F or ch in "\u2028\u2029":
        return f"\\u{code:04x}"
    return ch


def _format_string_scalar(value: str, *, force_quote: bool = False) -> str:
    if force_quote or _needs_quoting(value):
        escaped = "".join(_escape_yaml_char(ch) for ch in value)
        return f'"{escaped}"'
    return value


def _format_scalar(value: Any) -> str:
    if isinstance(value, ForcedQuote):
        return _format_string_scalar(str(value), force_quote=True)
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        return repr(value)
    if isinstance(value, str):
        return _format_string_scalar(value)
    raise TypeError(f"Unsupported frontmatter scalar type: {type(value)!r}")


def format_occurred_at(dt: datetime) -> str:
    """ISO-8601 in the Moment's own timezone, second precision."""
    return dt.isoformat(timespec="seconds")


def format_utc_timestamp(dt: datetime) -> str:
    """ISO-8601 UTC with a `Z` suffix, second precision."""
    # The database returns naive datetimes that are already UTC. `astimezone`
    # would read them in the server's own time zone.
    return ensure_utc(dt).strftime("%Y-%m-%dT%H:%M:%SZ")


def _render_field(key: str, value: Any) -> List[str]:
    if isinstance(value, (list, tuple)):
        if not value:
            return []
        lines = [f"{key}:"]
        lines.extend(f"  - {_format_scalar(item)}" for item in value)
        return lines
    return [f"{key}: {_format_scalar(value)}"]


def render_frontmatter(fields: List[Tuple[str, Any]]) -> str:
    """Render an ordered `(key, value)` list into a `---`-delimited YAML block."""
    lines = ["---"]
    for key, value in fields:
        if value is None:
            continue
        if isinstance(value, (list, tuple)) and len(value) == 0:
            continue
        lines.extend(_render_field(key, value))
    lines.append("---")
    return "\n".join(lines) + "\n"


@dataclass(frozen=True)
class WikilinkRef:
    entity_id: UUID
    name: str
    stub_path: str


@dataclass(frozen=True)
class GoalRef:
    goal_id: UUID
    title: str


@dataclass(frozen=True)
class MomentFrontmatterInput:
    moment_id: UUID
    entry_id: Optional[UUID]
    journal: Optional[WikilinkRef]
    title: Optional[str]
    occurred_at: datetime
    occurred_date: date
    timezone: str
    primary_mood: Optional[WikilinkRef]
    moods: List[WikilinkRef] = field(default_factory=list)
    activities: List[WikilinkRef] = field(default_factory=list)
    people: List[WikilinkRef] = field(default_factory=list)
    tags: List[WikilinkRef] = field(default_factory=list)
    goals: List[GoalRef] = field(default_factory=list)
    prompt_id: Optional[UUID] = None
    prompt_text: Optional[str] = None
    location_label: Optional[str] = None
    location_name: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    weather: Optional[str] = None
    temperature_c: Optional[float] = None
    pinned: bool = False
    # Another member's Moment in a shared journal; omitted for your own
    author: Optional[str] = None
    is_draft: Optional[bool] = None
    media_count: int = 0
    created_at: datetime = None  # type: ignore[assignment]
    updated_at: datetime = None  # type: ignore[assignment]
    body_hash: Optional[str] = None  # for a later folder sync; exports omit it


def build_moment_frontmatter(m: MomentFrontmatterInput) -> str:
    """
    Build the complete frontmatter block for one Moment note, per the field
    order documented in FORMAT.md §3. Every `journiv_*_ids` list is emitted in
    the same order as its parallel display-name list.
    """
    has_entry = m.entry_id is not None

    fields: List[Tuple[str, Any]] = [
        ("journiv_schema", JOURNIV_SCHEMA_VERSION),
        ("journiv_moment_id", str(m.moment_id)),
        ("journiv_entry_id", str(m.entry_id) if has_entry else None),
        ("journiv_journal_id", str(m.journal.entity_id) if (has_entry and m.journal) else None),
        ("journiv_managed", True),
        ("journiv_body_hash", m.body_hash),
        ("title", m.title),
        ("aliases", [m.title] if m.title else []),
        ("journal", wikilink(m.journal.stub_path) if (has_entry and m.journal) else None),
        ("author", m.author),
        ("occurred_at", format_occurred_at(m.occurred_at)),
        ("occurred_date", m.occurred_date.isoformat()),
        ("timezone", m.timezone),
        ("mood", m.primary_mood.name if m.primary_mood else None),
        ("moods", [mood.name for mood in m.moods]),
        ("activities", [activity.name for activity in m.activities]),
        ("people", [wikilink(p.stub_path) for p in m.people]),
        ("tags", [wikilink(t.stub_path) for t in m.tags]),
        ("journiv_people_ids", [str(p.entity_id) for p in m.people]),
        ("journiv_tag_ids", [str(t.entity_id) for t in m.tags]),
        ("journiv_mood_ids", [str(mood.entity_id) for mood in m.moods]),
        ("journiv_activity_ids", [str(activity.entity_id) for activity in m.activities]),
        ("journiv_goal_ids", [str(g.goal_id) for g in m.goals]),
        ("journiv_prompt_id", str(m.prompt_id) if m.prompt_id else None),
        ("location", m.location_label),
        ("location_name", m.location_name),
        ("latitude", m.latitude),
        ("longitude", m.longitude),
        ("weather", m.weather),
        ("temperature_c", m.temperature_c),
        ("prompt", m.prompt_text),
        ("goals", [g.title for g in m.goals]),
        ("pinned", m.pinned),
        ("draft", m.is_draft if has_entry else None),
        ("media_count", m.media_count),
        ("created_at", format_utc_timestamp(m.created_at)),
        ("updated_at", format_utc_timestamp(m.updated_at)),
    ]

    return render_frontmatter(fields)
