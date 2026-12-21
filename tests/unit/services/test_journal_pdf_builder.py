"""
JournalPDFBuilder / ExportService.create_pdf_export.

WeasyPrint's native libraries are not installable everywhere, so most tests
replace only the final `write_pdf` step (`PDFService.generate_journal_pdf`) and
assert on the document the builder hands it. `test_real_weasyprint_render`
exercises the real thing and skips where WeasyPrint cannot load.
"""
import uuid
import zipfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import pytest
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, create_engine

from app import models as _models  # noqa: F401
from app.core.config import settings
from app.models.base import BaseModel
from app.models.entry import Entry
from app.models.enums import ExportType, MediaType, MoodCategory, UploadStatus
from app.models.journal import Journal
from app.models.moment import Moment, MomentMedia
from app.models.moment_tag_link import MomentTagLink
from app.models.mood import Mood
from app.models.tag import Tag
from app.models.user import User
from app.services.export_service import ExportService
from app.services.pdf_export import JournalPDFBuilder, PDFExportError
from app.services.pdf_service import PDFService

BASE_DAY = datetime(2024, 3, 1, 12, 0, tzinfo=timezone.utc)


def _make_engine():
    return create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )


@pytest.fixture
def session():
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as db:
        yield db


@pytest.fixture
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    export_dir = tmp_path / "exports"
    media_root = tmp_path / "media"
    monkeypatch.setattr(settings, "export_dir", str(export_dir))
    monkeypatch.setattr(settings, "media_root", str(media_root))
    return export_dir, media_root


@pytest.fixture
def rendered(monkeypatch: pytest.MonkeyPatch) -> List[Dict[str, Any]]:
    """Stand in for WeasyPrint: record each document and write a placeholder PDF."""
    calls: List[Dict[str, Any]] = []

    def fake_generate_journal_pdf(self, *, output_path: Path, **kwargs: Any) -> int:
        calls.append(kwargs)
        output_path.write_bytes(b"%PDF-1.7 stub")
        return output_path.stat().st_size

    monkeypatch.setattr(PDFService, "generate_journal_pdf", fake_generate_journal_pdf)
    return calls


def _user(db: Session) -> User:
    user = User(email=f"pdf-{uuid.uuid4().hex}@example.com", password="password123", name="PDF User")
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def _entry(
    db: Session,
    user: User,
    journal: Journal,
    index: int,
    *,
    title: Optional[str] = None,
    text: Optional[str] = None,
    is_draft: bool = False,
    logged_at: Optional[datetime] = None,
    logged_timezone: str = "UTC",
) -> Entry:
    moment = Moment(
        user_id=user.id,
        logged_at_utc=logged_at or BASE_DAY + timedelta(days=index),
        logged_timezone=logged_timezone,
    )
    db.add(moment)
    db.commit()
    db.refresh(moment)
    entry = Entry(
        user_id=user.id,
        journal_id=journal.id,
        moment_id=moment.id,
        title=title if title is not None else f"Entry {index}",
        content_delta={"ops": [{"insert": f"{text or 'Body ' + str(index)}\n"}]},
        is_draft=is_draft,
    )
    db.add(entry)
    db.commit()
    db.refresh(entry)
    return entry


def _journal(db: Session, user: User, title: str, *, entries: int = 0, description: Optional[str] = None) -> Journal:
    journal = Journal(user_id=user.id, title=title, description=description)
    db.add(journal)
    db.commit()
    db.refresh(journal)
    for index in range(entries):
        _entry(db, user, journal, index)
    return journal


def _builder(db: Session, user: User, **kwargs: Any) -> JournalPDFBuilder:
    kwargs.setdefault("export_type", ExportType.FULL)
    return JournalPDFBuilder(db, user.id, **kwargs)


# --- content ------------------------------------------------------------------


def test_builds_cover_and_entries_oldest_first(session, env, rendered, tmp_path):
    user = _user(session)
    journal = _journal(session, user, "Travel", entries=0, description="Trips abroad")
    # Inserted newest first: order must come from logged_at_utc, not insertion.
    _entry(session, user, journal, 2, title="Third")
    _entry(session, user, journal, 0, title="First")
    _entry(session, user, journal, 1, title="Second")
    work = tmp_path / "work"
    work.mkdir()

    pdfs = _builder(session, user).build(work)

    assert [p.title for p in pdfs] == ["Travel"]
    assert pdfs[0].path.read_bytes().startswith(b"%PDF")
    doc = rendered[0]
    assert doc["title"] == "Travel"
    assert doc["description"] == "Trips abroad"
    assert [e["title"] for e in doc["entries"]] == ["First", "Second", "Third"]
    assert doc["date_range"] == "March 2024"
    assert "Body 0" in doc["entries"][0]["content_html"]
    assert doc["entries"][0]["date"] == "March 01, 2024"


def test_date_range_spans_months(session, env, rendered, tmp_path):
    user = _user(session)
    journal = _journal(session, user, "Long")
    _entry(session, user, journal, 0, logged_at=datetime(2019, 3, 5, tzinfo=timezone.utc))
    _entry(session, user, journal, 1, logged_at=datetime(2026, 9, 14, tzinfo=timezone.utc))
    _builder(session, user).build(tmp_path)
    assert rendered[0]["date_range"] == "March 2019 – September 2026"


def test_date_range_filters_entries_inclusively_by_logged_date_tz(session, env, rendered, tmp_path):
    user = _user(session)
    journal = _journal(session, user, "Tz Range")
    _entry(session, user, journal, 0, title="Before", logged_at=datetime(2024, 3, 1, 12, 0, tzinfo=timezone.utc))
    # 2024-03-04 23:00 UTC is 2024-03-05 08:00 in Asia/Tokyo -> included.
    _entry(
        session,
        user,
        journal,
        1,
        title="Tokyo start",
        logged_at=datetime(2024, 3, 4, 23, 0, tzinfo=timezone.utc),
        logged_timezone="Asia/Tokyo",
    )
    _entry(session, user, journal, 2, title="Start UTC", logged_at=datetime(2024, 3, 5, 12, 0, tzinfo=timezone.utc))
    # 2024-03-11 02:00 UTC is 2024-03-10 19:00 in America/Los_Angeles (PDT) -> included.
    _entry(
        session,
        user,
        journal,
        3,
        title="LA end",
        logged_at=datetime(2024, 3, 11, 2, 0, tzinfo=timezone.utc),
        logged_timezone="America/Los_Angeles",
    )
    _entry(session, user, journal, 4, title="After", logged_at=datetime(2024, 3, 15, 12, 0, tzinfo=timezone.utc))

    _builder(
        session,
        user,
        start_date=date(2024, 3, 5),
        end_date=date(2024, 3, 10),
    ).build(tmp_path)

    doc = rendered[0]
    assert [e["title"] for e in doc["entries"]] == ["Tokyo start", "Start UTC", "LA end"]
    assert doc["date_range"] == "March 05, 2024 – March 10, 2024"


def test_date_range_open_ended_and_single_day_cover_labels(session, env, rendered, tmp_path):
    user = _user(session)
    journal = _journal(session, user, "Bounds")
    _entry(session, user, journal, 0, title="Early", logged_at=datetime(2024, 3, 1, 12, 0, tzinfo=timezone.utc))
    _entry(session, user, journal, 1, title="Middle", logged_at=datetime(2024, 3, 5, 12, 0, tzinfo=timezone.utc))
    _entry(session, user, journal, 2, title="Late", logged_at=datetime(2024, 3, 10, 12, 0, tzinfo=timezone.utc))

    _builder(session, user, start_date=date(2024, 3, 5)).build(tmp_path)
    assert [e["title"] for e in rendered[-1]["entries"]] == ["Middle", "Late"]
    assert rendered[-1]["date_range"] == "From March 05, 2024"

    _builder(session, user, end_date=date(2024, 3, 5)).build(tmp_path)
    assert [e["title"] for e in rendered[-1]["entries"]] == ["Early", "Middle"]
    assert rendered[-1]["date_range"] == "Through March 05, 2024"

    _builder(session, user, start_date=date(2024, 3, 5), end_date=date(2024, 3, 5)).build(tmp_path)
    assert [e["title"] for e in rendered[-1]["entries"]] == ["Middle"]
    assert rendered[-1]["date_range"] == "March 05, 2024"


def test_date_range_filters_entryless_moments_and_empty_range_fails_clearly(session, env, rendered, tmp_path):
    user = _user(session)
    _journal(session, user, "Diary", entries=1)  # 2024-03-01
    _entryless(session, user, note="Outside", day=0)  # 2024-03-01
    _entryless(session, user, note="Inside", day=4)  # 2024-03-05

    pdfs = _builder(
        session,
        user,
        include_entryless=True,
        start_date=date(2024, 3, 5),
        end_date=date(2024, 3, 6),
    ).build(tmp_path)
    assert [p.title for p in pdfs] == ["Moments without an entry"]
    assert [e["note"] for e in rendered[-1]["entries"]] == ["Inside"]
    assert rendered[-1]["date_range"] == "March 05, 2024 – March 06, 2024"

    with pytest.raises(PDFExportError, match="selected date range"):
        _builder(session, user, start_date=date(2025, 1, 1), end_date=date(2025, 1, 31)).build(tmp_path)


def test_date_range_rejects_inverted_range(session, env, rendered, tmp_path):
    user = _user(session)
    with pytest.raises(ValueError, match="start_date must be before or equal to end_date"):
        _builder(session, user, start_date=date(2024, 3, 10), end_date=date(2024, 3, 5))

    with pytest.raises(ValueError, match="start_date must be before or equal to end_date"):
        ExportService(session).create_export(
            user_id=user.id,
            export_type=ExportType.FULL,
            start_date=date(2024, 3, 10),
            end_date=date(2024, 3, 5),
        )


def test_date_range_keeps_journal_under_cap_and_matches_count_entries(session, env, rendered, tmp_path):
    user = _user(session)
    journal = _journal(session, user, "Big", entries=5)  # 2024-03-01 .. 2024-03-05
    # 2024-03-03 .. 2024-03-04 has only 2 entries, so it fits under cap=2.
    service = ExportService(session)
    assert (
        service.count_entries(
            user.id,
            ExportType.JOURNAL,
            [str(journal.id)],
            start_date=date(2024, 3, 3),
            end_date=date(2024, 3, 4),
        )
        == 2
    )
    builder = _builder(
        session,
        user,
        start_date=date(2024, 3, 3),
        end_date=date(2024, 3, 4),
        max_entries_per_journal=2,
    )
    pdfs = builder.build(tmp_path)
    assert [p.title for p in pdfs] == ["Big"]
    assert pdfs[0].entry_count == 2
    assert builder.warnings == []


def test_drafts_and_archived_journals_are_included(session, env, rendered, tmp_path):
    user = _user(session)
    journal = _journal(session, user, "Archive")
    journal.is_archived = True
    session.add(journal)
    session.commit()
    _entry(session, user, journal, 0, title="Draft one", is_draft=True)

    _builder(session, user).build(tmp_path)

    assert [e["title"] for e in rendered[0]["entries"]] == ["Draft one"]


def test_entry_metadata_carries_tags_and_location(session, env, rendered, tmp_path):
    user = _user(session)
    journal = _journal(session, user, "Meta")
    entry = _entry(session, user, journal, 0)
    moment = session.get(Moment, entry.moment_id)
    moment.location_json = {"name": "Lisbon"}
    session.add(moment)
    tag = Tag(user_id=user.id, name="holiday")
    session.add(tag)
    session.commit()
    session.refresh(tag)
    session.add(MomentTagLink(moment_id=moment.id, tag_id=tag.id))
    session.commit()

    _builder(session, user).build(tmp_path)

    only = rendered[0]["entries"][0]
    assert only["location"] == "Lisbon"
    assert only["tags"] == "holiday"


def test_only_selected_journals_are_exported(session, env, rendered, tmp_path):
    user = _user(session)
    keep = _journal(session, user, "Keep", entries=1)
    _journal(session, user, "Skip", entries=1)

    pdfs = _builder(
        session, user, export_type=ExportType.JOURNAL, journal_ids=[str(keep.id)]
    ).build(tmp_path)

    assert [p.title for p in pdfs] == ["Keep"]


def test_other_users_journals_are_never_exported(session, env, rendered, tmp_path):
    mine, theirs = _user(session), _user(session)
    _journal(session, mine, "Mine", entries=1)
    other = _journal(session, theirs, "Theirs", entries=1)

    # Naming another user's journal finds nothing to export rather than leaking it.
    with pytest.raises(PDFExportError):
        _builder(
            session, mine, export_type=ExportType.JOURNAL, journal_ids=[str(other.id)]
        ).build(tmp_path)
    assert rendered == []


# --- size cap -----------------------------------------------------------------


def test_over_cap_journal_is_skipped_with_a_warning_while_others_render(session, env, rendered, tmp_path):
    user = _user(session)
    _journal(session, user, "Small", entries=2)
    _journal(session, user, "Huge", entries=5)
    builder = _builder(session, user, max_entries_per_journal=3)

    pdfs = builder.build(tmp_path)

    assert [p.title for p in pdfs] == ["Small"]
    assert builder.stats["skipped_journal_count"] == 1
    assert builder.warnings == ["Skipped 'Huge': 5 entries exceeds the 3-entry PDF export limit"]


def test_journal_exactly_at_the_cap_still_renders(session, env, rendered, tmp_path):
    user = _user(session)
    _journal(session, user, "Edge", entries=3)
    builder = _builder(session, user, max_entries_per_journal=3)
    assert [p.title for p in builder.build(tmp_path)] == ["Edge"]
    assert builder.warnings == []


def test_single_journal_over_cap_fails_with_count_and_limit(session, env, rendered, tmp_path):
    user = _user(session)
    journal = _journal(session, user, "Huge", entries=5)
    builder = _builder(
        session, user, export_type=ExportType.JOURNAL, journal_ids=[str(journal.id)],
        max_entries_per_journal=3,
    )

    with pytest.raises(PDFExportError) as exc_info:
        builder.build(tmp_path)

    message = str(exc_info.value)
    assert "'Huge': 5 entries exceeds the 3-entry PDF export limit" in message
    assert rendered == []


def test_every_journal_over_cap_fails_rather_than_emitting_an_empty_zip(session, env, rendered, tmp_path):
    user = _user(session)
    _journal(session, user, "A", entries=4)
    _journal(session, user, "B", entries=5)
    with pytest.raises(PDFExportError) as exc_info:
        _builder(session, user, max_entries_per_journal=3).build(tmp_path)
    assert "'A': 4 entries" in str(exc_info.value)
    assert "'B': 5 entries" in str(exc_info.value)


def test_empty_journal_is_skipped_quietly(session, env, rendered, tmp_path):
    user = _user(session)
    _journal(session, user, "Empty")
    _journal(session, user, "Full", entries=1)
    builder = _builder(session, user)

    pdfs = builder.build(tmp_path)

    assert [p.title for p in pdfs] == ["Full"]
    assert builder.stats["empty_journal_count"] == 1
    assert builder.warnings == []  # nothing was lost, so nothing to warn about


def test_nothing_to_export_fails_clearly(session, env, rendered, tmp_path):
    user = _user(session)
    _journal(session, user, "Empty")
    with pytest.raises(PDFExportError, match="no entries to export"):
        _builder(session, user).build(tmp_path)


# --- entry-less Moments ---------------------------------------------------------


def _entryless(db: Session, user: User, *, note: Optional[str] = None, mood: Optional[Mood] = None, day: int = 0) -> Moment:
    moment = Moment(
        user_id=user.id,
        logged_at_utc=BASE_DAY + timedelta(days=day),
        logged_timezone="UTC",
        note=note,
        primary_mood_id=mood.id if mood else None,
    )
    db.add(moment)
    db.commit()
    db.refresh(moment)
    return moment


def test_entryless_moments_are_a_separate_pdf_in_full_scope_only_when_asked(session, env, rendered, tmp_path):
    user = _user(session)
    _journal(session, user, "Journal", entries=1)
    mood = Mood(user_id=user.id, name="Calm", category=MoodCategory.POSITIVE.value)
    session.add(mood)
    session.commit()
    session.refresh(mood)
    _entryless(session, user, note="Coffee with Sam", mood=mood)

    default = _builder(session, user).build(tmp_path)
    assert [p.title for p in default] == ["Journal"]

    builder = _builder(session, user, include_entryless=True)
    pdfs = builder.build(tmp_path)

    assert [p.title for p in pdfs] == ["Journal", "Moments without an entry"]
    card = rendered[-1]["entries"][0]
    assert card["title"] is None  # headed by its date in the template
    assert card["date"] == "March 01, 2024"
    assert card["note"] == "Coffee with Sam"
    assert card["mood"] == "Calm"
    assert card["content_html"] == ""
    assert builder.stats["moment_count"] == 1
    assert builder.stats["entry_count"] == 1  # the card is not counted as an entry


def test_entries_moments_are_not_in_the_entryless_pdf(session, env, rendered, tmp_path):
    user = _user(session)
    _journal(session, user, "Journal", entries=2)
    builder = _builder(session, user, include_entryless=True)
    pdfs = builder.build(tmp_path)
    assert [p.title for p in pdfs] == ["Journal"]


def test_entryless_is_ignored_when_choosing_specific_journals(session, env, rendered, tmp_path):
    user = _user(session)
    journal = _journal(session, user, "Journal", entries=1)
    _entryless(session, user, note="Orphan")
    pdfs = _builder(
        session, user, export_type=ExportType.JOURNAL, journal_ids=[str(journal.id)],
        include_entryless=True,
    ).build(tmp_path)
    assert [p.title for p in pdfs] == ["Journal"]


def test_entryless_over_cap_is_skipped_with_a_warning(session, env, rendered, tmp_path):
    user = _user(session)
    _journal(session, user, "Journal", entries=1)
    for day in range(4):
        _entryless(session, user, day=day)
    builder = _builder(session, user, include_entryless=True, max_entries_per_journal=3)
    pdfs = builder.build(tmp_path)
    assert [p.title for p in pdfs] == ["Journal"]
    assert builder.warnings == [
        "Skipped 'Moments without an entry': 4 entries exceeds the 3-entry PDF export limit"
    ]


# --- media --------------------------------------------------------------------


def _image(db: Session, moment_id: uuid.UUID, media_root: Path, name: str = "photo.jpg") -> MomentMedia:
    # Media lives in a folder named after its owner, as uploads store it.
    moment = db.get(Moment, moment_id)
    folder = f"{moment.user_id}/images"
    path = media_root / folder / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"\xff\xd8\xff")
    media = MomentMedia(
        moment_id=moment_id,
        media_type=MediaType.IMAGE,
        file_path=f"{folder}/{name}",
        file_size=3,
        original_filename=name,
        mime_type="image/jpeg",
        upload_status=UploadStatus.COMPLETED,
    )
    db.add(media)
    db.commit()
    db.refresh(media)
    return media


def test_media_is_attached_when_included_and_absent_when_not(session, env, rendered, tmp_path):
    _, media_root = env
    user = _user(session)
    journal = _journal(session, user, "Photos")
    entry = _entry(session, user, journal, 0)
    media = _image(session, entry.moment_id, media_root)
    entry.content_delta = {
        "ops": [{"insert": "Before\n"}, {"insert": {"image": str(media.id)}}, {"insert": "\n"}]
    }
    session.add(entry)
    session.commit()

    _builder(session, user, include_media=True).build(tmp_path)
    with_media = rendered[-1]["entries"][0]
    assert "<img" in with_media["content_html"]
    assert media_root.joinpath(str(user.id), "images", "photo.jpg").resolve().as_uri() in with_media["content_html"]

    _builder(session, user, include_media=False).build(tmp_path)
    without_media = rendered[-1]["entries"][0]
    assert "<img" not in without_media["content_html"]
    assert without_media["attachment_items"] == []


def test_uninlined_media_becomes_an_attachment(session, env, rendered, tmp_path):
    _, media_root = env
    user = _user(session)
    journal = _journal(session, user, "Photos")
    entry = _entry(session, user, journal, 0)
    _image(session, entry.moment_id, media_root)

    _builder(session, user).build(tmp_path)

    items = rendered[0]["entries"][0]["attachment_items"]
    assert [(i["kind"], i["label"]) for i in items] == [("image", "photo.jpg")]


# --- naming, progress ---------------------------------------------------------


def test_filename_stems_are_safe_and_unique(session, env, rendered, tmp_path):
    user = _user(session)
    _journal(session, user, "Work / Life: 2024", entries=1)
    _journal(session, user, "Work / Life: 2024", entries=1)
    _journal(session, user, "日記", entries=1)

    pdfs = _builder(session, user).build(tmp_path)

    stems = sorted(p.filename_stem for p in pdfs)
    assert stems == ["Work-Life-2024", "Work-Life-2024-2", "日記"]


def test_a_numbered_duplicate_never_takes_another_journals_name(session, env, rendered, tmp_path):
    user = _user(session)
    for title in ("Travel", "Travel", "travel-2"):
        _journal(session, user, title, entries=1)

    stems = [p.filename_stem.lower() for p in _builder(session, user).build(tmp_path)]

    assert len(set(stems)) == 3


def test_cover_date_is_in_the_users_timezone(session, env, rendered, tmp_path, monkeypatch):
    from datetime import datetime, timezone

    from app.models.user import UserSettings

    user = _user(session)
    session.add(UserSettings(user_id=user.id, time_zone="Pacific/Kiritimati"))  # UTC+14
    session.commit()
    _journal(session, user, "Days", entries=1)
    monkeypatch.setattr(
        "app.services.pdf_export.journal_pdf_builder.utc_now",
        lambda: datetime(2026, 12, 31, 12, 0, tzinfo=timezone.utc),
    )

    _builder(session, user).build(tmp_path)

    assert rendered[-1]["exported_on"] == "January 01, 2027"


def test_progress_reports_the_renderable_total(session, env, rendered, tmp_path):
    user = _user(session)
    _journal(session, user, "One", entries=2)
    _journal(session, user, "Two", entries=3)
    _journal(session, user, "Huge", entries=9)
    calls: List[tuple[int, int]] = []

    _builder(session, user, max_entries_per_journal=5).build(
        tmp_path, progress_callback=lambda done, total: calls.append((done, total))
    )

    assert calls[0] == (0, 5)  # the skipped journal is not part of the total
    assert calls[-1] == (5, 5)
    assert [done for done, _ in calls] == sorted(done for done, _ in calls)


def test_cancellation_stops_before_the_next_journal(session, env, rendered, tmp_path):
    from app.utils.import_export.cancellation import JobCancelledError

    user = _user(session)
    _journal(session, user, "One", entries=1)
    _journal(session, user, "Two", entries=1)
    seen = {"count": 0}

    def cancel_after_first_render() -> None:
        if len(rendered) >= 1:
            seen["count"] += 1
            raise JobCancelledError("cancelled")

    with pytest.raises(JobCancelledError):
        _builder(session, user).build(tmp_path, cancellation_check=cancel_after_first_render)
    assert len(rendered) == 1


# --- ExportService.create_pdf_export ----------------------------------------------


def test_single_journal_export_is_a_bare_pdf_with_a_friendly_download_name(session, env, rendered):
    export_dir, _ = env
    user = _user(session)
    journal = _journal(session, user, "My Journal", entries=2)

    path, size, stats = ExportService(session).create_pdf_export(
        user.id, ExportType.JOURNAL, journal_ids=[str(journal.id)]
    )

    assert path.suffix == ".pdf"
    assert path.parent == export_dir
    assert path.name.startswith(f"journiv_pdf_export_{user.id}_")
    assert size == path.stat().st_size
    assert stats["download_filename"] == "My-Journal.pdf"
    assert stats["pdf_count"] == 1
    assert stats["entry_count"] == 2
    # scratch space is gone
    assert [p.name for p in export_dir.iterdir()] == [path.name]


def test_several_journals_are_zipped_one_pdf_each(session, env, rendered):
    export_dir, _ = env
    user = _user(session)
    _journal(session, user, "Alpha", entries=1)
    _journal(session, user, "Beta", entries=1)

    path, _size, stats = ExportService(session).create_pdf_export(user.id, ExportType.FULL)

    assert path.suffix == ".zip"
    assert "download_filename" not in stats
    with zipfile.ZipFile(path) as zf:
        assert sorted(zf.namelist()) == ["Alpha.pdf", "Beta.pdf"]
        assert zf.read("Alpha.pdf").startswith(b"%PDF")
    assert [p.name for p in export_dir.iterdir()] == [path.name]


def test_failed_export_leaves_no_scratch_files(session, env, rendered):
    export_dir, _ = env
    user = _user(session)
    _journal(session, user, "Empty")

    with pytest.raises(PDFExportError):
        ExportService(session).create_pdf_export(user.id, ExportType.FULL)

    assert list(export_dir.iterdir()) == []


def test_cleanup_sweeps_old_pdf_exports_and_abandoned_work_dirs(session, env):
    import os
    import time

    export_dir, _ = env
    export_dir.mkdir(parents=True)
    old = time.time() - 30 * 86400
    stale = [
        export_dir / "journiv_pdf_export_u_1.pdf",
        export_dir / "journiv_pdf_export_u_1.zip",
        export_dir / "journiv_export_u_1.zip",
    ]
    for f in stale:
        f.write_bytes(b"x")
        os.utime(f, (old, old))
    work = export_dir / "journiv_pdf_work_abc"
    work.mkdir()
    (work / "0000.pdf").write_bytes(b"x")
    os.utime(work, (old, old))
    fresh = export_dir / "journiv_pdf_export_u_2.pdf"
    fresh.write_bytes(b"x")

    removed = ExportService(session).cleanup_old_exports()

    assert removed == 4
    assert [p.name for p in export_dir.iterdir()] == [fresh.name]


# --- real render --------------------------------------------------------------


def _weasyprint_loads() -> bool:
    try:
        import weasyprint  # noqa: F401
        return True
    except (ImportError, OSError):
        return False


@pytest.mark.skipif(not _weasyprint_loads(), reason="WeasyPrint native libraries unavailable")
def test_real_weasyprint_render(session, env, tmp_path):
    user = _user(session)
    _journal(session, user, "Real", entries=3, description="A real document")

    pdfs = _builder(session, user).build(tmp_path)

    data = pdfs[0].path.read_bytes()
    assert data.startswith(b"%PDF")
    assert data.rstrip().endswith(b"%%EOF")


@pytest.mark.skipif(not _weasyprint_loads(), reason="WeasyPrint native libraries unavailable")
def test_journal_template_starts_each_entry_on_its_own_page():
    from weasyprint import HTML

    html = PDFService().jinja_env.get_template("journal_pdf_export.html").render(
        title="Real",
        description="A real document",
        entries=[
            {"title": f"Entry {i}", "date": "March 01, 2024", "content_html": f"<p>Body {i}</p>",
             "attachment_items": []}
            for i in range(3)
        ],
        entry_count=3,
        date_range="March 2024",
        exported_on="September 19, 2026",
    )
    pages = HTML(string=html).render().pages
    assert len(pages) == 4  # cover + one short entry per page


# --- template ------------------------------------------------------------------


def _render_template(**overrides: Any) -> str:
    context: Dict[str, Any] = {
        "title": "Cover title",
        "description": None,
        "entries": [],
        "entry_count": 0,
        "date_range": None,
        "exported_on": "September 19, 2026",
        "kind": "entry",
    }
    context.update(overrides)
    return PDFService().jinja_env.get_template("journal_pdf_export.html").render(**context)


def test_template_cover_counts_entries_or_moments():
    assert "1 entry" in _render_template(entry_count=1)
    assert "2 entries" in _render_template(entry_count=2)
    assert "1 moment" in _render_template(entry_count=1, kind="moment")
    assert "3 moments" in _render_template(entry_count=3, kind="moment")


def test_template_heads_an_untitled_entry_with_its_date_without_repeating_it():
    html = _render_template(
        entry_count=1,
        entries=[{"title": None, "date": "March 03, 2024", "content_html": "<p>x</p>", "attachment_items": []}],
    )
    assert "<h1>March 03, 2024</h1>" in html
    assert "Date:" not in html
    assert "metadata-bare" in html  # nothing but the heading, so no divider


def test_template_escapes_user_text_but_trusts_rendered_content():
    html = _render_template(
        title="<script>alert(1)</script>",
        entry_count=1,
        entries=[{
            "title": "<img src=x onerror=alert(1)>",
            "date": "March 03, 2024",
            "location": "<b>here</b>",
            "content_html": "<p><strong>ok</strong></p>",
            "attachment_items": [],
        }],
    )
    assert "<script>alert(1)</script>" not in html
    assert "<img src=x" not in html
    assert "&lt;b&gt;here&lt;/b&gt;" in html
    assert "<p><strong>ok</strong></p>" in html


def test_entryless_pdf_over_several_chunks_lists_each_moment_once(session, env, rendered, tmp_path, monkeypatch):
    monkeypatch.setattr("app.services.pdf_export.journal_pdf_builder.ENTRY_CHUNK_SIZE", 2)
    user = _user(session)
    for day in range(5):
        _entryless(session, user, note=f"Moment {day}", day=day)

    _builder(session, user, include_entryless=True).build(tmp_path)

    notes = [card["note"] for card in rendered[-1]["entries"]]
    assert notes == [f"Moment {day}" for day in range(5)]



def _journal_entries(db: Session, journal: Journal) -> List[Entry]:
    from sqlmodel import select

    return list(db.exec(select(Entry).where(Entry.journal_id == journal.id)))


def test_deleting_a_rendered_entry_mid_export_skips_no_other(session, env, rendered, tmp_path, monkeypatch):
    monkeypatch.setattr("app.services.pdf_export.journal_pdf_builder.ENTRY_CHUNK_SIZE", 2)
    user = _user(session)
    journal = _journal(session, user, "Diary", entries=5)
    first = min(_journal_entries(session, journal), key=lambda entry: entry.title)
    calls = 0

    def delete_first_after_one_chunk() -> None:
        nonlocal calls
        calls += 1
        if calls == 3:  # before the second chunk
            session.delete(first)
            session.commit()

    builder = _builder(session, user)
    builder.build(tmp_path, cancellation_check=delete_first_after_one_chunk)

    assert [card["title"] for card in rendered[-1]["entries"]] == [f"Entry {i}" for i in range(5)]


def test_counts_report_the_entries_actually_rendered(session, env, rendered, tmp_path, monkeypatch):
    monkeypatch.setattr("app.services.pdf_export.journal_pdf_builder.ENTRY_CHUNK_SIZE", 2)
    user = _user(session)
    journal = _journal(session, user, "Diary", entries=5)
    last = max(_journal_entries(session, journal), key=lambda entry: entry.title)
    calls = 0

    def delete_last_after_one_chunk() -> None:
        nonlocal calls
        calls += 1
        if calls == 3:
            session.delete(last)
            session.commit()

    builder = _builder(session, user)
    pdfs = builder.build(tmp_path, cancellation_check=delete_last_after_one_chunk)

    assert len(rendered[-1]["entries"]) == 4
    assert pdfs[0].entry_count == 4
    assert builder.stats["entry_count"] == 4


def test_a_journal_that_grows_past_the_cap_mid_export_is_skipped(session, env, rendered, tmp_path):
    user = _user(session)
    journal = _journal(session, user, "Edge", entries=3)
    _journal(session, user, "Other", entries=1)
    added = False

    def add_entries_before_rendering() -> None:
        nonlocal added
        if not added:
            added = True
            for index in range(10, 13):
                _entry(session, user, journal, index)

    builder = _builder(session, user, max_entries_per_journal=3)
    pdfs = builder.build(tmp_path, cancellation_check=add_entries_before_rendering)

    assert [pdf.title for pdf in pdfs] == ["Other"]
    # The exact count, not the limit + 1 ids read to detect growth.
    assert builder.warnings == ["Skipped 'Edge': 6 entries exceeds the 3-entry PDF export limit"]
    assert builder.stats["skipped_journal_count"] == 1


def test_long_titles_fit_the_filesystem_byte_limit(session, env, rendered, tmp_path):
    user = _user(session)
    _journal(session, user, "記" * 100, entries=1)
    pdfs = _builder(session, user).build(tmp_path)
    assert len(f"{pdfs[0].filename_stem}-99.pdf".encode("utf-8")) <= 255


def test_two_exports_in_the_same_second_get_their_own_files(session, env, rendered):
    user = _user(session)
    journal = _journal(session, user, "Diary", entries=1)
    service = ExportService(session)

    first, _, _ = service.create_pdf_export(user.id, ExportType.JOURNAL, journal_ids=[str(journal.id)])
    second, _, _ = service.create_pdf_export(user.id, ExportType.JOURNAL, journal_ids=[str(journal.id)])

    assert first != second
    assert first.exists() and second.exists()


def test_a_failed_pdf_zip_is_removed(tmp_path):
    from app.utils.import_export.zip_handler import ZipHandler

    output = tmp_path / "out.zip"
    present = tmp_path / "a.pdf"
    present.write_bytes(b"%PDF")
    with pytest.raises(IOError):
        ZipHandler.create_files_zip(output, [("a.pdf", present), ("b.pdf", tmp_path / "missing.pdf")])
    assert not output.exists()


def test_an_imported_draft_with_null_ops_is_counted_as_empty():
    from app.services.pdf_service import _ops_count

    assert _ops_count({"ops": None}) == 0
    assert _ops_count({"ops": [{"insert": "a\n"}]}) == 1
    assert _ops_count(None) == 0
