from datetime import date, datetime, timedelta, timezone
from uuid import UUID

from app.services.markdown_vault.frontmatter import (
    GoalRef,
    MomentFrontmatterInput,
    WikilinkRef,
    build_moment_frontmatter,
    format_occurred_at,
    format_utc_timestamp,
    render_frontmatter,
    wikilink,
)

MOMENT_ID = UUID("7fd82a91-4c1e-4f2a-9b83-1d0e5a6c7b21")
ENTRY_ID = UUID("c8b29f01-0000-0000-0000-000000000000")
JOURNAL_ID = UUID("12da9c03-0000-0000-0000-000000000000")
CREATED = datetime(2026, 9, 11, 20, 45, 2, tzinfo=timezone.utc)
UPDATED = datetime(2026, 9, 11, 21, 1, 14, tzinfo=timezone.utc)
OCCURRED = datetime(2026, 9, 11, 20, 42, 31, tzinfo=timezone(timedelta(hours=-7)))


def _base_input(**overrides) -> MomentFrontmatterInput:
    defaults = dict(
        moment_id=MOMENT_ID,
        entry_id=None,
        journal=None,
        title=None,
        occurred_at=OCCURRED,
        occurred_date=date(2026, 9, 11),
        timezone="America/Los_Angeles",
        primary_mood=None,
        created_at=CREATED,
        updated_at=UPDATED,
    )
    defaults.update(overrides)
    return MomentFrontmatterInput(**defaults)


# --- omission rules ---------------------------------------------------------

def test_entryless_moment_omits_entry_journal_journal_id_and_draft():
    fm = build_moment_frontmatter(_base_input())
    assert "journiv_entry_id" not in fm
    assert "journiv_journal_id" not in fm
    assert "journal:" not in fm
    assert "draft:" not in fm
    assert "title:" not in fm
    assert "aliases:" not in fm


def test_moment_with_entry_includes_entry_and_journal_fields():
    journal_ref = WikilinkRef(entity_id=JOURNAL_ID, name="Personal", stub_path="Journals/Personal.md")
    fm = build_moment_frontmatter(
        _base_input(entry_id=ENTRY_ID, journal=journal_ref, is_draft=False, title="Dinner with family")
    )
    assert f"journiv_entry_id: {ENTRY_ID}" in fm
    assert f"journiv_journal_id: {JOURNAL_ID}" in fm
    assert 'journal: "[[Journals/Personal]]"' in fm
    assert "draft: false" in fm
    assert "title: Dinner with family" in fm
    assert "aliases:" in fm
    assert "  - Dinner with family" in fm


def test_untitled_moment_has_no_title_or_aliases_key():
    fm = build_moment_frontmatter(_base_input(title=None))
    assert "title:" not in fm
    assert "aliases:" not in fm


def test_no_value_is_ever_emitted_as_null():
    fm = build_moment_frontmatter(_base_input())
    assert "null" not in fm
    assert "None" not in fm


def test_empty_lists_are_omitted_entirely():
    fm = build_moment_frontmatter(_base_input())
    for key in ("moods", "activities", "people", "tags", "journiv_people_ids", "journiv_tag_ids", "goals"):
        assert f"{key}:" not in fm


def test_note_only_moment_kind_matches_entryless_shape():
    # A note-only Moment (Moment.note set, no Entry) is still entry-less at
    # the frontmatter layer — note text is a body concern, not frontmatter.
    fm = build_moment_frontmatter(_base_input(pinned=True, media_count=0))
    assert "journiv_entry_id" not in fm
    assert "pinned: true" in fm
    assert "media_count: 0" in fm


# --- wikilinks are always quoted --------------------------------------------

def test_wikilink_strips_md_extension():
    assert str(wikilink("People/Alice.md")) == "[[People/Alice]]"


def test_wikilink_renders_force_quoted():
    assert render_frontmatter([("journal", wikilink("Journals/Personal.md"))]) == (
        '---\njournal: "[[Journals/Personal]]"\n---\n'
    )


def test_people_and_tags_are_quoted_wikilinks_in_frontmatter():
    person = WikilinkRef(entity_id=UUID(int=1), name="Alice", stub_path="People/Alice.md")
    tag = WikilinkRef(entity_id=UUID(int=2), name="family", stub_path="Tags/family.md")
    fm = build_moment_frontmatter(_base_input(people=[person], tags=[tag]))
    assert '  - "[[People/Alice]]"' in fm
    assert '  - "[[Tags/family]]"' in fm


def test_parallel_id_lists_match_order_of_display_lists():
    p1 = WikilinkRef(entity_id=UUID(int=1), name="Alice", stub_path="People/Alice.md")
    p2 = WikilinkRef(entity_id=UUID(int=2), name="Bob", stub_path="People/Bob.md")
    fm = build_moment_frontmatter(_base_input(people=[p1, p2]))
    lines = fm.splitlines()

    def block(key):
        idx = lines.index(f"{key}:")
        out = []
        for line in lines[idx + 1:]:
            if not line.startswith("  - "):
                break
            out.append(line[len("  - "):])
        return out

    assert block("people") == ['"[[People/Alice]]"', '"[[People/Bob]]"']
    assert block("journiv_people_ids") == [str(p1.entity_id), str(p2.entity_id)]


# --- location fields (location = locationLabel precedence; location_name = raw name) ---

def test_location_and_location_name_are_independent_fields():
    fm = build_moment_frontmatter(
        _base_input(location_label="San Jose, California", location_name="Zuni Café")
    )
    assert "location: San Jose, California" in fm
    assert "location_name: Zuni Café" in fm


def test_location_name_omitted_when_no_named_place():
    fm = build_moment_frontmatter(_base_input(location_label="San Jose, California", location_name=None))
    assert "location: San Jose, California" in fm
    assert "location_name" not in fm


def test_no_location_data_omits_both_keys():
    fm = build_moment_frontmatter(_base_input())
    assert "location:" not in fm
    assert "location_name:" not in fm


# --- flat structure only: no key ever introduces nested YAML ----------------

def test_frontmatter_has_no_nested_mapping_indentation():
    journal_ref = WikilinkRef(entity_id=JOURNAL_ID, name="Personal", stub_path="Journals/Personal.md")
    person = WikilinkRef(entity_id=UUID(int=1), name="Alice", stub_path="People/Alice.md")
    fm = build_moment_frontmatter(
        _base_input(
            entry_id=ENTRY_ID,
            journal=journal_ref,
            title="Dinner",
            people=[person],
            goals=[GoalRef(goal_id=UUID(int=9), title="Write daily")],
        )
    )
    for line in fm.strip("\n").split("\n")[1:-1]:
        # Every line is either "key: value" at column 0, or a "  - item"
        # list entry at exactly 2-space indent — never deeper.
        assert line.startswith("  - ") or (": " in line or line.endswith(":"))
        if line.startswith("  "):
            assert line.startswith("  - "), f"unexpected nested indentation: {line!r}"


# --- timezone / timestamp rendering -----------------------------------------

def test_occurred_at_renders_in_the_moments_own_timezone():
    assert format_occurred_at(OCCURRED) == "2026-09-11T20:42:31-07:00"


def test_created_and_updated_at_render_as_utc_with_z_suffix():
    assert format_utc_timestamp(CREATED) == "2026-09-11T20:45:02Z"
    fm = build_moment_frontmatter(_base_input())
    assert "created_at: 2026-09-11T20:45:02Z" in fm
    assert "updated_at: 2026-09-11T21:01:14Z" in fm


def test_naive_timestamps_are_read_as_utc_whatever_the_server_zone(monkeypatch):
    import time
    monkeypatch.setenv("TZ", "America/Los_Angeles")
    time.tzset()
    try:
        naive = CREATED.astimezone(timezone.utc).replace(tzinfo=None)
        assert format_utc_timestamp(naive) == "2026-09-11T20:45:02Z"
    finally:
        monkeypatch.undo()
        time.tzset()


def test_timezone_field_is_the_iana_name():
    fm = build_moment_frontmatter(_base_input(timezone="America/Los_Angeles"))
    assert "timezone: America/Los_Angeles" in fm


# --- render_frontmatter scalar quoting rules --------------------------------

def test_plain_string_is_unquoted():
    assert render_frontmatter([("k", "hello")]) == "---\nk: hello\n---\n"


def test_string_with_colon_space_is_quoted():
    out = render_frontmatter([("k", "Note: something")])
    assert 'k: "Note: something"' in out


def test_string_that_looks_like_a_number_is_quoted():
    out = render_frontmatter([("k", "123")])
    assert 'k: "123"' in out


def test_body_hash_omitted_in_tier_1():
    fm = build_moment_frontmatter(_base_input(body_hash=None))
    assert "journiv_body_hash" not in fm


def test_body_hash_included_when_present():
    fm = build_moment_frontmatter(_base_input(body_hash="sha256:abcd"))
    assert "journiv_body_hash: sha256:abcd" in fm


def test_line_breaks_and_control_characters_round_trip_through_yaml():
    import yaml

    for value in ["First\nSecond", "a\n---\nb", "tab\there", "bell\x07", "sep\u2028x"]:
        block = render_frontmatter([("title", value)])
        body = block.strip().strip("-").strip()
        assert yaml.safe_load(body) == {"title": value}
