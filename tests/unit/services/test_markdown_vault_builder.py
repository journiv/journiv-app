import uuid
from datetime import date, datetime, timezone
from pathlib import Path

import pytest
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, create_engine

from app import models as _models  # noqa: F401
from app.core.config import settings
from app.models.activity import Activity
from app.models.base import BaseModel
from app.models.entry import Entry
from app.models.enums import (
    ExportType,
    GoalFrequency,
    GoalLogSource,
    GoalLogStatus,
    GoalType,
    MediaType,
    MoodCategory,
    UploadStatus,
)
from app.models.goal import Goal, GoalLog
from app.models.journal import Journal
from app.models.moment import Moment, MomentMedia, MomentMoodActivity
from app.models.moment_person_link import MomentPersonLink
from app.models.moment_tag_link import MomentTagLink
from app.models.mood import Mood
from app.models.person import Person
from app.models.prompt import Prompt
from app.models.tag import Tag
from app.models.user import User
from app.services.export_service import ExportService
from app.services.markdown_vault.builder import MarkdownVaultBuilder


@pytest.fixture(autouse=True)
def _media_root(tmp_path, monkeypatch):
    """A media folder of its own; fixture media files are written into it."""
    monkeypatch.setattr(settings, "media_root", str(tmp_path / "media"))


def _write_media_file(relative_path: str) -> None:
    path = Path(settings.media_root) / relative_path
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"\xff\xd8 test image")


def _make_engine():
    return create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )


def _create_user(session: Session) -> User:
    user = User(email=f"vault-{uuid.uuid4().hex}@example.com", password="password123", name="Vault User")
    session.add(user)
    session.commit()
    session.refresh(user)
    return user


def _build_fixture(session: Session):
    """
    One account with: a titled Moment with an entry (bold text, an inline
    image embed, a trailing un-embedded local media, an Immich link-only
    media), a person, a tag, a mood + activity, a goal log, a prompt; an
    untitled note-only Moment; and a marker-only Moment.
    """
    user = _create_user(session)

    journal = Journal(user_id=user.id, title="Personal")
    session.add(journal)
    session.commit()
    session.refresh(journal)

    person = Person(user_id=user.id, name="Alice", normalized_name="alice")
    tag = Tag(user_id=user.id, name="family")
    mood = Mood(user_id=user.id, name="Happy", category=MoodCategory.POSITIVE.value)
    activity = Activity(user_id=user.id, name="Dining")
    prompt = Prompt(user_id=user.id, text="What surprised you today?")
    session.add_all([person, tag, mood, activity, prompt])
    session.commit()
    for obj in (person, tag, mood, activity, prompt):
        session.refresh(obj)

    goal = Goal(user_id=user.id, title="Write daily", goal_type=GoalType.ACHIEVE, frequency=GoalFrequency.DAILY)
    session.add(goal)
    session.commit()
    session.refresh(goal)

    occurred = datetime(2026, 9, 11, 20, 42, 31, tzinfo=timezone.utc)
    moment_a = Moment(
        user_id=user.id,
        primary_mood_id=mood.id,
        prompt_id=prompt.id,
        logged_at_utc=occurred,
        logged_timezone="UTC",
        is_pinned=True,
    )
    session.add(moment_a)
    session.commit()
    session.refresh(moment_a)

    media_embedded = MomentMedia(
        moment_id=moment_a.id,
        media_type=MediaType.IMAGE,
        file_path=f"{user.id}/images/embedded.jpg",
        file_size=1000,
        original_filename="embedded.jpg",
        mime_type="image/jpeg",
        upload_status=UploadStatus.COMPLETED,
    )
    media_trailing = MomentMedia(
        moment_id=moment_a.id,
        media_type=MediaType.IMAGE,
        file_path=f"{user.id}/images/trailing.jpg",
        file_size=1000,
        original_filename="trailing.jpg",
        mime_type="image/jpeg",
        upload_status=UploadStatus.COMPLETED,
    )
    media_immich = MomentMedia(
        moment_id=moment_a.id,
        media_type=MediaType.IMAGE,
        original_filename="beach.jpg",
        mime_type="image/jpeg",
        upload_status=UploadStatus.COMPLETED,
        external_provider="immich",
        external_asset_id="asset-1",
    )
    session.add_all([media_embedded, media_trailing, media_immich])
    session.commit()
    _write_media_file(f"{user.id}/images/embedded.jpg")
    _write_media_file(f"{user.id}/images/trailing.jpg")
    for m in (media_embedded, media_trailing, media_immich):
        session.refresh(m)

    entry = Entry(
        moment_id=moment_a.id,
        journal_id=journal.id,
        user_id=user.id,
        title="Dinner with family",
        content_delta={
            "ops": [
                {"insert": "We had "},
                {"insert": "dinner", "attributes": {"bold": True}},
                {"insert": " tonight.\n"},
                {"insert": {"image": str(media_embedded.id)}},
                {"insert": "\n"},
            ]
        },
    )
    session.add(entry)
    session.add(MomentPersonLink(moment_id=moment_a.id, person_id=person.id))
    session.add(MomentTagLink(moment_id=moment_a.id, tag_id=tag.id))
    session.add(MomentMoodActivity(moment_id=moment_a.id, activity_id=activity.id))
    session.add(
        GoalLog(
            goal_id=goal.id,
            user_id=user.id,
            logged_date=date(2026, 9, 11),
            period_start=date(2026, 9, 11),
            period_end=date(2026, 9, 11),
            status=GoalLogStatus.SUCCESS,
            source=GoalLogSource.AUTO,
            moment_id=moment_a.id,
        )
    )
    session.commit()

    moment_b = Moment(
        user_id=user.id,
        logged_at_utc=datetime(2026, 9, 10, 8, 0, tzinfo=timezone.utc),
        logged_timezone="UTC",
        note="A quiet morning.",
    )
    session.add(moment_b)

    moment_c = Moment(
        user_id=user.id,
        logged_at_utc=datetime(2026, 9, 9, 12, 0, tzinfo=timezone.utc),
        logged_timezone="UTC",
    )
    session.add(moment_c)
    session.commit()
    session.refresh(moment_b)
    session.refresh(moment_c)

    return {
        "user": user,
        "journal": journal,
        "moment_a": moment_a,
        "moment_b": moment_b,
        "moment_c": moment_c,
        "media_embedded": media_embedded,
        "media_trailing": media_trailing,
        "media_immich": media_immich,
    }


def _entries_by_path(entries):
    return {e.path: e for e in entries}


def test_builder_emits_readme_base_stubs_and_notes_for_every_moment_kind():
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        service = ExportService(session)
        builder = MarkdownVaultBuilder(
            service, fixture["user"].id, export_type=ExportType.FULL, include_media=True
        )
        entries = list(builder.build())

    by_path = _entries_by_path(entries)
    assert "README.md" in by_path
    assert "Journiv.base" in by_path
    assert "People/Alice.md" in by_path
    assert "Tags/family.md" in by_path
    assert "Journals/Personal.md" in by_path
    assert builder.stats["note_count"] == 3
    assert builder.stats["stub_count"] == 3  # 1 person + 1 tag + 1 journal


def test_titled_moment_note_has_frontmatter_inline_embed_and_trailing_media():
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        service = ExportService(session)
        builder = MarkdownVaultBuilder(
            service, fixture["user"].id, export_type=ExportType.FULL, include_media=True
        )
        entries = list(builder.build())
    by_path = _entries_by_path(entries)

    moment_note_path = next(p for p in by_path if p.startswith("Moments/2026/09/2026-09-11"))
    note = by_path[moment_note_path].content

    assert "title: Dinner with family" in note
    assert 'journal: "[[Journals/Personal]]"' in note
    assert 'people:\n  - "[[People/Alice]]"' in note
    assert 'tags:\n  - "[[Tags/family]]"' in note
    assert "mood: Happy" in note
    assert "activities:\n  - Dining" in note
    assert "goals:\n  - Write daily" in note
    assert "prompt: What surprised you today?" in note
    assert "pinned: true" in note

    # Inline embed rendered in the body.
    embedded_path = f"Media/{fixture['moment_a'].id}/embedded.jpg"
    assert f"![[{embedded_path}]]" in note
    # Trailing, un-embedded local media appears under "## Media".
    trailing_path = f"Media/{fixture['moment_a'].id}/trailing.jpg"
    assert "## Media" in note
    assert f"![[{trailing_path}]]" in note
    # Immich link-only media is an honest non-embed line, not a broken embed.
    assert "beach.jpg (Immich original not included)" in note
    assert note.count("![[") == 2  # embedded + trailing only, not the Immich one

    # The actual media bytes are queued for the embedded and trailing files
    # (both need their bytes in the zip, embedded or not) but not for Immich.
    assert embedded_path in by_path
    assert trailing_path in by_path
    assert "beach.jpg" not in "".join(by_path.keys())


def test_untitled_note_only_moment_uses_date_heading_and_note_body():
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        service = ExportService(session)
        builder = MarkdownVaultBuilder(service, fixture["user"].id, export_type=ExportType.FULL)
        entries = list(builder.build())
    by_path = _entries_by_path(entries)

    moment_note_path = next(p for p in by_path if p.startswith("Moments/2026/09/2026-09-10"))
    note = by_path[moment_note_path].content
    assert "# Thursday, 10 September 2026" in note
    assert "A quiet morning." in note
    assert "title:" not in note


def test_marker_only_moment_has_minimal_frontmatter_and_no_media_section():
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        service = ExportService(session)
        builder = MarkdownVaultBuilder(service, fixture["user"].id, export_type=ExportType.FULL)
        entries = list(builder.build())
    by_path = _entries_by_path(entries)

    moment_note_path = next(p for p in by_path if p.startswith("Moments/2026/09/2026-09-09"))
    note = by_path[moment_note_path].content
    assert "## Media" not in note
    assert "journiv_entry_id" not in note


def test_include_media_false_produces_no_media_tree_and_no_broken_embeds():
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        service = ExportService(session)
        builder = MarkdownVaultBuilder(
            service, fixture["user"].id, export_type=ExportType.FULL, include_media=False
        )
        entries = list(builder.build())
    by_path = _entries_by_path(entries)

    assert not any(p.startswith("Media/") for p in by_path)
    moment_note_path = next(p for p in by_path if p.startswith("Moments/2026/09/2026-09-11"))
    note = by_path[moment_note_path].content
    assert "![[" not in note
    assert "## Media" not in note
    assert builder.warnings == []


def test_journal_scope_exports_only_that_journals_moments():
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        other_journal = Journal(user_id=fixture["user"].id, title="Other")
        session.add(other_journal)
        session.commit()

        service = ExportService(session)
        builder = MarkdownVaultBuilder(
            service,
            fixture["user"].id,
            export_type=ExportType.JOURNAL,
            journal_ids=[str(fixture["journal"].id)],
        )
        entries = list(builder.build())

    by_path = _entries_by_path(entries)
    moment_paths = [p for p in by_path if p.startswith("Moments/")]
    assert len(moment_paths) == 1  # only moment_a, which has an Entry in the chosen journal
    assert "Journals/Other.md" not in by_path


def test_disabling_stubs_and_extras_omits_them():
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        service = ExportService(session)
        builder = MarkdownVaultBuilder(
            service,
            fixture["user"].id,
            export_type=ExportType.FULL,
            generate_stubs=False,
            generate_base=False,
            generate_readme=False,
        )
        entries = list(builder.build())
    by_path = _entries_by_path(entries)

    assert "README.md" not in by_path
    assert "Journiv.base" not in by_path
    assert "People/Alice.md" not in by_path
    assert any(p.startswith("Moments/") for p in by_path)


def test_journal_scope_names_only_the_people_and_tags_it_uses():
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        user_id = fixture["user"].id
        session.add_all([
            Person(user_id=user_id, name="Bob", normalized_name="bob"),
            Tag(user_id=user_id, name="work"),
        ])
        session.commit()
        service = ExportService(session)
        journal_vault = _entries_by_path(MarkdownVaultBuilder(
            service, user_id, export_type=ExportType.JOURNAL, journal_ids=[str(fixture["journal"].id)],
        ).build())
        full_vault = _entries_by_path(
            MarkdownVaultBuilder(service, user_id, export_type=ExportType.FULL).build()
        )

    assert "People/Alice.md" in journal_vault and "Tags/family.md" in journal_vault
    assert "People/Bob.md" not in journal_vault and "Tags/work.md" not in journal_vault
    assert "People/Bob.md" in full_vault and "Tags/work.md" in full_vault


def test_media_paths_outside_the_owners_folder_are_left_out():
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        moment = fixture["moment_b"]
        other_user = _create_user(session)
        bad_paths = {
            "escape.jpg": "../../etc/escape.jpg",
            "theirs.jpg": f"{other_user.id}/images/theirs.jpg",
            "nofile.jpg": None,
            "gone.jpg": f"{fixture['user'].id}/images/gone.jpg",
        }
        for name, path in bad_paths.items():
            session.add(MomentMedia(
                moment_id=moment.id,
                media_type=MediaType.IMAGE,
                file_path=path,
                file_size=10,
                # Only an external link may have no file, and only a
                # non-Immich one reaches the local-file branch.
                external_provider=None if path else "other",
                external_asset_id=None if path else "asset-x",
                original_filename=name,
                mime_type="image/jpeg",
                upload_status=UploadStatus.COMPLETED,
            ))
        session.commit()
        service = ExportService(session)
        builder = MarkdownVaultBuilder(
            service, fixture["user"].id, export_type=ExportType.FULL, include_media=True
        )
        by_path = _entries_by_path(builder.build())

    media_paths = [p for p in by_path if p.startswith(f"Media/{moment.id}/")]
    assert media_paths == []
    left_out = [w for w in builder.warnings if str(moment.id) in w]
    assert len(left_out) == 4
    assert any("outside the media folder" in w for w in left_out)
    assert any("another user" in w for w in left_out)
    assert any("has no file" in w for w in left_out)
    assert any("missing from disk" in w for w in left_out)


def _write_media_bytes(relative_path: str, data: bytes) -> Path:
    path = Path(settings.media_root) / relative_path
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


def test_heic_image_with_display_copy_exports_webp_inline_and_trailing():
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        user = _create_user(session)
        journal = Journal(user_id=user.id, title="Personal")
        session.add(journal)
        session.commit()
        session.refresh(journal)

        moment = Moment(
            user_id=user.id,
            logged_at_utc=datetime(2026, 9, 12, 10, 0, tzinfo=timezone.utc),
            logged_timezone="UTC",
        )
        session.add(moment)
        session.commit()
        session.refresh(moment)

        heic_inline = MomentMedia(
            moment_id=moment.id,
            media_type=MediaType.IMAGE,
            file_path=f"{user.id}/images/inline.heic",
            display_path=f"{user.id}/images/inline_display.webp",
            file_size=100,
            original_filename="IMG_1234.HEIC",
            mime_type="image/heic",
            upload_status=UploadStatus.COMPLETED,
        )
        heic_trailing = MomentMedia(
            moment_id=moment.id,
            media_type=MediaType.IMAGE,
            file_path=f"{user.id}/images/trailing.heic",
            display_path=f"{user.id}/images/trailing_display.webp",
            file_size=100,
            original_filename="IMG_5678.HEIC",
            mime_type="image/heic",
            upload_status=UploadStatus.COMPLETED,
        )
        session.add_all([heic_inline, heic_trailing])
        session.commit()
        session.refresh(heic_inline)
        session.refresh(heic_trailing)

        _write_media_bytes(heic_inline.file_path, b"HEIC-INLINE-RAW")
        _write_media_bytes(heic_inline.display_path, b"RIFF\x10\x00\x00\x00WEBPVP8 INLINE")
        _write_media_bytes(heic_trailing.file_path, b"HEIC-TRAILING-RAW")
        _write_media_bytes(heic_trailing.display_path, b"RIFF\x12\x00\x00\x00WEBPVP8 TRAILING")

        entry = Entry(
            moment_id=moment.id,
            journal_id=journal.id,
            user_id=user.id,
            title="HEIC test",
            content_delta={
                "ops": [
                    {"insert": "Photo:\n"},
                    {"insert": {"image": str(heic_inline.id)}},
                    {"insert": "\n"},
                ]
            },
        )
        session.add(entry)
        session.commit()

        service = ExportService(session)
        builder = MarkdownVaultBuilder(service, user.id, export_type=ExportType.FULL, include_media=True)
        by_path = _entries_by_path(builder.build())

    note_path = next(p for p in by_path if p.startswith("Moments/2026/09/2026-09-12"))
    note = by_path[note_path].content
    inline_vault_path = f"Media/{moment.id}/IMG_1234.webp"
    trailing_vault_path = f"Media/{moment.id}/IMG_5678.webp"

    assert f"![[{inline_vault_path}]]" in note
    assert "## Media" in note
    assert f"![[{trailing_vault_path}]]" in note
    assert ".HEIC" not in note
    assert inline_vault_path in by_path
    assert trailing_vault_path in by_path
    assert by_path[inline_vault_path].source_path.read_bytes() == b"RIFF\x10\x00\x00\x00WEBPVP8 INLINE"
    assert by_path[trailing_vault_path].source_path.read_bytes() == b"RIFF\x12\x00\x00\x00WEBPVP8 TRAILING"


def test_heic_falls_back_to_original_when_display_path_is_absent_or_unsafe(tmp_path):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        user = _create_user(session)
        other_user = _create_user(session)
        moment = Moment(
            user_id=user.id,
            logged_at_utc=datetime(2026, 9, 13, 10, 0, tzinfo=timezone.utc),
            logged_timezone="UTC",
        )
        session.add(moment)
        session.commit()
        session.refresh(moment)

        outside_secret = tmp_path / "secret_display.webp"
        outside_secret.write_bytes(b"RIFF\x10\x00\x00\x00WEBPVP8 SECRET-OUTSIDE")
        other_user_display = _write_media_bytes(
            f"{other_user.id}/images/theirs_display.webp",
            b"RIFF\x10\x00\x00\x00WEBPVP8 OTHER-USER",
        )
        assert other_user_display.is_file()

        cases = [
            ("none.heic", None),
            ("missing.heic", f"{user.id}/images/missing_display.webp"),
            ("outside.heic", "../secret_display.webp"),
            ("other.heic", f"{other_user.id}/images/theirs_display.webp"),
        ]
        for orig_name, disp in cases:
            rel_orig = f"{user.id}/images/{orig_name}"
            _write_media_bytes(rel_orig, f"RAW-{orig_name}".encode("utf-8"))
            session.add(
                MomentMedia(
                    moment_id=moment.id,
                    media_type=MediaType.IMAGE,
                    file_path=rel_orig,
                    display_path=disp,
                    file_size=50,
                    original_filename=orig_name,
                    mime_type="image/heic",
                    upload_status=UploadStatus.COMPLETED,
                )
            )
        session.commit()

        service = ExportService(session)
        builder = MarkdownVaultBuilder(service, user.id, export_type=ExportType.FULL, include_media=True)
        by_path = _entries_by_path(builder.build())

    assert builder.warnings == []
    for orig_name, _ in cases:
        vault_path = f"Media/{moment.id}/{orig_name}"
        assert vault_path in by_path
        assert by_path[vault_path].source_path.read_bytes() == f"RAW-{orig_name}".encode("utf-8")


def test_heic_display_webp_colliding_with_existing_webp_emits_two_distinct_files():
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        user = _create_user(session)
        moment = Moment(
            user_id=user.id,
            logged_at_utc=datetime(2026, 9, 14, 10, 0, tzinfo=timezone.utc),
            logged_timezone="UTC",
        )
        session.add(moment)
        session.commit()
        session.refresh(moment)

        heic = MomentMedia(
            moment_id=moment.id,
            media_type=MediaType.IMAGE,
            file_path=f"{user.id}/images/a.heic",
            display_path=f"{user.id}/images/a_display.webp",
            file_size=50,
            original_filename="IMG_1234.HEIC",
            mime_type="image/heic",
            upload_status=UploadStatus.COMPLETED,
        )
        webp = MomentMedia(
            moment_id=moment.id,
            media_type=MediaType.IMAGE,
            file_path=f"{user.id}/images/b.webp",
            file_size=50,
            original_filename="IMG_1234.webp",
            mime_type="image/webp",
            upload_status=UploadStatus.COMPLETED,
        )
        session.add_all([heic, webp])
        session.commit()
        session.refresh(heic)
        session.refresh(webp)

        _write_media_bytes(heic.file_path, b"HEIC-BYTES")
        _write_media_bytes(heic.display_path, b"RIFF\x11\x00\x00\x00WEBPVP8 DISPLAY")
        _write_media_bytes(webp.file_path, b"ORIGINAL-WEBP")

        service = ExportService(session)
        builder = MarkdownVaultBuilder(service, user.id, export_type=ExportType.FULL, include_media=True)
        by_path = _entries_by_path(builder.build())

    heic_vault_path = f"Media/{moment.id}/IMG_1234--{heic.id.hex[:6]}.webp"
    webp_vault_path = f"Media/{moment.id}/IMG_1234--{webp.id.hex[:6]}.webp"
    assert heic_vault_path in by_path
    assert webp_vault_path in by_path
    assert by_path[heic_vault_path].source_path.read_bytes() == b"RIFF\x11\x00\x00\x00WEBPVP8 DISPLAY"
    assert by_path[webp_vault_path].source_path.read_bytes() == b"ORIGINAL-WEBP"

    note_path = next(p for p in by_path if p.startswith("Moments/2026/09/2026-09-14"))
    note = by_path[note_path].content
    assert f"![[{heic_vault_path}]]" in note
    assert f"![[{webp_vault_path}]]" in note


def test_non_image_media_ignores_display_path():
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        user = _create_user(session)
        moment = Moment(
            user_id=user.id,
            logged_at_utc=datetime(2026, 9, 15, 10, 0, tzinfo=timezone.utc),
            logged_timezone="UTC",
        )
        session.add(moment)
        session.commit()
        session.refresh(moment)

        clip = MomentMedia(
            moment_id=moment.id,
            media_type=MediaType.VIDEO,
            file_path=f"{user.id}/videos/clip.mp4",
            display_path=f"{user.id}/videos/clip_display.webp",
            file_size=50,
            original_filename="clip.mp4",
            mime_type="video/mp4",
            upload_status=UploadStatus.COMPLETED,
        )
        session.add(clip)
        session.commit()

        _write_media_bytes(clip.file_path, b"MP4-BYTES")
        _write_media_bytes(clip.display_path, b"RIFF\x10\x00\x00\x00WEBPVP8 PREVIEW")

        service = ExportService(session)
        builder = MarkdownVaultBuilder(service, user.id, export_type=ExportType.FULL, include_media=True)
        by_path = _entries_by_path(builder.build())

    vault_path = f"Media/{moment.id}/clip.mp4"
    assert vault_path in by_path
    assert by_path[vault_path].source_path.read_bytes() == b"MP4-BYTES"
    assert f"Media/{moment.id}/clip.webp" not in by_path


def test_heic_display_copy_extension_matches_actual_header_and_unknown_falls_back():
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        user = _create_user(session)
        moment = Moment(
            user_id=user.id,
            logged_at_utc=datetime(2026, 9, 16, 10, 0, tzinfo=timezone.utc),
            logged_timezone="UTC",
        )
        session.add(moment)
        session.commit()
        session.refresh(moment)

        jpeg_bytes = b"\xff\xd8\xff\xe0\x00\x10JFIF-IMMICH-PREVIEW"
        png_bytes = b"\x89PNG\r\n\x1a\nPNG-PREVIEW"
        bad_bytes = b"<html>not an image</html>"

        jpeg_media = MomentMedia(
            moment_id=moment.id,
            media_type=MediaType.IMAGE,
            file_path=f"{user.id}/images/immich.heic",
            display_path=f"{user.id}/images/immich_display.webp",
            file_size=50,
            original_filename="IMG_IMMICH.HEIC",
            mime_type="image/heic",
            upload_status=UploadStatus.COMPLETED,
        )
        png_media = MomentMedia(
            moment_id=moment.id,
            media_type=MediaType.IMAGE,
            file_path=f"{user.id}/images/pngdisp.heic",
            display_path=f"{user.id}/images/pngdisp_display.webp",
            file_size=50,
            original_filename="IMG_PNG.HEIC",
            mime_type="image/heic",
            upload_status=UploadStatus.COMPLETED,
        )
        bad_media = MomentMedia(
            moment_id=moment.id,
            media_type=MediaType.IMAGE,
            file_path=f"{user.id}/images/corrupt.heic",
            display_path=f"{user.id}/images/corrupt_display.webp",
            file_size=50,
            original_filename="IMG_BAD.HEIC",
            mime_type="image/heic",
            upload_status=UploadStatus.COMPLETED,
        )
        session.add_all([jpeg_media, png_media, bad_media])
        session.commit()

        _write_media_bytes(jpeg_media.file_path, b"RAW-HEIC-IMMICH")
        _write_media_bytes(jpeg_media.display_path, jpeg_bytes)
        _write_media_bytes(png_media.file_path, b"RAW-HEIC-PNG")
        _write_media_bytes(png_media.display_path, png_bytes)
        _write_media_bytes(bad_media.file_path, b"RAW-HEIC-BAD")
        _write_media_bytes(bad_media.display_path, bad_bytes)

        service = ExportService(session)
        builder = MarkdownVaultBuilder(service, user.id, export_type=ExportType.FULL, include_media=True)
        by_path = _entries_by_path(builder.build())

    jpg_path = f"Media/{moment.id}/IMG_IMMICH.jpg"
    png_path = f"Media/{moment.id}/IMG_PNG.png"
    bad_path = f"Media/{moment.id}/IMG_BAD.HEIC"
    assert jpg_path in by_path
    assert by_path[jpg_path].source_path.read_bytes() == jpeg_bytes
    assert f"Media/{moment.id}/IMG_IMMICH.webp" not in by_path
    assert png_path in by_path
    assert by_path[png_path].source_path.read_bytes() == png_bytes
    assert bad_path in by_path
    assert by_path[bad_path].source_path.read_bytes() == b"RAW-HEIC-BAD"
    assert f"Media/{moment.id}/IMG_BAD.webp" not in by_path
