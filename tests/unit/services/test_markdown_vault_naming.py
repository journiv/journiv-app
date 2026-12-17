from datetime import date, time
from uuid import UUID

from app.services.markdown_vault.naming import (
    MAX_FILENAME_LENGTH,
    MomentNamingInput,
    StubNamingInput,
    moment_basename,
    moment_folder,
    moment_path,
    rebase_moment_basename,
    rebase_moment_path,
    resolve_moment_paths,
    resolve_stub_paths,
    sanitize_stub_name,
    short_id,
    slugify,
)

MID = UUID("7fd82a91-4c1e-4f2a-9b83-1d0e5a6c7b21")
MID_2 = UUID("9f8e7d6c-5b4a-4c1e-9b83-1d0e5a6c7b21")


# --- slugify -----------------------------------------------------------

def test_slugify_basic():
    assert slugify("Dinner with family") == "dinner-with-family"


def test_slugify_strips_diacritics():
    assert slugify("Café résumé") == "cafe-resume"


def test_slugify_cjk_collapses_to_empty():
    # No latin alphanumerics survive; slug degrades to empty, not garbage.
    assert slugify("日記") == ""


def test_slugify_emoji_dropped():
    assert slugify("Great day 🎉🎉") == "great-day"


def test_slugify_collapses_runs_and_trims():
    assert slugify("  --Hello,,,  World!!--  ") == "hello-world"


def test_slugify_truncates_to_60_chars():
    long_title = "word " * 30  # far more than 60 chars once slugified
    slug = slugify(long_title)
    assert len(slug) <= 60
    assert not slug.endswith("-")


# --- short_id ------------------------------------------------------------

def test_short_id_is_12_hex_chars():
    assert short_id(MID) == "7fd82a914c1e"
    assert len(short_id(MID)) == 12


def test_short_id_extended_is_full_uuid_hex():
    assert short_id(MID, extended=True) == MID.hex
    assert len(short_id(MID, extended=True)) == 32


# --- moment_basename / moment_folder -------------------------------------

def test_moment_basename_with_title():
    name = moment_basename(
        occurred_date=date(2026, 9, 11),
        occurred_time=time(20, 42),
        title="Dinner with family",
        moment_id=MID,
    )
    assert name == "2026-09-11T2042--dinner-with-family--7fd82a914c1e.md"


def test_moment_basename_without_title():
    name = moment_basename(
        occurred_date=date(2026, 9, 11),
        occurred_time=time(15, 32),
        title=None,
        moment_id=MID,
    )
    assert name == "2026-09-11T1532--7fd82a914c1e.md"


def test_moment_folder_derives_from_occurred_date():
    assert moment_folder(date(2026, 9, 11)) == "Moments/2026/09"


def test_moment_path_combines_folder_and_basename():
    path = moment_path(
        occurred_date=date(2026, 9, 11),
        occurred_time=time(20, 42),
        title=None,
        moment_id=MID,
    )
    assert path == "Moments/2026/09/2026-09-11T2042--7fd82a914c1e.md"


def test_moment_basename_guards_windows_reserved_name():
    # A title that slugifies to a reserved basename shape is rare (the short
    # id always follows), but the prefix itself must never collide with one.
    name = moment_basename(
        occurred_date=date(2026, 1, 1),
        occurred_time=time(0, 0),
        title=None,
        moment_id=MID,
    )
    stem = name.rsplit(".", 1)[0]
    assert stem.split("--")[0].upper() not in {"CON", "PRN", "AUX", "NUL"}


def test_moment_basename_respects_length_budget():
    name = moment_basename(
        occurred_date=date(2026, 9, 11),
        occurred_time=time(20, 42),
        title="A very long title " * 10,
        moment_id=MID,
    )
    assert len(name) <= MAX_FILENAME_LENGTH
    assert name.endswith(f"--{short_id(MID)}.md")


# --- resolve_moment_paths collision rule ----------------------------------

def test_resolve_moment_paths_no_collision():
    inputs = [
        MomentNamingInput(MID, date(2026, 9, 11), time(20, 42), "Dinner"),
        MomentNamingInput(MID_2, date(2026, 9, 11), time(9, 0), "Breakfast"),
    ]
    resolved = resolve_moment_paths(inputs)
    assert resolved[MID] != resolved[MID_2]
    assert short_id(MID) in resolved[MID]
    assert short_id(MID_2) in resolved[MID_2]


# A genuine basename collision requires two Moment ids that share the same
# first-12-hex-char `short` (the 48-bit prefix) *and* the same date/time/slug
# — same date/time/title alone is not enough, since distinct UUIDs almost
# always differ in their first 12 hex characters too.
SAME_PREFIX_A = UUID("7fd82a91-4c1e-4f2a-9b83-1d0e5a6c7b21")
SAME_PREFIX_B = UUID("7fd82a91-4c1e-0000-0000-000000000000")


def test_resolve_moment_paths_basename_collision_is_deterministic():
    inputs = [
        MomentNamingInput(SAME_PREFIX_A, date(2026, 9, 11), time(20, 42), None),
        MomentNamingInput(SAME_PREFIX_B, date(2026, 9, 11), time(20, 42), None),
    ]
    resolved = resolve_moment_paths(inputs)
    assert resolved[SAME_PREFIX_A] != resolved[SAME_PREFIX_B]

    earlier, later = sorted([SAME_PREFIX_A, SAME_PREFIX_B], key=str)
    # The later id's short is fully extended; the earlier keeps the 12-hex form.
    assert resolved[later].endswith(f"{later.hex}.md")
    assert resolved[earlier].endswith(f"{short_id(earlier)}.md")


def test_resolve_moment_paths_basename_collision_is_order_independent():
    inputs_a = [
        MomentNamingInput(SAME_PREFIX_A, date(2026, 9, 11), time(20, 42), None),
        MomentNamingInput(SAME_PREFIX_B, date(2026, 9, 11), time(20, 42), None),
    ]
    inputs_b = list(reversed(inputs_a))
    assert resolve_moment_paths(inputs_a) == resolve_moment_paths(inputs_b)


def test_resolve_moment_paths_is_order_independent():
    inputs_a = [
        MomentNamingInput(MID, date(2026, 9, 11), time(20, 42), "Dinner"),
        MomentNamingInput(MID_2, date(2026, 9, 11), time(9, 0), "Breakfast"),
    ]
    inputs_b = list(reversed(inputs_a))
    assert resolve_moment_paths(inputs_a) == resolve_moment_paths(inputs_b)


# --- stub naming -----------------------------------------------------------

def test_sanitize_stub_name_preserves_case_and_spaces():
    assert sanitize_stub_name("Alice Smith") == "Alice Smith"


def test_sanitize_stub_name_strips_illegal_characters():
    assert sanitize_stub_name("A/B:C") == "ABC"


def test_sanitize_stub_name_strips_diacritics():
    assert sanitize_stub_name("José") == "Jose"


def test_resolve_stub_paths_no_collision():
    entities = [StubNamingInput(MID, "Alice"), StubNamingInput(MID_2, "Bob")]
    resolved = resolve_stub_paths(entities, folder="People")
    assert resolved[MID] == "People/Alice.md"
    assert resolved[MID_2] == "People/Bob.md"


def test_resolve_stub_paths_collision_suffixes_every_member():
    entities = [StubNamingInput(MID, "Alice"), StubNamingInput(MID_2, "Alice")]
    resolved = resolve_stub_paths(entities, folder="People")
    assert resolved[MID] == f"People/Alice--{short_id(MID)}.md"
    assert resolved[MID_2] == f"People/Alice--{short_id(MID_2)}.md"
    assert resolved[MID] != resolved[MID_2]


def test_resolve_stub_paths_collision_is_order_independent():
    a = [StubNamingInput(MID, "Alice"), StubNamingInput(MID_2, "Alice")]
    b = list(reversed(a))
    assert resolve_stub_paths(a, folder="People") == resolve_stub_paths(b, folder="People")


def test_resolve_stub_paths_new_collision_changes_only_colliding_entities():
    before = resolve_stub_paths([StubNamingInput(MID, "Alice")], folder="People")
    assert before[MID] == "People/Alice.md"

    after = resolve_stub_paths(
        [StubNamingInput(MID, "Alice"), StubNamingInput(MID_2, "Alice")],
        folder="People",
    )
    assert after[MID] != before[MID]


# --- rebase_moment_basename / rebase_moment_path (frozen slug on retitle) --

def test_rebase_keeps_slug_and_short_when_date_is_unchanged():
    old = "2026-09-11T2042--dinner-with-family--7fd82a914c1e.md"
    rebased = rebase_moment_basename(old, new_occurred_date=date(2026, 9, 11), new_occurred_time=time(20, 42))
    assert rebased == old


def test_rebase_updates_only_the_date_time_prefix():
    old = "2026-09-11T2042--dinner-with-family--7fd82a914c1e.md"
    rebased = rebase_moment_basename(old, new_occurred_date=date(2026, 10, 1), new_occurred_time=time(9, 15))
    assert rebased == "2026-10-01T0915--dinner-with-family--7fd82a914c1e.md"


def test_rebase_works_without_a_slug():
    old = "2026-09-11T2042--7fd82a914c1e.md"
    rebased = rebase_moment_basename(old, new_occurred_date=date(2026, 10, 1), new_occurred_time=time(9, 15))
    assert rebased == "2026-10-01T0915--7fd82a914c1e.md"


def test_rebase_moment_path_moves_the_folder_with_the_date():
    old_path = "Moments/2026/09/2026-09-11T2042--dinner-with-family--7fd82a914c1e.md"
    new_path = rebase_moment_path(old_path, new_occurred_date=date(2026, 10, 1), new_occurred_time=time(9, 15))
    assert new_path == "Moments/2026/10/2026-10-01T0915--dinner-with-family--7fd82a914c1e.md"


def test_rebase_moment_path_same_date_keeps_the_same_path_entirely():
    old_path = "Moments/2026/09/2026-09-11T2042--dinner-with-family--7fd82a914c1e.md"
    new_path = rebase_moment_path(old_path, new_occurred_date=date(2026, 9, 11), new_occurred_time=time(20, 42))
    assert new_path == old_path


def test_sanitize_stub_name_drops_wikilink_breaking_characters():
    assert sanitize_stub_name("Trip #2 [draft]^") == "Trip 2 draft"


def test_sanitize_stub_name_of_only_dots_is_untitled():
    assert sanitize_stub_name("...") == "Untitled"
    assert sanitize_stub_name(" . ") == "Untitled"


def test_stub_names_differing_only_by_case_both_get_suffixes():
    from app.services.markdown_vault.naming import StubNamingInput, resolve_stub_paths

    a, b = UUID("1" * 32), UUID("2" * 32)
    paths = resolve_stub_paths(
        [StubNamingInput(a, "Alice"), StubNamingInput(b, "alice")], folder="People"
    )
    assert paths == {a: "People/Alice--111111111111.md", b: "People/alice--222222222222.md"}


def test_suffixed_stub_name_never_takes_a_name_already_in_use():
    from app.services.markdown_vault.naming import StubNamingInput, resolve_stub_paths

    first = UUID("7fd82a914c1e" + "0" * 20)
    second, third = UUID("1" * 32), UUID("2" * 32)
    paths = resolve_stub_paths(
        [
            StubNamingInput(first, "José"),
            StubNamingInput(second, "Jose"),
            StubNamingInput(third, "Jose--7fd82a914c1e"),
        ],
        folder="People",
    )
    assert len(set(paths.values())) == 3
    assert paths[third] == "People/Jose--7fd82a914c1e.md"
    assert paths[first] == f"People/Jose--{first.hex}.md"


def test_long_stub_names_fit_the_filesystem_byte_limit():
    from app.services.markdown_vault.naming import StubNamingInput, resolve_stub_paths

    ids = [UUID("1" * 32), UUID("2" * 32)]
    paths = resolve_stub_paths(
        [StubNamingInput(entity_id, "記" * 100) for entity_id in ids], folder="Journals"
    )
    for path in paths.values():
        assert len(path.rsplit("/", 1)[1].encode("utf-8")) <= 255
    assert len(set(paths.values())) == 2
