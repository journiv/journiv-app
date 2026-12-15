"""
Assemble one complete Moment note: frontmatter + H1 + body + media + marker
.
"""
from dataclasses import dataclass, field
from datetime import datetime
from typing import FrozenSet, List, Tuple

from app.services.markdown_vault.delta_markdown import (
    escape_heading_text,
    escape_list_item_text,
)
from app.services.markdown_vault.frontmatter import (
    MomentFrontmatterInput,
    build_moment_frontmatter,
)

MANAGED_FILE_COMMENT = "<!-- Made by Journiv. A later export may replace this file. -->"


def format_untitled_heading(occurred_at: datetime) -> str:
    """
    The heading for a Moment with no title: its formatted date, per
    frontend/docs/domain/moments.md ("date is the h1") and the exact format
    `EntryHeader.tsx` uses via `formatDayLong` (weekday, day, month, year) —
    never an invented "Untitled moment".
    """
    weekday = occurred_at.strftime("%A")
    month = occurred_at.strftime("%B")
    return f"{weekday}, {occurred_at.day} {month} {occurred_at.year}"


@dataclass(frozen=True)
class TrailingMediaEntry:
    """
    One item in the trailing `## Media` section. `vault_path` renders as an
    embed (`![[path]]`); `unavailable_label` renders as a plain bullet line
    instead — used for an Immich link-only asset that was not fetched, so the
    note stays honest rather than emitting a broken embed (FORMAT.md §6).
    """
    media_id: str
    vault_path: str | None = None
    unavailable_label: str | None = None


@dataclass(frozen=True)
class MomentNoteInput:
    frontmatter: MomentFrontmatterInput
    title: str | None
    occurred_at: datetime
    body_markdown: str = ""
    embedded_media_ids: FrozenSet[str] = field(default_factory=frozenset)
    # Every media item on the Moment, in a stable order; entries whose id is
    # in `embedded_media_ids` are skipped since they already appear inline in
    # `body_markdown`.
    all_media: Tuple[TrailingMediaEntry, ...] = ()


def build_moment_note(note_input: MomentNoteInput) -> str:
    frontmatter_block = build_moment_frontmatter(note_input.frontmatter)

    heading = (
        escape_heading_text(note_input.title)
        if note_input.title and note_input.title.strip()
        else format_untitled_heading(note_input.occurred_at)
    )

    blocks: List[str] = [f"# {heading}"]

    if note_input.body_markdown:
        blocks.append(note_input.body_markdown)

    trailing_lines = [
        f"![[{entry.vault_path}]]" if entry.vault_path else f"- {escape_list_item_text(entry.unavailable_label or '')}"
        for entry in note_input.all_media
        if entry.media_id not in note_input.embedded_media_ids
    ]
    if trailing_lines:
        media_block = "\n\n".join(["## Media"] + trailing_lines)
        blocks.append(media_block)

    blocks.append(MANAGED_FILE_COMMENT)

    body = "\n\n".join(blocks)
    return f"{frontmatter_block}\n{body}\n"
