import os
import uuid
from datetime import datetime, timezone
from pathlib import Path

from sqlmodel import Session, col, select

from app.models.base import BaseModel
from app.models.enums import (
    ExportType,
    JobStatus,
    SyncDeletionMode,
    SyncEntityKind,
    SyncMediaMode,
    SyncRunMode,
    SyncRunTrigger,
    SyncSchedule,
    SyncTargetType,
)
from app.models.person import Person
from app.models.sync_run import SyncRun
from app.models.sync_target import SyncTarget
from app.models.sync_target_file import SyncTargetFile
from app.services.markdown_vault.reconcile import SyncEngine
from tests.unit.services.test_markdown_vault_builder import _build_fixture, _make_engine


def _make_target(fixture: dict, *, relative_path: str = "vault") -> SyncTarget:
    return SyncTarget(
        user_id=fixture["user"].id,
        type=SyncTargetType.FILESYSTEM,
        enabled=True,
        relative_path=relative_path,
        schedule=SyncSchedule.MANUAL,
        scope=ExportType.FULL,
        media_mode=SyncMediaMode.COPY,
        deletion_mode=SyncDeletionMode.DELETE,
    )


def _make_run(target: SyncTarget, *, mode: SyncRunMode = SyncRunMode.INCREMENTAL) -> SyncRun:
    return SyncRun(
        sync_target_id=target.id,
        user_id=target.user_id,
        status=JobStatus.PENDING,
        trigger=SyncRunTrigger.MANUAL,
        mode=mode,
    )


def _run_sync(session: Session, target: SyncTarget, sync_root: Path, *, mode=SyncRunMode.INCREMENTAL) -> SyncRun:
    session.add(target)
    session.commit()
    session.refresh(target)

    run = _make_run(target, mode=mode)
    session.add(run)
    session.commit()
    session.refresh(run)

    engine = SyncEngine(session, target, run, str(sync_root))
    engine.run_sync()
    session.refresh(run)
    session.refresh(target)
    return run


def test_initial_full_sync_writes_readme_base_stubs_and_notes(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()

        run = _run_sync(session, target, sync_root)

        assert run.status == JobStatus.COMPLETED
        vault = sync_root / "vault"
        assert (vault / "README.md").exists()
        assert (vault / "Journiv.base").exists()
        assert (vault / "People" / "Alice.md").exists()
        assert (vault / "Tags" / "family.md").exists()
        assert (vault / "Journals" / "Personal.md").exists()
        assert (vault / ".journiv" / "manifest.json").exists()
        assert run.notes_written == 3
        assert run.notes_skipped == 0

        tracked = session.execute(
            select(SyncTargetFile).where(col(SyncTargetFile.sync_target_id) == target.id)
        ).scalars().all()
        moment_rows = [r for r in tracked if r.entity_kind == SyncEntityKind.MOMENT]
        assert len(moment_rows) == 3


def test_second_run_with_no_changes_writes_nothing(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()

        _run_sync(session, target, sync_root)
        second_run = _run_sync(session, target, sync_root)

        assert second_run.status == JobStatus.COMPLETED
        assert second_run.notes_written == 0
        assert second_run.notes_skipped == 3


def test_entry_title_change_rewrites_only_that_note(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()

        _run_sync(session, target, sync_root)
        vault = sync_root / "vault"
        note_path_before = next(vault.glob("Moments/2026/09/2026-09-11*"))
        assert "dinner-with-family" in note_path_before.name

        entry = fixture["moment_a"].entry
        entry.title = "A brand new title"
        session.add(entry)
        session.commit()

        run = _run_sync(session, target, sync_root)
        assert run.notes_written == 1
        assert run.notes_skipped == 2

        note_path_after = next(vault.glob("Moments/2026/09/2026-09-11*"))
        # A retitle changes the note's content but never its filename — the
        # slug is frozen at first write (section 4.2).
        assert note_path_after == note_path_before
        assert "dinner-with-family" in note_path_after.name
        assert "A brand new title" in note_path_after.read_text()
        assert "title: A brand new title" in note_path_after.read_text()
        assert "aliases:" in note_path_after.read_text()


def test_moment_leaving_scope_is_removed_as_orphan(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()

        _run_sync(session, target, sync_root)
        vault = sync_root / "vault"
        note_path = next(vault.glob("Moments/2026/09/2026-09-09*"))  # moment_c, marker-only
        assert note_path.exists()

        session.delete(fixture["moment_c"])
        session.commit()

        run = _run_sync(session, target, sync_root)
        assert run.notes_deleted == 1
        assert not note_path.exists()

        tracked = session.execute(
            select(SyncTargetFile).where(
                col(SyncTargetFile.sync_target_id) == target.id,
                col(SyncTargetFile.entity_id) == fixture["moment_c"].id,
            )
        ).scalars().first()
        assert tracked is None


def test_date_correction_moves_the_note_keeping_slug_and_short(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()

        _run_sync(session, target, sync_root)
        vault = sync_root / "vault"
        old_path = next(vault.glob("Moments/2026/09/2026-09-11*"))
        old_name = old_path.name

        moment = fixture["moment_a"]
        moment.logged_at_utc = datetime(2026, 10, 5, 20, 42, 31, tzinfo=timezone.utc)
        session.add(moment)
        session.commit()

        run = _run_sync(session, target, sync_root)
        assert run.notes_moved == 1
        assert not old_path.exists()

        new_path = next(vault.glob("Moments/2026/10/2026-10-05*"))
        # Only the date/time prefix changes; the slug and short id (the
        # part after "--") are frozen.
        assert new_path.name.split("--", 1)[1] == old_name.split("--", 1)[1]


def test_config_generation_bump_forces_full_rerender(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()

        _run_sync(session, target, sync_root)

        target.bump_config_generation()
        session.add(target)
        session.commit()

        run = _run_sync(session, target, sync_root)
        assert run.notes_written == 3
        assert run.notes_skipped == 0


def test_drift_on_disk_is_detected_and_rewritten(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()

        _run_sync(session, target, sync_root)
        vault = sync_root / "vault"
        note_path = next(vault.glob("Moments/2026/09/2026-09-09*"))

        # A manual edit that changes the file's size is a real edit.
        note_path.write_text(note_path.read_text() + "\nmanually added line\n")

        run = _run_sync(session, target, sync_root)
        assert run.notes_written >= 1
        assert "manually added line" not in note_path.read_text()


def test_full_mode_run_rerenders_everything_even_unchanged(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()

        _run_sync(session, target, sync_root)
        run = _run_sync(session, target, sync_root, mode=SyncRunMode.FULL)
        assert run.notes_written == 3
        assert run.notes_skipped == 0


def test_resume_cursor_skips_already_committed_moments(tmp_path: Path):
    """
    A run redelivered after a crash (`task_acks_late` +
    `task_reject_on_worker_lost` hand the same run back to another worker)
    keeps its `resume_cursor` from the last committed chunk. Simulate that by
    handing a fresh SyncEngine a run whose cursor already points past the
    first (sorted) Moment, and confirm that Moment is left completely alone —
    no re-render, no duplicate SyncTargetFile row — while the rest still
    reconcile normally (section 8.1, "Resume").
    """
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()

        first_run = _run_sync(session, target, sync_root)
        assert first_run.notes_written == 3

        tracked_before = {
            r.entity_id: r
            for r in session.execute(
                select(SyncTargetFile).where(
                    col(SyncTargetFile.sync_target_id) == target.id,
                    col(SyncTargetFile.entity_kind) == SyncEntityKind.MOMENT,
                )
            ).scalars().all()
        }
        assert len(tracked_before) == 3
        cursor_id = sorted(tracked_before.keys(), key=lambda m: str(m))[0]
        skipped_row_before = tracked_before[cursor_id]

        run = _make_run(target, mode=SyncRunMode.INCREMENTAL)
        run.resume_cursor = str(cursor_id)
        session.add(run)
        session.commit()
        session.refresh(run)

        resumed_engine = SyncEngine(session, target, run, str(sync_root))
        resumed_engine.run_sync()

        assert run.status == JobStatus.COMPLETED
        # Only the two Moments after the cursor were reconciled at all.
        assert run.notes_written + run.notes_skipped == 2

        tracked_after = {
            r.entity_id: r
            for r in session.execute(
                select(SyncTargetFile).where(
                    col(SyncTargetFile.sync_target_id) == target.id,
                    col(SyncTargetFile.entity_kind) == SyncEntityKind.MOMENT,
                )
            ).scalars().all()
        }
        assert len(tracked_after) == 3  # no duplicates, no loss
        assert tracked_after[cursor_id].id == skipped_row_before.id
        assert tracked_after[cursor_id].written_at == skipped_row_before.written_at


def test_verify_mode_catches_content_drift_stat_missed(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()

        _run_sync(session, target, sync_root)
        vault = sync_root / "vault"
        note_path = next(vault.glob("Moments/2026/09/2026-09-09*"))

        original_stat = note_path.stat()
        original_text = note_path.read_text()
        # Same-length edit (size unchanged) with the mtime restored: the fast
        # stat-based drift check cannot see this at all.
        tampered = original_text[:-1] + ("!" if original_text[-1] != "!" else "?")
        note_path.write_text(tampered)
        os.utime(note_path, ns=(original_stat.st_atime_ns, original_stat.st_mtime_ns))

        incremental_run = _run_sync(session, target, sync_root)
        assert incremental_run.notes_written == 0
        assert note_path.read_text() == tampered

        verify_run = _run_sync(session, target, sync_root, mode=SyncRunMode.VERIFY)
        assert verify_run.notes_written == 1
        assert verify_run.notes_skipped == 2
        assert note_path.read_text() == original_text
        session.refresh(target)
        assert target.last_full_verify_at is not None


def test_verify_mode_leaves_matching_files_untouched(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()

        _run_sync(session, target, sync_root)
        run = _run_sync(session, target, sync_root, mode=SyncRunMode.VERIFY)
        assert run.notes_written == 0
        assert run.notes_skipped == 3


def test_person_rename_moves_stub_and_relinks_moment_note(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()

        _run_sync(session, target, sync_root)
        vault = sync_root / "vault"
        assert (vault / "People" / "Alice.md").exists()

        # Look up the actual Person row and rename it.
        person = session.execute(
            select(Person).where(col(Person.user_id) == fixture["user"].id)
        ).scalars().first()
        person.name = "Alicia"
        person.normalized_name = "alicia"
        session.add(person)
        session.commit()

        run = _run_sync(session, target, sync_root)
        assert not (vault / "People" / "Alice.md").exists()
        assert (vault / "People" / "Alicia.md").exists()

        note_path = next(vault.glob("Moments/2026/09/2026-09-11*"))
        assert '"[[People/Alicia]]"' in note_path.read_text()
        assert run.notes_written >= 1  # moment_a's link changed


def test_re_adopting_own_folder_after_restore_succeeds(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()

        _run_sync(session, target, sync_root)
        # Second run against the SAME already-populated folder must not be
        # refused as "unexpected files" — the manifest proves it's Journiv's own.
        run = _run_sync(session, target, sync_root)
        assert run.status == JobStatus.COMPLETED


def test_foreign_folder_with_unexpected_files_fails_the_run(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()
        vault = sync_root / "vault"
        vault.mkdir()
        (vault / "my-existing-notes.md").write_text("do not touch")

        session.add(target)
        session.commit()
        session.refresh(target)
        run = _make_run(target)
        session.add(run)
        session.commit()
        session.refresh(run)

        engine = SyncEngine(session, target, run, str(sync_root))
        try:
            engine.run_sync()
        except Exception:
            pass
        session.refresh(run)
        assert run.status == JobStatus.FAILED
        assert (vault / "my-existing-notes.md").read_text() == "do not touch"


def test_two_targets_with_overlapping_paths_second_run_fails(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()

        target_a = _make_target(fixture, relative_path="vault")
        session.add(target_a)
        session.commit()
        session.refresh(target_a)

        target_b = SyncTarget(
            user_id=uuid.uuid4(),
            type=SyncTargetType.FILESYSTEM,
            enabled=True,
            relative_path="vault/nested",
            schedule=SyncSchedule.MANUAL,
            scope=ExportType.FULL,
            media_mode=SyncMediaMode.COPY,
            deletion_mode=SyncDeletionMode.DELETE,
        )
        session.add(target_b)
        session.commit()
        session.refresh(target_b)

        run_b = _make_run(target_b)
        session.add(run_b)
        session.commit()
        session.refresh(run_b)

        engine_b = SyncEngine(session, target_b, run_b, str(sync_root))
        try:
            engine_b.run_sync()
        except Exception:
            pass
        session.refresh(run_b)
        assert run_b.status == JobStatus.FAILED


def test_a_folder_swapped_for_a_symlink_is_never_written_through(tmp_path: Path):
    import shutil

    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()
        assert _run_sync(session, target, sync_root).status in (JobStatus.COMPLETED, JobStatus.PARTIAL)

        vault = sync_root / "vault"
        outside = tmp_path / "outside"
        outside.mkdir()
        shutil.rmtree(vault / "Moments")
        (vault / "Moments").symlink_to(outside, target_is_directory=True)

        run = _make_run(target, mode=SyncRunMode.FULL)
        session.add(run)
        session.commit()
        session.refresh(run)
        try:
            SyncEngine(session, target, run, str(sync_root)).run_sync()
        except Exception:
            pass
        session.refresh(run)

    assert list(outside.iterdir()) == []
    assert run.status == JobStatus.FAILED
    # The message names the folder inside the vault, never the server's sync root.
    assert run.errors and str(sync_root) not in run.errors[0]
    assert "Moments" in run.errors[0]
