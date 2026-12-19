import uuid
import zipfile
from pathlib import Path

import pytest
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, create_engine

from app import models as _models  # noqa: F401
from app.core.config import settings
from app.models.base import BaseModel
from app.models.enums import ExportFormat, ExportType, JobStatus
from app.models.export_job import ExportJob
from app.models.journal import Journal
from app.models.moment import Moment
from app.models.user import User
from app.tasks.export_tasks import process_export_job


def _make_engine():
    return create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )


def test_markdown_vault_export_job_completes_and_produces_a_readable_zip(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)

    with Session(engine) as db:
        user = User(email=f"vault-{uuid.uuid4().hex}@example.com", password="password123", name="Vault User")
        db.add(user)
        db.commit()
        db.refresh(user)

        journal = Journal(user_id=user.id, title="Personal")
        db.add(journal)
        db.add(Moment(user_id=user.id))  # a marker-only Moment is enough to exercise the pipeline
        db.commit()

        job = ExportJob(
            user_id=user.id,
            export_type=ExportType.FULL,
            export_format=ExportFormat.MARKDOWN_VAULT,
            include_media=False,
        )
        db.add(job)
        db.commit()
        job_id = str(job.id)

    monkeypatch.setattr("app.tasks.export_tasks.engine", engine)
    monkeypatch.setattr(settings, "export_dir", str(tmp_path))

    result = process_export_job.run(job_id)
    assert result["status"] == "completed"

    with Session(engine) as db:
        job = db.get(ExportJob, uuid.UUID(job_id))
        assert job.status == JobStatus.COMPLETED
        assert job.export_format == ExportFormat.MARKDOWN_VAULT
        assert job.file_path is not None
        assert job.result_data["moment_count"] == 1

    zip_path = Path(job.file_path)
    assert zip_path.exists()
    with zipfile.ZipFile(zip_path) as zf:
        names = zf.namelist()
        assert "README.md" in names
        assert "Journiv.base" in names
        assert "Journals/Personal.md" in names
        assert any(n.startswith("Moments/") for n in names)
