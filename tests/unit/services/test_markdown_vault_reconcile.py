import os
import uuid
from datetime import datetime, timezone
from pathlib import Path

import pytest
from sqlmodel import Session, col, select

from app.models.base import BaseModel
from app.models.entry import Entry
from app.models.enums import (
    ExportType,
    JobStatus,
    SyncDeletionMode,
    SyncEntityKind,
    SyncFileKind,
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
from app.services.markdown_vault.builder import MarkdownVaultBuilder
from app.services.markdown_vault.path_security import atomic_copy_file
from app.services.markdown_vault.reconcile import SyncEngine
from app.utils.import_export.cancellation import JobCancelledError
from tests.unit.services.test_markdown_vault_builder import (  # noqa: F401  (_media_root is autouse)
    _build_fixture,
    _make_engine,
    _media_root,
)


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

        # Partial only because the fixture's Immich photo has no local copy.
        assert run.status == JobStatus.PARTIAL
        assert run.warnings and all("Immich" in w for w in run.warnings)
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
        # slug is frozen at first write.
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


def _tracked(session: Session, target: SyncTarget, kind: SyncFileKind):
    return session.execute(
        select(SyncTargetFile).where(
            col(SyncTargetFile.sync_target_id) == target.id,
            col(SyncTargetFile.kind) == kind,
        )
    ).scalars().all()


def test_a_moved_note_is_tracked_at_its_new_path(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()
        _run_sync(session, target, sync_root)
        vault = sync_root / "vault"
        old_note = next(vault.glob("Moments/2026/09/2026-09-09*"))

        moment = fixture["moment_c"]
        moment.logged_at_utc = datetime(2026, 10, 1, 9, 30, tzinfo=timezone.utc)
        session.add(moment)
        session.commit()

        moved = _run_sync(session, target, sync_root)
        new_note = next(vault.glob("Moments/2026/10/2026-10-01T0930*"))
        assert moved.notes_moved == 1
        assert not old_note.exists()
        row = session.execute(
            select(SyncTargetFile).where(col(SyncTargetFile.entity_id) == moment.id)
        ).scalars().one()
        assert row.relative_path == new_note.relative_to(vault).as_posix()

        # Settled: the next run neither moves nor rewrites it.
        again = _run_sync(session, target, sync_root)
        assert again.notes_moved == 0
        assert again.notes_written == 0


def test_a_move_never_overwrites_an_untracked_file(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()
        _run_sync(session, target, sync_root)
        vault = sync_root / "vault"
        old_note = next(vault.glob("Moments/2026/09/2026-09-09*"))
        new_name = "2026-10-01T0930" + old_note.name[len("2026-09-09T1200"):]
        theirs = vault / "Moments" / "2026" / "10" / new_name
        theirs.parent.mkdir(parents=True)
        theirs.write_text("my own note")

        moment = fixture["moment_c"]
        moment.logged_at_utc = datetime(2026, 10, 1, 9, 30, tzinfo=timezone.utc)
        session.add(moment)
        session.commit()

        run = _run_sync(session, target, sync_root)
        assert theirs.read_text() == "my own note"
        assert old_note.exists()
        assert run.notes_moved == 0
        assert run.warnings and any("not tracked by Journiv" in w for w in run.warnings)


def test_files_whose_tracking_was_lost_are_taken_back(tmp_path: Path):
    """A killed worker or a rolled-back batch: the files are Journiv's, the rows are gone."""
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()
        _run_sync(session, target, sync_root)
        before = {
            kind: sorted(r.relative_path for r in _tracked(session, target, kind)) for kind in SyncFileKind
        }
        for row in session.execute(select(SyncTargetFile)).scalars().all():
            session.delete(row)
        session.commit()

        run = _run_sync(session, target, sync_root)
        after = {
            kind: sorted(r.relative_path for r in _tracked(session, target, kind)) for kind in SyncFileKind
        }
        assert after == before
        assert not any("not tracked by Journiv" in w for w in (run.warnings or []))


def test_a_failed_run_keeps_the_tracking_of_what_it_wrote(tmp_path: Path, monkeypatch):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()

        # Fail on the third note, mid-batch: two notes are already on disk.
        original = MarkdownVaultBuilder._build_one_moment
        calls = {"n": 0}

        def flaky(self, **kwargs):
            calls["n"] += 1
            if calls["n"] == 3:
                raise RuntimeError("disk on fire")
            return original(self, **kwargs)

        monkeypatch.setattr(MarkdownVaultBuilder, "_build_one_moment", flaky)
        try:
            _run_sync(session, target, sync_root)
        except RuntimeError:
            pass
        run = session.execute(select(SyncRun)).scalars().one()
        assert run.status == JobStatus.FAILED
        assert run.errors == ["The sync failed. The server log has the details."]
        assert len(_tracked(session, target, SyncFileKind.NOTE)) == 2

        # Put back only this patch; undo() would also drop _media_root's.
        monkeypatch.setattr(MarkdownVaultBuilder, "_build_one_moment", original)
        again = _run_sync(session, target, sync_root)
        assert again.notes_skipped == 2
        assert again.notes_written == 1
        assert not any("not tracked by Journiv" in w for w in (again.warnings or []))


def test_a_readme_of_the_users_own_is_never_overwritten(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()
        _run_sync(session, target, sync_root)
        vault = sync_root / "vault"
        for row in _tracked(session, target, SyncFileKind.README):
            session.delete(row)
        session.commit()
        (vault / "README.md").write_text("my notes about this vault")

        run = _run_sync(session, target, sync_root)
        assert (vault / "README.md").read_text() == "my notes about this vault"
        assert run.warnings and any("README.md" in w for w in run.warnings)


def test_unchanged_stubs_and_readme_are_not_rewritten(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()
        _run_sync(session, target, sync_root)
        vault = sync_root / "vault"
        paths = [vault / "README.md", vault / "People" / "Alice.md", vault / ".journiv" / "manifest.json"]
        mtimes = [p.stat().st_mtime_ns for p in paths]

        _run_sync(session, target, sync_root)
        assert [p.stat().st_mtime_ns for p in paths] == mtimes


def test_the_target_counts_its_notes_and_media(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()
        _run_sync(session, target, sync_root)

        media = _tracked(session, target, SyncFileKind.MEDIA)
        assert target.note_count == 3
        assert len(media) == 2
        assert target.media_bytes == sum(r.byte_size for r in media) > 0
        assert {r.entity_id for r in media} == {fixture["moment_a"].id}


def test_scope_switches_leave_out_drafts_archived_journals_and_entryless_moments(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()
        _run_sync(session, target, sync_root)
        vault = sync_root / "vault"
        assert len(list(vault.glob("Moments/**/*.md"))) == 3
        moment_a_note = next(vault.glob("Moments/2026/09/2026-09-11*"))

        target.include_entryless = False
        target.bump_config_generation()
        _run_sync(session, target, sync_root)
        assert list(vault.glob("Moments/**/*.md")) == [moment_a_note]

        entry = session.execute(select(Entry).where(col(Entry.moment_id) == fixture["moment_a"].id)).scalars().one()
        entry.is_draft = True
        session.add(entry)
        target.include_drafts = False
        target.bump_config_generation()
        run = _run_sync(session, target, sync_root)
        assert list(vault.glob("Moments/**/*.md")) == []
        # Its photos go with it.
        assert not list(vault.glob("Media/**/*.jpg"))
        assert _tracked(session, target, SyncFileKind.MEDIA) == []
        assert run.notes_deleted == 1

        entry.is_draft = False
        session.add(entry)
        journal = fixture["journal"]
        journal.is_archived = True
        session.add(journal)
        target.include_archived = False
        target.bump_config_generation()
        _run_sync(session, target, sync_root)
        assert list(vault.glob("Moments/**/*.md")) == []
        assert not (vault / "Journals" / "Personal.md").exists()

        target.include_archived = True
        target.bump_config_generation()
        _run_sync(session, target, sync_root)
        assert list(vault.glob("Moments/**/*.md")) == [moment_a_note]
        assert (vault / "Journals" / "Personal.md").exists()


def test_turning_media_off_removes_the_vaults_copies(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()
        _run_sync(session, target, sync_root)
        vault = sync_root / "vault"
        assert len(list(vault.glob("Media/**/*.jpg"))) == 2

        target.media_mode = SyncMediaMode.NONE
        target.bump_config_generation()
        _run_sync(session, target, sync_root)
        assert list(vault.glob("Media/**/*.jpg")) == []
        assert target.media_bytes == 0


def test_an_unreadable_photo_is_a_warning_not_a_failed_run(tmp_path: Path, monkeypatch):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()

        def unreadable(source, path, **_kwargs):
            raise PermissionError(13, "Permission denied", str(source))

        monkeypatch.setattr("app.services.markdown_vault.reconcile.atomic_copy_file", unreadable)
        run = _run_sync(session, target, sync_root)
        assert run.status == JobStatus.PARTIAL
        assert run.notes_written == 3
        copy_warnings = [w for w in run.warnings if w.startswith("Could not copy")]
        assert len(copy_warnings) == 2
        # The reason, never the server path of the source file.
        assert all(w.endswith("Permission denied") for w in copy_warnings)


def test_a_run_the_reaper_gave_up_on_stops_and_stays_failed(tmp_path: Path, monkeypatch):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()
        original = SyncEngine._reconcile_moments

        def reaped_meanwhile(self):
            with Session(engine_db) as other:
                run = other.get(SyncRun, self.run.id)
                run.status = JobStatus.FAILED
                run.errors = ["The worker stopped responding; the run was abandoned."]
                other.add(run)
                other.commit()
            original(self)

        monkeypatch.setattr(SyncEngine, "_reconcile_moments", reaped_meanwhile)
        run = _run_sync(session, target, sync_root)
        assert run.status == JobStatus.FAILED
        assert run.errors == ["The worker stopped responding; the run was abandoned."]
        assert target.last_success_at is None


def test_a_cancelled_run_counts_for_the_schedule(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()
        session.add(target)
        session.commit()
        run = _make_run(target)
        session.add(run)
        session.commit()

        def cancel():
            raise JobCancelledError()

        try:
            SyncEngine(session, target, run, str(sync_root)).run_sync(cancellation_check=cancel)
        except JobCancelledError:
            pass
        session.refresh(run)
        session.refresh(target)
        assert run.status == JobStatus.CANCELLED
        assert target.last_run_at is not None
        assert target.last_success_at is None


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


# --- review follow-ups --------------------------------------------------------

def _synced(tmp_path: Path, session: Session, **target_values):
    fixture = _build_fixture(session)
    target = _make_target(fixture)
    for key, value in target_values.items():
        setattr(target, key, value)
    sync_root = tmp_path / "sync"
    sync_root.mkdir()
    _run_sync(session, target, sync_root)
    return fixture, target, sync_root, sync_root / "vault"


def test_a_failed_photo_copy_is_tried_again_by_the_next_sync(tmp_path: Path, monkeypatch):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()

        def unreadable(source, path, **_kwargs):
            raise PermissionError(13, "Permission denied", str(source))

        monkeypatch.setattr("app.services.markdown_vault.reconcile.atomic_copy_file", unreadable)
        _run_sync(session, target, sync_root)
        # Put back only this patch; undo() would also drop _media_root's.
        monkeypatch.setattr("app.services.markdown_vault.reconcile.atomic_copy_file", atomic_copy_file)

        again = _run_sync(session, target, sync_root)
        assert len(list((sync_root / "vault").glob("Media/**/*.jpg"))) == 2
        assert again.media_copied == 2


def test_a_deleted_photo_in_the_vault_comes_back_on_the_next_sync(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        _fixture, target, sync_root, vault = _synced(tmp_path, session)
        photo = next(vault.glob("Media/**/*.jpg"))
        photo.unlink()
        run = _run_sync(session, target, sync_root)
        assert photo.exists()
        assert run.media_copied == 1


def test_verify_repairs_a_photo_edited_in_the_vault(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        _fixture, target, sync_root, vault = _synced(tmp_path, session)
        photo = next(vault.glob("Media/**/*.jpg"))
        original = photo.read_bytes()
        before = photo.stat()
        photo.write_bytes(bytes(len(original)))  # same size
        os.utime(photo, ns=(before.st_atime_ns, before.st_mtime_ns))

        _run_sync(session, target, sync_root, mode=SyncRunMode.VERIFY)
        assert photo.read_bytes() == original


def _can_hard_link(tmp_path: Path) -> bool:
    from app.core.config import settings

    media = Path(settings.media_root)  # this test's own folder (_media_root)
    media.mkdir(parents=True, exist_ok=True)
    probe = media / ".link-probe"
    probe.write_text("x")
    try:
        os.link(probe, tmp_path / ".link-probe")
        return True
    except OSError:
        return False
    finally:
        probe.unlink()
        (tmp_path / ".link-probe").unlink(missing_ok=True)


def test_switching_to_copy_replaces_linked_photos(tmp_path: Path):
    if not _can_hard_link(tmp_path):
        pytest.skip("the media and vault folders can't share hard links here")
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        _fixture, target, sync_root, vault = _synced(
            tmp_path, session, media_mode=SyncMediaMode.LINK_OR_COPY
        )
        photos = list(vault.glob("Media/**/*.jpg"))
        assert photos and all(p.stat().st_nlink == 2 for p in photos)
        before = {p: p.read_bytes() for p in photos}

        target.media_mode = SyncMediaMode.COPY
        target.bump_config_generation()
        _run_sync(session, target, sync_root)
        for p in photos:
            assert p.stat().st_nlink == 1
            assert p.read_bytes() == before[p]


def test_a_recovered_link_is_replaced_in_copy_mode(tmp_path: Path):
    if not _can_hard_link(tmp_path):
        pytest.skip("the media and vault folders can't share hard links here")
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        _fixture, target, sync_root, vault = _synced(
            tmp_path, session, media_mode=SyncMediaMode.LINK_OR_COPY
        )
        for row in _tracked(session, target, SyncFileKind.MEDIA):
            session.delete(row)
        session.commit()
        target.media_mode = SyncMediaMode.COPY
        target.bump_config_generation()
        run = _run_sync(session, target, sync_root)
        assert all(p.stat().st_nlink == 1 for p in vault.glob("Media/**/*.jpg"))
        assert not any("not tracked by Journiv" in w for w in run.warnings or [])


def test_an_untracked_photo_of_the_same_size_is_not_taken_over(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        _fixture, target, sync_root, vault = _synced(tmp_path, session)
        photo = next(vault.glob("Media/**/*.jpg"))
        for row in _tracked(session, target, SyncFileKind.MEDIA):
            if photo.as_posix().endswith(row.relative_path):
                session.delete(row)
        session.commit()
        mine = bytes(photo.stat().st_size)
        photo.write_bytes(mine)

        target.bump_config_generation()
        run = _run_sync(session, target, sync_root)
        assert photo.read_bytes() == mine
        assert any("not tracked by Journiv" in w for w in run.warnings or [])


def test_a_failed_delete_is_tried_again(tmp_path: Path, monkeypatch):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture, target, sync_root, vault = _synced(tmp_path, session)
        session.delete(fixture["moment_c"])
        session.commit()

        real_unlink = Path.unlink

        def refuse(self, *args, **kwargs):
            if self.suffix == ".md" and "Moments" in self.parts:
                raise PermissionError(13, "Permission denied")
            return real_unlink(self, *args, **kwargs)

        monkeypatch.setattr(Path, "unlink", refuse)
        run = _run_sync(session, target, sync_root)
        assert run.notes_deleted == 0
        assert any(w.startswith("Could not delete") for w in run.warnings or [])
        # Put back only this patch; undo() would also drop _media_root's.
        monkeypatch.setattr(Path, "unlink", real_unlink)

        again = _run_sync(session, target, sync_root)
        assert again.notes_deleted == 1
        notes = list(vault.glob("Moments/**/*.md"))
        assert len(notes) == 2


def test_archiving_the_same_note_twice_keeps_both_copies(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture, target, sync_root, vault = _synced(
            tmp_path, session, deletion_mode=SyncDeletionMode.ARCHIVE
        )
        entry = session.execute(
            select(Entry).where(col(Entry.moment_id) == fixture["moment_a"].id)
        ).scalars().one()
        for _ in range(2):
            entry.is_draft = True
            session.add(entry)
            target.include_drafts = False
            target.bump_config_generation()
            _run_sync(session, target, sync_root)
            entry.is_draft = False
            session.add(entry)
            target.include_drafts = True
            target.bump_config_generation()
            _run_sync(session, target, sync_root)
        # Same note, same path both times: the second archive must not
        # replace the first.
        archived = list((vault / "Deleted").rglob("*.md"))
        assert len(archived) == 2


def test_tags_that_swap_names_both_move(tmp_path: Path):
    from app.models.tag import Tag

    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture, target, sync_root, vault = _synced(tmp_path, session)
        other = Tag(user_id=fixture["user"].id, name="friends")
        session.add(other)
        session.commit()
        _run_sync(session, target, sync_root)
        family = session.execute(select(Tag).where(col(Tag.name) == "family")).scalars().one()

        # One rename per commit: the names are unique per user.
        family.name = "swap"
        session.add(family)
        session.commit()
        other.name = "family"
        session.add(other)
        session.commit()
        family.name = "friends"
        session.add(family)
        session.commit()

        run = _run_sync(session, target, sync_root)
        assert not any("Could not move" in w for w in run.warnings or [])
        stubs = {p.name: p.read_text() for p in vault.rglob("*.md") if "Tags" in p.parts}
        assert str(family.id) in stubs["friends.md"]
        assert str(other.id) in stubs["family.md"]


def test_a_users_file_that_looks_like_a_temp_file_is_kept(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        _fixture, target, sync_root, vault = _synced(tmp_path, session)
        mine = vault / "draft.journiv-tmp"
        mine.write_text("mine")
        _run_sync(session, target, sync_root)
        assert mine.read_text() == "mine"


def test_a_readme_that_only_starts_like_journivs_is_kept(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        _fixture, target, sync_root, vault = _synced(tmp_path, session)
        for row in _tracked(session, target, SyncFileKind.README):
            session.delete(row)
        session.commit()
        readme = vault / "README.md"
        mine = readme.read_text() + "\nMy own notes.\n"
        readme.write_text(mine)
        _run_sync(session, target, sync_root)
        assert readme.read_text() == mine


def test_a_cancel_request_stops_a_running_sync(tmp_path: Path, monkeypatch):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()
        original = SyncEngine._reconcile_moments

        def cancelled_meanwhile(self):
            with Session(engine_db) as other:
                run = other.get(SyncRun, self.run.id)
                run.cancel_requested_at = datetime.now(timezone.utc)
                other.add(run)
                other.commit()
            self._save_progress()
            original(self)

        monkeypatch.setattr(SyncEngine, "_reconcile_moments", cancelled_meanwhile)
        try:
            _run_sync(session, target, sync_root)
        except JobCancelledError:
            pass
        run = session.execute(select(SyncRun)).scalars().one()
        session.refresh(run)
        assert run.status == JobStatus.CANCELLED


def test_a_moment_that_becomes_a_draft_mid_run_is_left_out(tmp_path: Path, monkeypatch):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture, target, sync_root, vault = _synced(tmp_path, session)
        target.include_drafts = False
        target.bump_config_generation()
        original = MarkdownVaultBuilder.moment_ids_still_in_scope

        def drafted_meanwhile(self, moment_ids):
            entry = session.execute(
                select(Entry).where(col(Entry.moment_id) == fixture["moment_a"].id)
            ).scalars().one()
            entry.is_draft = True
            session.add(entry)
            session.flush()
            return original(self, moment_ids)

        monkeypatch.setattr(MarkdownVaultBuilder, "moment_ids_still_in_scope", drafted_meanwhile)
        _run_sync(session, target, sync_root)
        notes = [p.read_text() for p in vault.glob("Moments/**/*.md")]
        assert len(notes) == 2
        assert not any("Dinner with family" in n for n in notes)


def test_a_cancel_after_the_last_check_still_ends_cancelled(tmp_path: Path, monkeypatch):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()
        original = SyncEngine._update_target_totals

        def cancelled_at_the_end(self):
            original(self)
            with Session(engine_db) as other:
                run = other.get(SyncRun, self.run.id)
                run.cancel_requested_at = datetime.now(timezone.utc)
                other.add(run)
                other.commit()

        monkeypatch.setattr(SyncEngine, "_update_target_totals", cancelled_at_the_end)
        run = _run_sync(session, target, sync_root)
        assert run.status == JobStatus.CANCELLED
        assert target.last_success_at is None


def test_a_moment_deleted_mid_run_is_removed(tmp_path: Path, monkeypatch):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture, target, sync_root, vault = _synced(tmp_path, session)
        target.bump_config_generation()
        doomed = fixture["moment_c"].id
        original = MarkdownVaultBuilder.moment_ids_still_in_scope

        def deleted_meanwhile(self, moment_ids):
            moment = session.get(type(fixture["moment_c"]), doomed)
            if moment is not None:
                session.delete(moment)
                session.flush()
            return original(self, moment_ids)

        monkeypatch.setattr(MarkdownVaultBuilder, "moment_ids_still_in_scope", deleted_meanwhile)
        _run_sync(session, target, sync_root)
        assert len(list(vault.glob("Moments/**/*.md"))) == 2


def test_verify_repairs_a_stub_edited_without_changing_its_size_or_time(tmp_path: Path):
    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        _fixture, target, sync_root, vault = _synced(tmp_path, session)
        stub = next(p for p in vault.rglob("*.md") if "Tags" in p.parts)
        original = stub.read_bytes()
        before = stub.stat()
        stub.write_bytes(original.replace(b"family", b"FAMILY"))
        os.utime(stub, ns=(before.st_atime_ns, before.st_mtime_ns))

        _run_sync(session, target, sync_root, mode=SyncRunMode.VERIFY)
        assert stub.read_bytes() == original


def test_a_removed_photo_that_could_not_be_deleted_is_tried_again(tmp_path: Path, monkeypatch):
    from app.models.moment import MomentMedia

    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture, target, sync_root, vault = _synced(tmp_path, session)
        session.delete(session.get(MomentMedia, fixture["media_trailing"].id))
        session.commit()
        real_unlink = Path.unlink

        def refuse(self, *args, **kwargs):
            if self.suffix == ".jpg":
                raise PermissionError(13, "Permission denied")
            return real_unlink(self, *args, **kwargs)

        monkeypatch.setattr(Path, "unlink", refuse)
        _run_sync(session, target, sync_root)
        assert len(list(vault.glob("Media/**/*.jpg"))) == 2
        # Put back only this patch; undo() would also drop _media_root's.
        monkeypatch.setattr(Path, "unlink", real_unlink)

        _run_sync(session, target, sync_root)
        assert len(list(vault.glob("Media/**/*.jpg"))) == 1


def test_a_run_does_not_write_while_an_earlier_writer_still_holds_the_folder(tmp_path: Path):
    from app.services.markdown_vault.path_security import (
        acquire_vault_lock,
        release_vault_lock,
    )

    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        _fixture, target, sync_root, vault = _synced(tmp_path, session)
        note = next(vault.glob("Moments/**/*.md"))
        note.unlink()

        # A stalled worker the reaper gave up on: still alive, still holding the lock.
        held = acquire_vault_lock(vault)
        try:
            try:
                _run_sync(session, target, sync_root)
            except Exception:
                pass
            run = session.execute(
                select(SyncRun).order_by(col(SyncRun.created_at).desc())
            ).scalars().first()
            session.refresh(run)
            assert run.status == JobStatus.FAILED
            assert "still writing" in (run.errors or [""])[0]
            assert not note.exists()
        finally:
            release_vault_lock(held)

        # Once it has stopped (or died), the next run goes ahead.
        _run_sync(session, target, sync_root)
        assert note.exists()


def test_a_run_stopped_before_it_starts_does_not_mark_the_folder_as_its_vault(tmp_path: Path):
    from app.services.markdown_vault.path_security import MANIFEST_FILENAME

    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        _fixture, target, sync_root, vault = _synced(tmp_path, session)
        target.relative_path = "fresh"
        session.add(target)
        session.commit()
        fresh = Path(sync_root) / "fresh"

        # A worker that stalled after claiming: meanwhile the run was failed
        # (reaped, or its account deleted).
        run = SyncRun(
            sync_target_id=target.id, user_id=target.user_id, status=JobStatus.RUNNING,
            trigger=SyncRunTrigger.MANUAL, mode=SyncRunMode.INCREMENTAL,
        )
        session.add(run)
        session.commit()
        engine = SyncEngine(session, target, run, sync_root)
        run.status = JobStatus.FAILED
        session.add(run)
        session.commit()
        try:
            engine.run_sync()
        except Exception:
            pass

        assert not (fresh / ".journiv" / MANIFEST_FILENAME).exists()
        # A later sync can still adopt the folder.
        _run_sync(session, target, sync_root)
        assert (fresh / ".journiv" / MANIFEST_FILENAME).exists()


def test_heic_display_copy_upgrade_rewrites_note_copies_webp_and_removes_stale_heic(tmp_path: Path):
    from app.core.config import settings
    from app.models.enums import MediaType, UploadStatus
    from app.models.moment import MomentMedia

    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        user_id = fixture["user"].id
        moment = fixture["moment_b"]

        heic_rel = f"{user_id}/images/vacation.heic"
        disp_rel = f"{user_id}/images/vacation_display.webp"
        heic_src = Path(settings.media_root) / heic_rel
        heic_src.parent.mkdir(parents=True, exist_ok=True)
        heic_src.write_bytes(b"RAW-HEIC-BYTES")

        media = MomentMedia(
            moment_id=moment.id,
            media_type=MediaType.IMAGE,
            file_path=heic_rel,
            display_path=None,
            file_size=14,
            original_filename="IMG_9999.HEIC",
            mime_type="image/heic",
            checksum="heic-checksum",
            upload_status=UploadStatus.COMPLETED,
        )
        session.add(media)
        session.commit()

        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()

        # First sync: no display copy yet -> .heic is copied and linked.
        _run_sync(session, target, sync_root)
        vault = sync_root / "vault"
        note_path = next(vault.glob("Moments/2026/09/2026-09-10*"))
        stale_heic = vault / "Media" / str(moment.id) / "IMG_9999.HEIC"
        upgraded_webp = vault / "Media" / str(moment.id) / "IMG_9999.webp"

        assert stale_heic.exists()
        assert stale_heic.read_bytes() == b"RAW-HEIC-BYTES"
        assert not upgraded_webp.exists()
        assert f"![[Media/{moment.id}/IMG_9999.HEIC]]" in note_path.read_text()

        # Display copy is generated and recorded on the media row.
        disp_src = Path(settings.media_root) / disp_rel
        disp_src.write_bytes(b"RIFF\x10\x00\x00\x00WEBPVP8 DISPLAY")
        media.display_path = disp_rel
        session.add(media)
        session.commit()

        # Incremental sync rewrites the note to .webp, copies WebP, and removes stale .heic.
        run = _run_sync(session, target, sync_root)
        assert run.notes_written == 1
        assert upgraded_webp.exists()
        assert upgraded_webp.read_bytes() == b"RIFF\x10\x00\x00\x00WEBPVP8 DISPLAY"
        assert not stale_heic.exists()
        note_text = note_path.read_text()
        assert f"![[Media/{moment.id}/IMG_9999.webp]]" in note_text
        assert "IMG_9999.HEIC" not in note_text

        # Settled: a subsequent incremental sync writes nothing.
        settled = _run_sync(session, target, sync_root)
        assert settled.notes_written == 0
        assert settled.notes_skipped == 3


def test_heic_upgrade_keeps_tracked_heic_when_webp_destination_is_occupied(tmp_path: Path):
    from app.core.config import settings
    from app.models.enums import MediaType, UploadStatus
    from app.models.moment import MomentMedia

    engine_db = _make_engine()
    BaseModel.metadata.create_all(engine_db)
    with Session(engine_db) as session:
        fixture = _build_fixture(session)
        user_id = fixture["user"].id
        moment = fixture["moment_b"]

        heic_rel = f"{user_id}/images/occupied.heic"
        disp_rel = f"{user_id}/images/occupied_display.webp"
        sibling_rel = f"{user_id}/images/removed_sibling.jpg"
        heic_src = Path(settings.media_root) / heic_rel
        heic_src.parent.mkdir(parents=True, exist_ok=True)
        heic_src.write_bytes(b"RAW-HEIC-BYTES")
        sibling_src = Path(settings.media_root) / sibling_rel
        sibling_src.write_bytes(b"REMOVED-SIBLING-BYTES")

        media = MomentMedia(
            moment_id=moment.id,
            media_type=MediaType.IMAGE,
            file_path=heic_rel,
            display_path=None,
            file_size=14,
            original_filename="IMG_8888.HEIC",
            mime_type="image/heic",
            checksum="heic-checksum-8888",
            upload_status=UploadStatus.COMPLETED,
        )
        sibling = MomentMedia(
            moment_id=moment.id,
            media_type=MediaType.IMAGE,
            file_path=sibling_rel,
            file_size=21,
            original_filename="removed_sibling.jpg",
            mime_type="image/jpeg",
            checksum="sibling-checksum-8888",
            upload_status=UploadStatus.COMPLETED,
        )
        session.add_all([media, sibling])
        session.commit()

        target = _make_target(fixture)
        sync_root = tmp_path / "sync"
        sync_root.mkdir()

        # First sync writes the tracked .heic copy and sibling .jpg copy.
        _run_sync(session, target, sync_root)
        vault = sync_root / "vault"
        tracked_heic = vault / "Media" / str(moment.id) / "IMG_8888.HEIC"
        tracked_sibling = vault / "Media" / str(moment.id) / "removed_sibling.jpg"
        occupied_webp = vault / "Media" / str(moment.id) / "IMG_8888.webp"
        assert tracked_heic.exists()
        assert tracked_sibling.exists()

        # An unrelated untracked file occupies the destination .webp path.
        occupied_webp.write_bytes(b"USER-UNTRACKED-FILE")

        # Display copy appears with valid WebP header; sibling photo is removed.
        disp_src = Path(settings.media_root) / disp_rel
        disp_src.write_bytes(b"RIFF\x10\x00\x00\x00WEBPVP8 DISPLAY")
        media.display_path = disp_rel
        session.add(media)
        session.delete(sibling)
        session.commit()

        run = _run_sync(session, target, sync_root)
        assert any("not tracked by Journiv" in w for w in (run.warnings or []))
        assert occupied_webp.read_bytes() == b"USER-UNTRACKED-FILE"
        # Existing tracked .heic must NOT be retired when the replacement failed.
        assert tracked_heic.exists()
        assert tracked_heic.read_bytes() == b"RAW-HEIC-BYTES"
        # Unrelated removed attachment on the same Moment IS still cleaned up.
        assert not tracked_sibling.exists()
        # Note fingerprint is cleared so the next run retries.
        note_row = session.execute(
            select(SyncTargetFile).where(
                col(SyncTargetFile.sync_target_id) == target.id,
                col(SyncTargetFile.entity_kind) == SyncEntityKind.MOMENT,
                col(SyncTargetFile.entity_id) == moment.id,
            )
        ).scalars().one()
        assert note_row.input_fingerprint is None
