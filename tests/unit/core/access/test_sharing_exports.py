"""Exports and Markdown Sync of a shared journal: other members' photos, and
what stays in a synced folder after losing access."""

import os
import uuid
from pathlib import Path

import httpx
import pytest
from sqlmodel import select

from app.api.v1.endpoints.moments import _moment_people
from app.core.config import settings
from app.models.enums import (
    ExportType,
    JobStatus,
    MediaType,
    SyncDeletionMode,
    SyncMediaMode,
    SyncRunMode,
    SyncRunTrigger,
    SyncSchedule,
    SyncTargetType,
    UploadStatus,
)
from app.models.journal import Journal
from app.models.journal_membership import JournalMembership
from app.models.moment import Moment, MomentMedia
from app.models.moment_person_link import MomentPersonLink
from app.models.moment_tag_link import MomentTagLink
from app.models.person import Person
from app.models.sync_run import SyncRun
from app.models.sync_target import SyncTarget
from app.models.tag import Tag
from app.models.user import User
from app.services import pdf_media
from app.services.export_service import ExportService
from app.services.markdown_vault.builder import MarkdownVaultBuilder
from app.services.markdown_vault.reconcile import SyncEngine
from app.services.pdf_export import JournalPDFBuilder
from app.services.pdf_service import PDFService
from app.services.person_service import PersonService
from tests.unit.core.access.test_sharing_paths import world  # noqa: F401


@pytest.fixture
def media_root(tmp_path: Path, monkeypatch):
    root = tmp_path / "media"
    root.mkdir()
    monkeypatch.setattr(settings, "media_root", str(root))
    monkeypatch.setattr(settings, "export_dir", str(tmp_path / "exports"))
    return root


def _store_photo(world, media_root, media_id, folder_owner, content: bytes) -> MomentMedia:  # noqa: F811
    """Give a photo a file in `folder_owner`'s folder, as an upload does."""
    media = world.session.get(MomentMedia, media_id)
    media.file_path = f"{folder_owner}/images/{media.id}.jpg"
    media.upload_status = UploadStatus.COMPLETED
    path = media_root / media.file_path
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content)
    world.session.add(media)
    world.session.commit()
    return media


# --- PDF ------------------------------------------------------------------------


def _export_pdf(world, monkeypatch, tmp_path) -> dict:  # noqa: F811
    """Olive's PDF of "Family": each photo she asked for, or the failure."""
    loaded = {}

    def render(self, *, output_path, media_sources, **_kwargs):
        for url in [*media_sources._files, *media_sources._immich_assets]:
            try:
                loaded[url] = media_sources.load(url)[0]
            except Exception as exc:  # noqa: BLE001 - the export draws a placeholder
                loaded[url] = exc
        output_path.write_bytes(b"%PDF")
        return 4

    monkeypatch.setattr(PDFService, "generate_journal_pdf", render)
    builder = JournalPDFBuilder(
        world.session, world.u.olive, export_type=ExportType.JOURNAL, journal_ids=[world.family]
    )
    work_dir = tmp_path / "work"
    work_dir.mkdir()
    builder.build(work_dir)
    return loaded


def test_a_journal_pdf_has_every_members_uploads(world, media_root, monkeypatch, tmp_path):  # noqa: F811
    _store_photo(world, media_root, world.items.olive_pub.media, world.u.olive, b"olive's")
    _store_photo(world, media_root, world.items.walt_pub.media, world.u.walt, b"walt's")

    loaded = _export_pdf(world, monkeypatch, tmp_path)

    assert set(loaded.values()) == {b"olive's", b"walt's"}


def test_a_pdf_never_loads_a_file_from_someone_elses_folder(world, media_root, monkeypatch, tmp_path):  # noqa: F811
    """Walt's entry pointing into Sam's folder: Sam isn't its author."""
    _store_photo(world, media_root, world.items.walt_pub.media, world.u.sam, b"sam's")

    assert b"sam's" not in _export_pdf(world, monkeypatch, tmp_path).values()


def test_immich_photos_come_from_their_authors_immich(world, media_root, monkeypatch, tmp_path):  # noqa: F811
    """And Walt's unreachable Immich doesn't stop Olive's photos."""
    assets = {}
    for name in ("walt", "olive"):
        media = world.session.get(MomentMedia, getattr(world.items, f"{name}_pub").media)
        media.file_path = None
        media.media_type = MediaType.IMAGE
        media.external_provider = "immich"
        media.external_asset_id = str(uuid.uuid4())
        assets[media.external_asset_id] = getattr(world.u, name)
        world.session.add(media)
    world.session.commit()
    asked = {}

    async def fetch(*, user_id, asset_id, **_kwargs):
        asked[asset_id] = user_id
        if user_id == world.u.walt:
            raise httpx.ConnectError("down")
        return httpx.Response(200, headers={"content-type": "image/jpeg"}, content=b"photo")

    monkeypatch.setattr(pdf_media, "fetch_proxy_asset", fetch)
    loaded = _export_pdf(world, monkeypatch, tmp_path)

    assert asked == assets
    assert b"photo" in loaded.values()


# --- Markdown -------------------------------------------------------------------


def _vault(world, user_id, *journal_ids):  # noqa: F811
    builder = MarkdownVaultBuilder(
        ExportService(world.session),
        user_id,
        export_type=ExportType.JOURNAL,
        journal_ids=[str(journal_id) for journal_id in journal_ids],
    )
    return builder, [entry.source_path for entry in builder.build() if entry.source_path]


def test_a_markdown_export_has_every_members_uploads(world, media_root):  # noqa: F811
    for name in ("olive", "walt"):
        _store_photo(
            world, media_root, getattr(world.items, f"{name}_pub").media, getattr(world.u, name), b"x"
        )
    builder, sources = _vault(world, world.u.olive, world.family)
    assert {path.parent.parent.name for path in sources} == {str(world.u.olive), str(world.u.walt)}
    assert not any("belongs to another user" in warning for warning in builder.warnings)


def test_a_markdown_export_never_copies_from_someone_elses_folder(world, media_root):  # noqa: F811
    _store_photo(world, media_root, world.items.walt_pub.media, world.u.sam, b"sam's")
    builder, sources = _vault(world, world.u.olive, world.family)
    assert sources == []
    assert any("belongs to another user" in warning for warning in builder.warnings)


@pytest.mark.parametrize(("folder_owner", "copied"), [("walt", ".webp"), ("sam", ".jpg")])
def test_a_members_display_copy_is_used_only_from_their_own_folder(
    world, media_root, folder_owner, copied  # noqa: F811
):
    """HEIC photos export their display copy, also those of other members."""
    media = _store_photo(world, media_root, world.items.walt_pub.media, world.u.walt, b"original")
    media.media_type = MediaType.IMAGE
    media.display_path = f"{getattr(world.u, folder_owner)}/images/{media.id}_display.webp"
    display = media_root / media.display_path
    display.parent.mkdir(parents=True, exist_ok=True)
    display.write_bytes(b"RIFF\x00\x00\x00\x00WEBPVP8 ")
    world.session.add(media)
    world.session.commit()

    _, sources = _vault(world, world.u.olive, world.family)

    assert [path.suffix for path in sources] == [copied]


# --- Markdown Sync --------------------------------------------------------------


def _target(world, user_id, journals, **values) -> SyncTarget:  # noqa: F811
    target = SyncTarget(
        **{
            "user_id": user_id,
            "type": SyncTargetType.FILESYSTEM,
            "enabled": True,
            "relative_path": "vault",
            "schedule": SyncSchedule.MANUAL,
            "scope": ExportType.JOURNAL,
            "journal_ids": [str(journal_id) for journal_id in journals],
            "media_mode": SyncMediaMode.COPY,
            "deletion_mode": SyncDeletionMode.DELETE,
            **values,
        }
    )
    world.session.add(target)
    world.session.commit()
    return target


def _sync(world, target, sync_root: Path) -> SyncRun:  # noqa: F811
    sync_root.mkdir(exist_ok=True)
    run = SyncRun(
        sync_target_id=target.id,
        user_id=target.user_id,
        status=JobStatus.PENDING,
        trigger=SyncRunTrigger.MANUAL,
        mode=SyncRunMode.INCREMENTAL,
    )
    world.session.add(run)
    world.session.commit()
    SyncEngine(world.session, target, run, str(sync_root)).run_sync()
    return run


def _notes(vault: Path) -> set[str]:
    return {path.relative_to(vault).as_posix() for path in vault.rglob("*.md")}


def _set_membership(world, status: str) -> None:  # noqa: F811
    row = world.session.exec(
        select(JournalMembership).where(JournalMembership.user_id == world.u.walt)
    ).one()
    row.status = status
    world.session.add(row)
    world.session.commit()


def test_losing_access_keeps_the_notes_and_everything_they_link_to(world, media_root, tmp_path):  # noqa: F811
    s, walt = world.session, world.u.walt
    alice = Person(user_id=walt, name="Alice", normalized_name="alice")
    trip = Tag(user_id=walt, name="trip")
    bob = Person(user_id=walt, name="Bob", normalized_name="bob")
    s.add_all([alice, bob, trip])
    s.flush()
    s.add_all([
        MomentPersonLink(moment_id=world.items.walt_pub.moment, person_id=alice.id),
        MomentTagLink(moment_id=world.items.walt_pub.moment, tag_id=trip.id),
        MomentPersonLink(moment_id=world.items.walt_private.moment, person_id=bob.id),
    ])
    s.commit()
    target = _target(world, walt, [world.family, world.walts_own])
    vault = tmp_path / "sync" / "vault"
    _sync(world, target, tmp_path / "sync")
    before = _notes(vault)
    assert {"Journals/Family.md", "People/Alice.md", "Tags/trip.md"} <= before

    _set_membership(world, "removed")
    for _ in range(2):
        _sync(world, target, tmp_path / "sync")
        assert _notes(vault) == before

    # Bob's note goes once nothing in the folder links to it
    s.delete(s.get(Moment, world.items.walt_private.moment))
    s.commit()
    _sync(world, target, tmp_path / "sync")
    after = _notes(vault)
    assert "People/Bob.md" not in after
    assert {"Journals/Family.md", "People/Alice.md", "Tags/trip.md"} <= after


def test_a_new_journal_never_shares_a_name_with_a_kept_one(world, media_root, tmp_path):  # noqa: F811
    target = _target(world, world.u.walt, [world.family, world.walts_own])
    vault = tmp_path / "sync" / "vault"
    _sync(world, target, tmp_path / "sync")
    kept = (vault / "Journals" / "Family.md").read_text()

    _set_membership(world, "removed")
    own = world.session.get(Journal, world.walts_own)
    own.title = "Family"
    world.session.add(own)
    world.session.commit()
    run = _sync(world, target, tmp_path / "sync")

    assert (vault / "Journals" / "Family.md").read_text() == kept
    [renamed] = [path for path in (vault / "Journals").iterdir() if path.name != "Family.md"]
    assert str(world.walts_own) in renamed.read_text()
    assert not any("not tracked" in warning for warning in run.warnings or [])

    # Invited back: both are in scope again, each under its own name
    _set_membership(world, "active")
    _sync(world, target, tmp_path / "sync")
    texts = [path.read_text() for path in (vault / "Journals").iterdir()]
    assert len(texts) == 2
    assert all(any(str(j) in text for text in texts) for j in (world.family, world.walts_own))


def test_a_deleted_journals_note_is_still_removed(world, media_root, tmp_path):  # noqa: F811
    target = _target(world, world.u.walt, [world.family, world.walts_own])
    vault = tmp_path / "sync" / "vault"
    _sync(world, target, tmp_path / "sync")
    world.session.delete(world.session.get(Journal, world.family))
    world.session.commit()
    _sync(world, target, tmp_path / "sync")
    assert not (vault / "Journals" / "Family.md").exists()


def test_other_members_photos_are_never_hard_linked(world, media_root, tmp_path):  # noqa: F811
    """Editing a linked photo in the folder would change Walt's original."""
    originals = {
        name: media_root
        / _store_photo(
            world, media_root, getattr(world.items, f"{name}_pub").media, getattr(world.u, name),
            name.encode(),
        ).file_path
        for name in ("olive", "walt")
    }
    probe = tmp_path / "probe"
    probe.write_bytes(b"")
    try:
        os.link(probe, tmp_path / "probe2")
    except OSError:
        pytest.skip("no hard links here")
    target = _target(world, world.u.olive, [world.family], media_mode=SyncMediaMode.LINK_OR_COPY)
    for _ in range(2):
        _sync(world, target, tmp_path / "sync")
        synced = {p.read_bytes(): p for p in (tmp_path / "sync" / "vault" / "Media").rglob("*.jpg")}
        assert os.path.samefile(synced[b"olive"], originals["olive"])
        assert not os.path.samefile(synced[b"walt"], originals["walt"])


# --- People ---------------------------------------------------------------------


def test_other_members_see_names_but_not_photos_of_people(world):  # noqa: F811
    s, u, moment_id = world.session, world.u, world.items.walt_pub.moment
    alice = Person(
        user_id=u.walt,
        name="Alice",
        normalized_name="alice",
        profile_image_path=f"people/{u.walt}/a/p.jpg",
    )
    s.add(alice)
    s.flush()
    s.add(MomentPersonLink(moment_id=moment_id, person_id=alice.id))
    s.commit()
    moment = s.get(Moment, moment_id)
    s.refresh(moment)

    def seen_by(user_id):
        listed = PersonService(s).get_moment_people(moment_id, user_id)
        return [
            (person.name, person.profile_image_url is not None)
            for person in (*_moment_people(moment, s.get(User, user_id)), *listed)
        ]

    assert seen_by(u.walt) == [("Alice", True)] * 2
    assert seen_by(u.olive) == [("Alice", False)] * 2
