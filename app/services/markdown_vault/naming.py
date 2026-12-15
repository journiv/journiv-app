"""
Vault path and filename rules.

Note filename:
    {YYYY-MM-DD}T{HHMM}--{slug}--{short}.md     when the Entry has a title
    {YYYY-MM-DD}T{HHMM}--{short}.md             otherwise

`slug` comes from the Entry's current title, so a retitled Entry can get a new
filename in the next export. (A later folder sync will keep a note's slug
fixed; `rebase_moment_basename` exists for that.) `short` is the
first 12 hex characters of the Moment UUID, extended to the full UUID only to
break a same-basename collision, for the lexicographically later Moment id.
"""
import re
import unicodedata
from dataclasses import dataclass
from datetime import date, time
from typing import Dict, List, Optional, Tuple
from uuid import UUID

MAX_SLUG_LENGTH = 60
MAX_FILENAME_LENGTH = 120
SHORT_ID_LENGTH = 12

# Windows reserved basenames (case-insensitive, extension-agnostic).
_WINDOWS_RESERVED = {"CON", "PRN", "AUX", "NUL"} | {
    f"COM{i}" for i in range(1, 10)
} | {f"LPT{i}" for i in range(1, 10)}

_NON_ALNUM_RUN = re.compile(r"[^a-z0-9]+")
# Characters that cannot appear in a filename on the platforms Journiv targets.
_ILLEGAL_FILENAME_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
# Characters that end or redirect an Obsidian wikilink target: "[[Trip #2]]"
# links to heading "2" of note "Trip ", and "^" starts a block reference.
_WIKILINK_BREAKING_CHARS = re.compile(r"[#^\[\]]")


def strip_diacritics(value: str) -> str:
    """NFKD-normalise and drop combining marks, per FORMAT.md §2."""
    normalized = unicodedata.normalize("NFKD", value)
    return "".join(ch for ch in normalized if not unicodedata.combining(ch))


def slugify(title: str, *, max_length: int = MAX_SLUG_LENGTH) -> str:
    """
    NFKD-normalise, strip diacritics, lowercase, non-alphanumeric -> '-',
    collapse runs, trim, truncate to `max_length` (default 60, FORMAT.md §2).
    """
    lowered = strip_diacritics(title).lower()
    slug = _NON_ALNUM_RUN.sub("-", lowered).strip("-")
    if len(slug) > max_length:
        slug = slug[:max_length].rstrip("-")
    return slug


def short_id(moment_id: UUID, *, extended: bool = False) -> str:
    """
    The stable anchor: first 12 hex chars of the Moment UUID (48 bits), or the
    full 32-hex UUID when `extended` disambiguates a basename collision.
    """
    hex_id = moment_id.hex
    return hex_id if extended else hex_id[:SHORT_ID_LENGTH]


def _guard_reserved_and_trailing(basename: str) -> str:
    """Guard Windows reserved basenames and trailing dots/spaces (FORMAT.md §2)."""
    basename = basename.rstrip(" .")
    stem = basename.split(".", 1)[0]
    if stem.upper() in _WINDOWS_RESERVED:
        basename = f"_{basename}"
    return basename


def _fit_filename_budget(basename: str, *, suffix: str, max_length: int) -> str:
    """
    Keep the full filename (with `.md`) within `max_length` characters by
    shortening the slug portion first; the short id and extension are never
    truncated since they carry identity.
    """
    full = basename + suffix
    if len(full) <= max_length:
        return full
    overflow = len(full) - max_length
    # basename shape is either "{prefix}--{slug}--{short}" or "{prefix}--{short}"
    parts = basename.split("--")
    if len(parts) == 3:
        prefix, slug, short = parts
        slug = slug[: max(0, len(slug) - overflow)].rstrip("-")
        if slug:
            basename = f"{prefix}--{slug}--{short}"
        else:
            basename = f"{prefix}--{short}"
    return basename + suffix


def moment_basename(
    *,
    occurred_date: date,
    occurred_time: time,
    title: Optional[str],
    moment_id: UUID,
    extended_short: bool = False,
) -> str:
    """Build the note filename (with `.md`) for a single Moment."""
    date_str = occurred_date.strftime("%Y-%m-%d")
    time_str = occurred_time.strftime("%H%M")
    short = short_id(moment_id, extended=extended_short)
    slug = slugify(title) if title else ""

    prefix = f"{date_str}T{time_str}"
    basename = f"{prefix}--{slug}--{short}" if slug else f"{prefix}--{short}"
    basename = _guard_reserved_and_trailing(basename)
    return _fit_filename_budget(basename, suffix=".md", max_length=MAX_FILENAME_LENGTH)


def rebase_moment_basename(
    old_basename: str,
    *,
    new_occurred_date: date,
    new_occurred_time: time,
) -> str:
    """
    Rebuild a Moment's filename with a new date/time prefix while freezing
    the slug and short id exactly as they were (FORMAT.md §2: only a date
    change relocates a note — a retitle never does, so continuous sync must
    rebase the existing tracked basename rather than recompute one fresh
    from the current title).
    """
    stem = old_basename[:-3] if old_basename.endswith(".md") else old_basename
    parts = stem.split("--")
    if len(parts) == 2:
        _old_prefix, short = parts
        slug: Optional[str] = None
    elif len(parts) == 3:
        _old_prefix, slug, short = parts
    else:
        raise ValueError(f"Not a recognised moment basename: {old_basename!r}")

    date_str = new_occurred_date.strftime("%Y-%m-%d")
    time_str = new_occurred_time.strftime("%H%M")
    prefix = f"{date_str}T{time_str}"
    basename = f"{prefix}--{slug}--{short}" if slug else f"{prefix}--{short}"
    basename = _guard_reserved_and_trailing(basename)
    return _fit_filename_budget(basename, suffix=".md", max_length=MAX_FILENAME_LENGTH)


def rebase_moment_path(
    old_relative_path: str,
    *,
    new_occurred_date: date,
    new_occurred_time: time,
) -> str:
    """`rebase_moment_basename` plus the folder, which moves with the date."""
    old_basename = old_relative_path.rsplit("/", 1)[-1]
    new_basename = rebase_moment_basename(
        old_basename, new_occurred_date=new_occurred_date, new_occurred_time=new_occurred_time
    )
    return f"{moment_folder(new_occurred_date)}/{new_basename}"


def moment_folder(occurred_date: date) -> str:
    """`Moments/YYYY/MM` for a Moment's occurred date."""
    return f"Moments/{occurred_date.strftime('%Y')}/{occurred_date.strftime('%m')}"


def moment_path(
    *,
    occurred_date: date,
    occurred_time: time,
    title: Optional[str],
    moment_id: UUID,
    extended_short: bool = False,
) -> str:
    """Full vault-relative path: folder + filename."""
    filename = moment_basename(
        occurred_date=occurred_date,
        occurred_time=occurred_time,
        title=title,
        moment_id=moment_id,
        extended_short=extended_short,
    )
    return f"{moment_folder(occurred_date)}/{filename}"


@dataclass(frozen=True)
class MomentNamingInput:
    moment_id: UUID
    occurred_date: date
    occurred_time: time
    title: Optional[str]


def resolve_moment_paths(moments: List[MomentNamingInput]) -> Dict[UUID, str]:
    """
    Resolve vault paths for a batch of Moments, applying the basename
    collision rule (FORMAT.md §2): when two Moments in the same folder would
    produce the same basename, the lexicographically later Moment id gets the
    full-UUID `short`, never a counter — the outcome is a pure function of the
    input set, not of processing order.
    """
    provisional: Dict[UUID, str] = {
        m.moment_id: moment_basename(
            occurred_date=m.occurred_date,
            occurred_time=m.occurred_time,
            title=m.title,
            moment_id=m.moment_id,
        )
        for m in moments
    }

    by_folder_and_basename: Dict[tuple, List[UUID]] = {}
    for m in moments:
        folder = moment_folder(m.occurred_date)
        key = (folder, provisional[m.moment_id])
        by_folder_and_basename.setdefault(key, []).append(m.moment_id)

    by_id = {m.moment_id: m for m in moments}
    resolved: Dict[UUID, str] = {}
    for (folder, _basename), ids in by_folder_and_basename.items():
        if len(ids) == 1:
            moment_id = ids[0]
            resolved[moment_id] = f"{folder}/{provisional[moment_id]}"
            continue
        # Collision: the lexicographically earliest id keeps its 12-hex
        # short; every later id extends to the full UUID. A full-UUID short
        # can never collide with a 12-hex one (different length) or with
        # another full UUID (distinct by construction), and the split is a
        # pure function of the id set, not of processing order.
        ordered = sorted(ids, key=lambda moment_id: str(moment_id))
        resolved[ordered[0]] = f"{folder}/{provisional[ordered[0]]}"
        for moment_id in ordered[1:]:
            m = by_id[moment_id]
            extended_basename = moment_basename(
                occurred_date=m.occurred_date,
                occurred_time=m.occurred_time,
                title=m.title,
                moment_id=m.moment_id,
                extended_short=True,
            )
            resolved[moment_id] = f"{folder}/{extended_basename}"

    return resolved


# Most filesystems cap one path component at 255 bytes. Stems are cut to
# leave room for an extension and the longest collision suffix
# ("--" + 32 hex + "-" + a counter).
MAX_COMPONENT_BYTES = 255
_SUFFIX_RESERVE_BYTES = 40


def truncate_utf8(value: str, max_bytes: int) -> str:
    """Cut `value` to at most `max_bytes` of UTF-8, on a character boundary."""
    encoded = value.encode("utf-8")
    if len(encoded) <= max_bytes:
        return value
    return encoded[:max_bytes].decode("utf-8", errors="ignore")


def fit_stem(stem: str, extension: str) -> str:
    """Shorten `stem` so stem + any collision suffix + extension fits."""
    budget = MAX_COMPONENT_BYTES - _SUFFIX_RESERVE_BYTES - len(extension.encode("utf-8"))
    return truncate_utf8(stem, budget).rstrip(" .") or "file"


def allocate_unique_names(
    candidates: List[Tuple[UUID, str, str]], *, short_length: int
) -> Dict[UUID, str]:
    """
    Give every `(id, stem, extension)` a filename unique within one folder.

    Names are compared case-insensitively, since macOS and Windows volumes
    are. A name used once keeps its stem. When several would share a name,
    every one of them gets `--{first short_length hex of its id}`, so the
    result never depends on input order. A suffixed name that still matches
    a name already given out falls back to the full id, then to a counter.
    """
    groups: Dict[str, List[Tuple[UUID, str, str]]] = {}
    for entity_id, stem, extension in candidates:
        groups.setdefault(f"{stem}{extension}".casefold(), []).append(
            (entity_id, stem, extension)
        )

    resolved: Dict[UUID, str] = {}
    taken: set = set()
    for key, group in groups.items():
        if len(group) == 1:
            entity_id, stem, extension = group[0]
            resolved[entity_id] = f"{stem}{extension}"
            taken.add(key)

    for key in sorted(k for k, g in groups.items() if len(g) > 1):
        for entity_id, stem, extension in sorted(groups[key], key=lambda c: str(c[0])):
            hex_id = entity_id.hex
            name = f"{stem}--{hex_id[:short_length]}{extension}"
            if name.casefold() in taken:
                name = f"{stem}--{hex_id}{extension}"
            counter = 2
            while name.casefold() in taken:
                name = f"{stem}--{hex_id}-{counter}{extension}"
                counter += 1
            resolved[entity_id] = name
            taken.add(name.casefold())
    return resolved


def sanitize_stub_name(name: str) -> str:
    """
    Stub filename base (FORMAT.md §7): sanitised like a slug but preserving
    case and spaces, since these are names a human reads in Obsidian's file
    list. Illegal filename characters are dropped; reserved basenames and
    trailing dots/spaces are guarded the same as a note filename.
    """
    stripped = strip_diacritics(name).strip()
    cleaned = _ILLEGAL_FILENAME_CHARS.sub("", stripped)
    cleaned = _WIKILINK_BREAKING_CHARS.sub("", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    # Guard first: a name of only dots would otherwise become ".md".
    cleaned = _guard_reserved_and_trailing(cleaned)
    return cleaned or "Untitled"


@dataclass(frozen=True)
class StubNamingInput:
    entity_id: UUID
    name: str


def resolve_stub_paths(entities: List[StubNamingInput], *, folder: str) -> Dict[UUID, str]:
    """
    Resolve stub note paths for one entity kind (People, Tags, or Journals),
    applying the order-independent collision rule (FORMAT.md §7): when two or
    more entities sanitise to the same filename, ignoring case, EVERY member
    of that set takes the suffixed `Name--{12 hex of id}.md` form. A name
    used once is never suffixed.
    """
    candidates = [
        (entity.entity_id, fit_stem(sanitize_stub_name(entity.name), ".md"), ".md")
        for entity in entities
    ]
    names = allocate_unique_names(candidates, short_length=SHORT_ID_LENGTH)
    return {entity_id: f"{folder}/{name}" for entity_id, name in names.items()}
