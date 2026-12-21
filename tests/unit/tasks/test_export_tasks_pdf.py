"""process_export_job's PDF branch and the export endpoints that serve its files."""
import uuid
import zipfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, List

import pytest
from fastapi import HTTPException
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, create_engine

from app import models as _models  # noqa: F401
from app.api.v1.endpoints.export_data import (
    create_export,
    download_export,
    download_export_signed,
    get_export_status,
)
from app.core.config import settings
from app.core.signing import generate_export_signature
from app.core.time_utils import utc_now
from app.models.base import BaseModel
from app.models.entry import Entry
from app.models.enums import ExportFormat, ExportType, JobStatus
from app.models.export_job import ExportJob
from app.models.journal import Journal
from app.models.moment import Moment
from app.models.user import User
from app.schemas.dto import ExportJobCreateRequest
from app.services.pdf_service import PDFService
from app.tasks.export_tasks import process_export_job

BASE_DAY = datetime(2024, 3, 1, 12, 0, tzinfo=timezone.utc)


@pytest.fixture
def engine(monkeypatch: pytest.MonkeyPatch):
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    BaseModel.metadata.create_all(engine)
    monkeypatch.setattr("app.tasks.export_tasks.engine", engine)
    return engine


@pytest.fixture
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(settings, "export_dir", str(tmp_path / "exports"))
    monkeypatch.setattr(settings, "media_root", str(tmp_path / "media"))
    return tmp_path / "exports"


@pytest.fixture(autouse=True)
def stub_weasyprint(monkeypatch: pytest.MonkeyPatch) -> List[Dict[str, Any]]:
    """WeasyPrint's native libraries are not available everywhere; stub the write step."""
    calls: List[Dict[str, Any]] = []

    def fake(self, *, output_path: Path, **kwargs: Any) -> int:
        calls.append(kwargs)
        output_path.write_bytes(b"%PDF-1.7 stub")
        return output_path.stat().st_size

    monkeypatch.setattr(PDFService, "generate_journal_pdf", fake)
    return calls


def _seed(db: Session, journals: Dict[str, int]):
    user = User(email=f"pdf-{uuid.uuid4().hex}@example.com", password="password123", name="PDF User")
    db.add(user)
    db.commit()
    db.refresh(user)
    made = {}
    for title, entry_count in journals.items():
        journal = Journal(user_id=user.id, title=title)
        db.add(journal)
        db.commit()
        db.refresh(journal)
        made[title] = journal
        for index in range(entry_count):
            moment = Moment(
                user_id=user.id,
                logged_at_utc=BASE_DAY + timedelta(days=index),
                logged_timezone="UTC",
            )
            db.add(moment)
            db.commit()
            db.refresh(moment)
            db.add(
                Entry(
                    user_id=user.id,
                    journal_id=journal.id,
                    moment_id=moment.id,
                    title=f"{title} {index}",
                    content_delta={"ops": [{"insert": "text\n"}]},
                )
            )
            db.commit()
    return user, made


def _job(db: Session, user: User, **overrides: Any) -> str:
    job = ExportJob(
        user_id=user.id,
        export_type=overrides.pop("export_type", ExportType.FULL),
        export_format=ExportFormat.PDF,
        include_media=overrides.pop("include_media", False),
        **overrides,
    )
    db.add(job)
    db.commit()
    return str(job.id)


def test_single_journal_pdf_job_completes_with_a_bare_pdf(engine, env):
    with Session(engine) as db:
        user, journals = _seed(db, {"Diary": 2})
        job_id = _job(
            db, user, export_type=ExportType.JOURNAL, journal_ids=[str(journals["Diary"].id)]
        )

    result = process_export_job.run(job_id)
    assert result["status"] == "completed"

    with Session(engine) as db:
        job = db.get(ExportJob, uuid.UUID(job_id))
        assert job.status == JobStatus.COMPLETED
        assert job.progress == 100
        assert Path(job.file_path).suffix == ".pdf"
        assert job.result_data["download_filename"] == "Diary.pdf"
        assert job.result_data["entry_count"] == 2
        assert job.total_items == 2 and job.processed_items == 2
        assert not job.warnings


def test_several_journals_zip_and_an_oversized_one_makes_the_job_partial(engine, env, monkeypatch):
    monkeypatch.setattr(settings, "pdf_export_max_entries_per_journal", 2)
    with Session(engine) as db:
        user, _ = _seed(db, {"Small": 2, "Also small": 1, "Huge": 3})
        job_id = _job(db, user)

    result = process_export_job.run(job_id)
    assert result["status"] == "completed"

    with Session(engine) as db:
        job = db.get(ExportJob, uuid.UUID(job_id))
        assert job.status == JobStatus.PARTIAL
        assert job.warnings == ["Skipped 'Huge': 3 entries exceeds the 2-entry PDF export limit"]
        assert job.result_data["skipped_journal_count"] == 1
        # progress totals reflect what was actually rendered, not the skipped journal
        assert job.total_items == 3
        with zipfile.ZipFile(job.file_path) as zf:
            assert sorted(zf.namelist()) == ["Also-small.pdf", "Small.pdf"]


def test_single_oversized_journal_fails_the_job_with_a_clear_message(engine, env, monkeypatch):
    monkeypatch.setattr(settings, "pdf_export_max_entries_per_journal", 2)
    with Session(engine) as db:
        user, journals = _seed(db, {"Huge": 3})
        job_id = _job(
            db, user, export_type=ExportType.JOURNAL, journal_ids=[str(journals["Huge"].id)]
        )

    result = process_export_job.run(job_id)
    assert result["status"] == "failed"

    with Session(engine) as db:
        job = db.get(ExportJob, uuid.UUID(job_id))
        assert job.status == JobStatus.FAILED
        assert job.file_path is None
        assert "'Huge': 3 entries exceeds the 2-entry PDF export limit" in job.errors[0]
    assert list(env.iterdir()) == []  # no scratch or partial output left behind


def test_include_entryless_adds_a_moments_pdf(engine, env):
    with Session(engine) as db:
        user, _ = _seed(db, {"Diary": 1})
        db.add(Moment(user_id=user.id, logged_at_utc=BASE_DAY, logged_timezone="UTC", note="Lone"))
        db.commit()
        job_id = _job(db, user, include_entryless=True)

    process_export_job.run(job_id)

    with Session(engine) as db:
        job = db.get(ExportJob, uuid.UUID(job_id))
        assert job.status == JobStatus.COMPLETED
        assert job.result_data["moment_count"] == 1
        with zipfile.ZipFile(job.file_path) as zf:
            assert sorted(zf.namelist()) == ["Diary.pdf", "Moments-without-an-entry.pdf"]


# --- endpoints ----------------------------------------------------------------------


def _request():
    return SimpleNamespace(url_for=lambda name, **kw: f"http://test/{name}/{kw.get('job_id')}")


@pytest.mark.asyncio
async def test_create_export_accepts_pdf_and_reports_partial_as_downloadable(engine, env, monkeypatch):
    monkeypatch.setattr(settings, "pdf_export_max_entries_per_journal", 2)
    with Session(engine) as db:
        user, _ = _seed(db, {"Small": 1, "Huge": 3})

        created = await create_export(
            ExportJobCreateRequest(export_type=ExportType.FULL, export_format=ExportFormat.PDF),
            _request(),
            user,
            db,
        )
        assert created.export_format == ExportFormat.PDF
        assert created.include_entryless is False

        status = await get_export_status(uuid.UUID(created.id), _request(), user, db)
        assert status.status == JobStatus.PARTIAL
        assert status.download_url is not None
        assert status.warnings and "Huge" in status.warnings[0]


@pytest.mark.asyncio
async def test_pdf_date_range_job_filters_entries_and_persists_dates(engine, env, stub_weasyprint):
    with Session(engine) as db:
        user, journals = _seed(db, {"Diary": 5})  # 2024-03-01 .. 2024-03-05
        created = await create_export(
            ExportJobCreateRequest(
                export_type=ExportType.JOURNAL,
                export_format=ExportFormat.PDF,
                journal_ids=[str(journals["Diary"].id)],
                start_date=date(2024, 3, 2),
                end_date=date(2024, 3, 4),
            ),
            _request(),
            user,
            db,
        )
        assert created.start_date == date(2024, 3, 2)
        assert created.end_date == date(2024, 3, 4)

        status = await get_export_status(uuid.UUID(created.id), _request(), user, db)
        assert status.status == JobStatus.COMPLETED
        assert status.start_date == date(2024, 3, 2)
        assert status.end_date == date(2024, 3, 4)
        assert status.total_items == 3
        assert status.result_data["entry_count"] == 3
        assert stub_weasyprint[-1]["date_range"] == "March 02, 2024 – March 04, 2024"


@pytest.mark.asyncio
async def test_create_export_rejects_inverted_date_range(engine, env):
    with Session(engine) as db:
        user, _ = _seed(db, {"Diary": 1})
        with pytest.raises(HTTPException) as exc_info:
            await create_export(
                ExportJobCreateRequest(
                    export_type=ExportType.FULL,
                    export_format=ExportFormat.PDF,
                    start_date=date(2024, 3, 10),
                    end_date=date(2024, 3, 5),
                ),
                _request(),
                user,
                db,
            )
    assert exc_info.value.status_code == 400
    assert "before or equal" in str(exc_info.value.detail)


@pytest.mark.asyncio
async def test_create_export_rejects_date_range_for_non_pdf_format(engine, env):
    with Session(engine) as db:
        user, _ = _seed(db, {"Diary": 1})
        with pytest.raises(HTTPException) as exc_info:
            await create_export(
                ExportJobCreateRequest(
                    export_type=ExportType.FULL,
                    export_format=ExportFormat.JOURNIV,
                    start_date=date(2024, 3, 1),
                ),
                _request(),
                user,
                db,
            )
    assert exc_info.value.status_code == 400
    assert "PDF" in str(exc_info.value.detail)


@pytest.mark.asyncio
async def test_single_journal_pdf_downloads_as_application_pdf_with_the_journal_name(engine, env):
    with Session(engine) as db:
        user, journals = _seed(db, {"My Diary": 1})
        job_id = _job(
            db, user, export_type=ExportType.JOURNAL, journal_ids=[str(journals["My Diary"].id)]
        )
        process_export_job.run(job_id)

        response = await download_export(uuid.UUID(job_id), user, db)

    assert response.media_type == "application/pdf"
    assert 'filename="My-Diary.pdf"' in response.headers["content-disposition"]
    assert Path(response.path).suffix == ".pdf"


@pytest.mark.asyncio
async def test_multi_journal_export_downloads_as_a_zip(engine, env):
    with Session(engine) as db:
        user, _ = _seed(db, {"A": 1, "B": 1})
        job_id = _job(db, user)
        process_export_job.run(job_id)

        response = await download_export(uuid.UUID(job_id), user, db)

    assert response.media_type == "application/zip"
    assert response.headers["content-disposition"].startswith('attachment; filename="journiv_pdf_export_')


@pytest.mark.asyncio
async def test_signed_download_serves_a_partial_job(engine, env, monkeypatch):
    monkeypatch.setattr(settings, "pdf_export_max_entries_per_journal", 2)
    with Session(engine) as db:
        user, _ = _seed(db, {"Small": 1, "Huge": 3})
        job_id = _job(db, user)
        process_export_job.run(job_id)
        assert db.get(ExportJob, uuid.UUID(job_id)).status == JobStatus.PARTIAL

        exp = int(utc_now().timestamp()) + 300
        sig = generate_export_signature(
            job_id=job_id, user_id=str(user.id), expires_at=exp, secret=settings.secret_key
        )
        response = await download_export_signed(uuid.UUID(job_id), db, user.id, exp, sig)

    # One journal survived, so the file is a bare PDF named for it.
    assert response.media_type == "application/pdf"
    assert 'filename="Small.pdf"' in response.headers["content-disposition"]


@pytest.mark.asyncio
async def test_failed_job_is_still_not_downloadable(engine, env, monkeypatch):
    monkeypatch.setattr(settings, "pdf_export_max_entries_per_journal", 1)
    with Session(engine) as db:
        user, journals = _seed(db, {"Huge": 3})
        job_id = _job(db, user, export_type=ExportType.JOURNAL, journal_ids=[str(journals["Huge"].id)])
        process_export_job.run(job_id)

        with pytest.raises(HTTPException) as exc_info:
            await download_export(uuid.UUID(job_id), user, db)
    assert exc_info.value.status_code == 404


def test_an_unexpected_failure_stores_a_plain_message(engine, env, monkeypatch):
    def fail(*_args: Any, **_kwargs: Any) -> None:
        raise OSError("disk full at /srv/journiv/exports/secret")

    monkeypatch.setattr(PDFService, "generate_journal_pdf", fail)
    with Session(engine) as db:
        user, journals = _seed(db, {"Diary": 1})
        job_id = _job(db, user, export_type=ExportType.JOURNAL, journal_ids=[str(journals["Diary"].id)])

    assert process_export_job.run(job_id)["status"] == "failed"
    with Session(engine) as db:
        job = db.get(ExportJob, uuid.UUID(job_id))
        assert job.errors == ["The export failed. The server log has the details."]
