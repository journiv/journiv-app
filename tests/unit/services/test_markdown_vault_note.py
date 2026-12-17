from datetime import datetime, timezone
from uuid import UUID

from app.services.markdown_vault.frontmatter import MomentFrontmatterInput
from app.services.markdown_vault.note import (
    MANAGED_FILE_COMMENT,
    MomentNoteInput,
    TrailingMediaEntry,
    build_moment_note,
    format_untitled_heading,
)

MOMENT_ID = UUID("7fd82a91-4c1e-4f2a-9b83-1d0e5a6c7b21")
TS = datetime(2026, 9, 11, 20, 45, 2, tzinfo=timezone.utc)
OCCURRED = datetime(2026, 9, 11, 20, 42, 31, tzinfo=timezone.utc)


def _frontmatter_input(**overrides) -> MomentFrontmatterInput:
    defaults = dict(
        moment_id=MOMENT_ID,
        entry_id=None,
        journal=None,
        title=None,
        occurred_at=OCCURRED,
        occurred_date=OCCURRED.date(),
        timezone="UTC",
        primary_mood=None,
        created_at=TS,
        updated_at=TS,
    )
    defaults.update(overrides)
    return MomentFrontmatterInput(**defaults)


def test_untitled_heading_matches_format_day_long_shape():
    # Friday, 11 September 2026 -- weekday, day, month, year (EntryHeader.tsx's formatDayLong)
    assert format_untitled_heading(OCCURRED) == "Friday, 11 September 2026"


def test_note_with_title_uses_title_as_h1():
    note = build_moment_note(
        MomentNoteInput(
            frontmatter=_frontmatter_input(title="Dinner with family"),
            title="Dinner with family",
            occurred_at=OCCURRED,
            body_markdown="We went out for dinner.",
        )
    )
    assert "\n# Dinner with family\n" in f"\n{note}"
    assert "We went out for dinner." in note
    assert note.rstrip("\n").endswith(MANAGED_FILE_COMMENT)


def test_untitled_note_uses_date_as_h1():
    note = build_moment_note(
        MomentNoteInput(
            frontmatter=_frontmatter_input(title=None),
            title=None,
            occurred_at=OCCURRED,
            body_markdown="",
        )
    )
    assert "# Friday, 11 September 2026" in note
    assert "Untitled" not in note


def test_marker_only_moment_has_no_media_section():
    note = build_moment_note(
        MomentNoteInput(
            frontmatter=_frontmatter_input(),
            title=None,
            occurred_at=OCCURRED,
            body_markdown="",
        )
    )
    assert "## Media" not in note


def test_media_not_embedded_in_delta_appears_in_trailing_section():
    note = build_moment_note(
        MomentNoteInput(
            frontmatter=_frontmatter_input(title="Trip", media_count=2),
            title="Trip",
            occurred_at=OCCURRED,
            body_markdown=f"![[Media/{MOMENT_ID}/IMG_1.jpg]]",
            embedded_media_ids=frozenset({"media-1"}),
            all_media=(
                TrailingMediaEntry("media-1", vault_path=f"Media/{MOMENT_ID}/IMG_1.jpg"),
                TrailingMediaEntry("media-2", vault_path=f"Media/{MOMENT_ID}/IMG_2.jpg"),
            ),
        )
    )
    assert "## Media" in note
    assert f"![[Media/{MOMENT_ID}/IMG_2.jpg]]" in note
    # The already-embedded media must not be duplicated in the trailing section.
    assert note.count(f"Media/{MOMENT_ID}/IMG_1.jpg") == 1


def test_all_media_embedded_omits_trailing_section():
    note = build_moment_note(
        MomentNoteInput(
            frontmatter=_frontmatter_input(title="Trip"),
            title="Trip",
            occurred_at=OCCURRED,
            body_markdown=f"![[Media/{MOMENT_ID}/IMG_1.jpg]]",
            embedded_media_ids=frozenset({"media-1"}),
            all_media=(TrailingMediaEntry("media-1", vault_path=f"Media/{MOMENT_ID}/IMG_1.jpg"),),
        )
    )
    assert "## Media" not in note


def test_immich_link_only_media_renders_as_honest_non_embed_line():
    note = build_moment_note(
        MomentNoteInput(
            frontmatter=_frontmatter_input(title="Trip"),
            title="Trip",
            occurred_at=OCCURRED,
            all_media=(
                TrailingMediaEntry(
                    "media-1", unavailable_label="beach.jpg (Immich original not included)"
                ),
            ),
        )
    )
    assert "## Media" in note
    assert "- beach.jpg (Immich original not included)" in note
    assert "![[" not in note


def test_title_is_escaped_for_markdown_significant_characters():
    note = build_moment_note(
        MomentNoteInput(
            frontmatter=_frontmatter_input(title="A * B"),
            title="A * B",
            occurred_at=OCCURRED,
        )
    )
    assert "# A \\* B" in note


def test_note_ends_with_single_trailing_newline():
    note = build_moment_note(
        MomentNoteInput(frontmatter=_frontmatter_input(), title=None, occurred_at=OCCURRED)
    )
    assert note.endswith("-->\n")
    assert not note.endswith("-->\n\n")


def test_multi_line_title_is_one_literal_heading():
    note = build_moment_note(
        MomentNoteInput(
            frontmatter=_frontmatter_input(title="first\n# second #"),
            title="first\n# second #",
            occurred_at=OCCURRED,
        )
    )
    assert "\n# first \\# second \\#\n" in note
    assert "\n# second" not in note


def test_unavailable_media_label_is_literal_text():
    note = build_moment_note(
        MomentNoteInput(
            frontmatter=_frontmatter_input(),
            title=None,
            occurred_at=OCCURRED,
            all_media=(TrailingMediaEntry("media-1", unavailable_label="_photo_.jpg\nsecond"),),
        )
    )
    assert "- \\_photo\\_.jpg second" in note
