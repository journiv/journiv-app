import json
from datetime import date, datetime, timezone
from uuid import UUID

from app.services.markdown_vault import fingerprint as fp
from app.services.markdown_vault.fingerprint import (
    EntityFingerprintRef,
    GoalLogFingerprintInput,
    MediaFingerprintInput,
    MomentFingerprintInput,
    compute_fingerprint,
    resolve_media_content_identity,
)

MID = UUID("7fd82a91-4c1e-4f2a-9b83-1d0e5a6c7b21")
PERSON_A = UUID(int=1)
PERSON_B = UUID(int=2)


def _base_input(**overrides) -> MomentFingerprintInput:
    defaults = dict(
        moment_id=MID,
        logged_at_utc=datetime(2026, 9, 11, 20, 42, 31, tzinfo=timezone.utc),
        logged_date_tz=date(2026, 9, 11),
        logged_timezone="UTC",
        note=None,
        primary_mood_id=None,
        prompt_id=None,
        is_pinned=False,
        media_count=0,
        latitude=None,
        longitude=None,
        location_json=None,
        weather_json=None,
        weather_summary=None,
    )
    defaults.update(overrides)
    return MomentFingerprintInput(**defaults)


# --- basic determinism -------------------------------------------------

def test_identical_input_yields_identical_fingerprint_on_repeated_runs():
    a = compute_fingerprint(_base_input())
    b = compute_fingerprint(_base_input())
    assert a == b


def test_fingerprint_has_sha256_prefix():
    assert compute_fingerprint(_base_input()).startswith("sha256:")


# --- the mistakes this design specifically catches ----------------------

def test_content_delta_change_changes_fingerprint():
    a = compute_fingerprint(_base_input(entry_id=UUID(int=9), entry_content_delta={"ops": [{"insert": "a\n"}]}))
    b = compute_fingerprint(_base_input(entry_id=UUID(int=9), entry_content_delta={"ops": [{"insert": "b\n"}]}))
    assert a != b


def test_media_row_change_changes_fingerprint_without_touching_count():
    media_a = MediaFingerprintInput(
        media_id=UUID(int=5), media_type="image", file_path="a.jpg", display_path=None,
        original_filename="a.jpg", mime_type="image/jpeg", alt_text=None, upload_status="completed",
        external_provider=None, external_asset_id=None, content_identity={"checksum": "aaa"},
    )
    media_b = MediaFingerprintInput(
        media_id=UUID(int=5), media_type="image", file_path="a.jpg", display_path=None,
        original_filename="a.jpg", mime_type="image/jpeg", alt_text=None, upload_status="completed",
        external_provider=None, external_asset_id=None, content_identity={"checksum": "bbb"},
    )
    a = compute_fingerprint(_base_input(media_count=1, media=(media_a,)))
    b = compute_fingerprint(_base_input(media_count=1, media=(media_b,)))
    assert a != b


def test_link_removal_changes_fingerprint():
    ref = EntityFingerprintRef(PERSON_A, "Alice", "People/Alice.md")
    a = compute_fingerprint(_base_input(people=(ref,)))
    b = compute_fingerprint(_base_input(people=()))
    assert a != b


def test_entity_rename_changes_fingerprint():
    before = EntityFingerprintRef(PERSON_A, "Alice", "People/Alice.md")
    after = EntityFingerprintRef(PERSON_A, "Alicia", "People/Alicia.md")
    a = compute_fingerprint(_base_input(people=(before,)))
    b = compute_fingerprint(_base_input(people=(after,)))
    assert a != b


def test_stub_collision_fan_out_changes_fingerprint_via_stub_path_alone():
    # The classic case a naive (id, name) fingerprint misses: Alice's own id
    # and name are unchanged, but a second "Alice" appearing moves her stub
    # path, and every Moment linking to her must re-render.
    before = EntityFingerprintRef(PERSON_A, "Alice", "People/Alice.md")
    after = EntityFingerprintRef(PERSON_A, "Alice", f"People/Alice--{PERSON_A.hex[:12]}.md")
    a = compute_fingerprint(_base_input(people=(before,)))
    b = compute_fingerprint(_base_input(people=(after,)))
    assert a != b


def test_goal_log_addition_changes_fingerprint():
    log = GoalLogFingerprintInput(UUID(int=3), UUID(int=4), "Write daily", count=1, status="success")
    a = compute_fingerprint(_base_input())
    b = compute_fingerprint(_base_input(goal_logs=(log,)))
    assert a != b


def test_config_generation_bump_invalidates_every_fingerprint():
    a = compute_fingerprint(_base_input(config_generation=0))
    b = compute_fingerprint(_base_input(config_generation=1))
    assert a != b


def test_renderer_version_bump_forces_rerender_with_no_data_change(monkeypatch):
    a = compute_fingerprint(_base_input())
    monkeypatch.setattr(fp, "RENDERER_VERSION", fp.RENDERER_VERSION + 1)
    b = compute_fingerprint(_base_input())
    assert a != b


def test_none_note_and_empty_string_note_are_distinguishable():
    a = compute_fingerprint(_base_input(note=None))
    b = compute_fingerprint(_base_input(note=""))
    assert a != b


# --- canonicalisation: order independence and cross-backend stability ----

def test_collection_order_does_not_affect_fingerprint():
    alice = EntityFingerprintRef(PERSON_A, "Alice", "People/Alice.md")
    bob = EntityFingerprintRef(PERSON_B, "Bob", "People/Bob.md")
    a = compute_fingerprint(_base_input(people=(alice, bob)))
    b = compute_fingerprint(_base_input(people=(bob, alice)))
    assert a == b


def test_media_order_does_not_affect_fingerprint():
    m1 = MediaFingerprintInput(
        UUID(int=1), "image", "a.jpg", None, "a.jpg", "image/jpeg", None, "completed", None, None,
        {"checksum": "aaa"},
    )
    m2 = MediaFingerprintInput(
        UUID(int=2), "image", "b.jpg", None, "b.jpg", "image/jpeg", None, "completed", None, None,
        {"checksum": "bbb"},
    )
    a = compute_fingerprint(_base_input(media=(m1, m2)))
    b = compute_fingerprint(_base_input(media=(m2, m1)))
    assert a == b


def test_content_delta_key_order_does_not_affect_fingerprint():
    # Simulates SQLite (preserves insertion order) vs Postgres JSONB
    # (normalises/reorders object keys) decoding the same logical Delta
    # into differently key-ordered Python dicts.
    delta_sqlite_order = {"ops": [{"insert": "hi\n", "attributes": {"bold": True}}]}
    delta_postgres_order = json.loads(
        json.dumps({"ops": [{"attributes": {"bold": True}, "insert": "hi\n"}]})
    )
    a = compute_fingerprint(_base_input(entry_id=UUID(int=1), entry_content_delta=delta_sqlite_order))
    b = compute_fingerprint(_base_input(entry_id=UUID(int=1), entry_content_delta=delta_postgres_order))
    assert a == b


def test_location_json_key_order_does_not_affect_fingerprint():
    loc_a = {"name": "Zuni Cafe", "locality": "San Jose"}
    loc_b = {"locality": "San Jose", "name": "Zuni Cafe"}
    a = compute_fingerprint(_base_input(location_json=loc_a))
    b = compute_fingerprint(_base_input(location_json=loc_b))
    assert a == b


def test_json_round_trip_through_each_backend_style_is_stable():
    # A JSON round trip (encode, decode) must not change the fingerprint,
    # simulating what happens when a value passes through either backend.
    original = {"ops": [{"insert": "text\n"}], "meta": {"z": 1, "a": 2}}
    round_tripped = json.loads(json.dumps(original))
    a = compute_fingerprint(_base_input(entry_id=UUID(int=1), entry_content_delta=original))
    b = compute_fingerprint(_base_input(entry_id=UUID(int=1), entry_content_delta=round_tripped))
    assert a == b


def test_delimiter_forging_in_a_name_does_not_collide_with_a_different_record():
    # A naive "|".join()-style fingerprint would let a value containing the
    # delimiter forge a different record with the same hash. JSON structuring
    # has no such delimiter to forge.
    tricky = EntityFingerprintRef(PERSON_A, "Alice|Bob", "People/Alice-Bob.md")
    normal = EntityFingerprintRef(PERSON_A, "Alice", "People/Alice.md")
    a = compute_fingerprint(_base_input(people=(tricky,)))
    b = compute_fingerprint(_base_input(people=(normal,)))
    assert a != b


# --- resolve_media_content_identity preference order ----------------------

def test_content_identity_prefers_checksum():
    identity = resolve_media_content_identity(
        checksum="abc123", source_stat=(1000, 999), external_asset_id="ext-1"
    )
    assert identity == {"checksum": "abc123"}


def test_content_identity_falls_back_to_source_stat_when_checksum_missing():
    identity = resolve_media_content_identity(checksum=None, source_stat=(1000, 999))
    assert identity == {"size": 1000, "mtime_ns": 999}


def test_content_identity_falls_back_to_external_asset_when_no_local_file():
    created = datetime(2026, 1, 1, tzinfo=timezone.utc)
    identity = resolve_media_content_identity(
        checksum=None, source_stat=None, external_asset_id="asset-1", external_created_at=created
    )
    assert identity == {"external_asset_id": "asset-1", "external_created_at": "2026-01-01T00:00:00.000000+00:00"}


def test_content_identity_none_when_nothing_available():
    assert resolve_media_content_identity(checksum=None) is None


def test_media_replacement_in_place_detected_via_checksum():
    same_path_old = MediaFingerprintInput(
        UUID(int=1), "image", "a.jpg", None, "a.jpg", "image/jpeg", None, "completed", None, None,
        resolve_media_content_identity(checksum="old-checksum"),
    )
    same_path_new = MediaFingerprintInput(
        UUID(int=1), "image", "a.jpg", None, "a.jpg", "image/jpeg", None, "completed", None, None,
        resolve_media_content_identity(checksum="new-checksum"),
    )
    a = compute_fingerprint(_base_input(media=(same_path_old,)))
    b = compute_fingerprint(_base_input(media=(same_path_new,)))
    assert a != b


def test_media_replacement_detected_via_stat_fallback_when_checksum_null():
    old = MediaFingerprintInput(
        UUID(int=1), "image", "a.jpg", None, "a.jpg", "image/jpeg", None, "completed", None, None,
        resolve_media_content_identity(checksum=None, source_stat=(1000, 111)),
    )
    new = MediaFingerprintInput(
        UUID(int=1), "image", "a.jpg", None, "a.jpg", "image/jpeg", None, "completed", None, None,
        resolve_media_content_identity(checksum=None, source_stat=(2000, 222)),
    )
    a = compute_fingerprint(_base_input(media=(old,)))
    b = compute_fingerprint(_base_input(media=(new,)))
    assert a != b
