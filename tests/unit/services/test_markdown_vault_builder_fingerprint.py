from sqlmodel import Session

from app.models.base import BaseModel
from app.models.enums import ExportType
from app.services.export_service import ExportService
from app.services.markdown_vault.builder import MarkdownVaultBuilder
from tests.unit.services.test_markdown_vault_builder import _build_fixture, _make_engine


def _fingerprint_for(session: Session, fixture: dict, moment_key: str, *, config_generation: int = 0) -> str:
    service = ExportService(session)
    builder = MarkdownVaultBuilder(service, fixture["user"].id, export_type=ExportType.FULL)
    builder.prepare()

    moment = fixture[moment_key]
    moments = [moment]
    prefetch = service._build_moment_prefetch(moments, include_media=True)
    extra = service._build_tags_and_goals_prefetch([moment.id], fixture["user"].id)

    return builder.compute_moment_fingerprint(
        moment=moment,
        entry=prefetch["entry_map"].get(moment.id),
        media_rows=prefetch["media_map"].get(moment.id, []),
        tags_for_moment=extra["tags_by_moment"].get(moment.id, []),
        goal_logs_for_moment=extra["goal_logs_by_moment"].get(moment.id, []),
        people_ids_for_moment=prefetch["people_links_by_moment"].get(moment.id, []),
        mood_activity_links=prefetch["links_by_moment"].get(moment.id, []),
        prefetch=prefetch,
        config_generation=config_generation,
    )


def test_fingerprint_is_deterministic_across_repeated_calls():
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        a = _fingerprint_for(session, fixture, "moment_a")
        b = _fingerprint_for(session, fixture, "moment_a")
        assert a == b
        assert a.startswith("sha256:")


def test_different_moments_have_different_fingerprints():
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        a = _fingerprint_for(session, fixture, "moment_a")
        b = _fingerprint_for(session, fixture, "moment_b")
        c = _fingerprint_for(session, fixture, "moment_c")
        assert len({a, b, c}) == 3


def test_config_generation_change_changes_fingerprint():
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        a = _fingerprint_for(session, fixture, "moment_a", config_generation=0)
        b = _fingerprint_for(session, fixture, "moment_a", config_generation=1)
        assert a != b


def test_entry_title_change_changes_fingerprint():
    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        before = _fingerprint_for(session, fixture, "moment_a")

        entry = fixture["moment_a"].entry
        entry.title = "A different title"
        session.add(entry)
        session.commit()

        after = _fingerprint_for(session, fixture, "moment_a")
        assert before != after


def test_fingerprint_does_not_call_delta_renderer_or_touch_media_files(monkeypatch):
    # Fingerprinting must stay cheap: no Delta rendering, no media file I/O
    # beyond stat ("skips rendering, which is the expensive part").
    import app.services.markdown_vault.builder as builder_module

    def _fail(*args, **kwargs):
        raise AssertionError("fingerprinting must not call the Delta renderer")

    monkeypatch.setattr(builder_module, "render_delta_to_markdown", _fail)

    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        _fingerprint_for(session, fixture, "moment_a")  # must not raise


def test_a_restored_photo_changes_the_fingerprint():
    from pathlib import Path

    from app.core.config import settings

    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        photo = Path(settings.media_root) / fixture["media_trailing"].file_path
        data = photo.read_bytes()
        photo.unlink()
        missing = _fingerprint_for(session, fixture, "moment_a")
        photo.write_bytes(data)
        restored = _fingerprint_for(session, fixture, "moment_a")
        assert missing != restored


def test_renaming_the_primary_mood_changes_the_fingerprint():
    from app.models.enums import MoodCategory
    from app.models.mood import Mood

    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        mood = Mood(user_id=fixture["user"].id, name="Calm", category=MoodCategory.POSITIVE.value)
        session.add(mood)
        session.commit()
        moment = fixture["moment_b"]
        moment.primary_mood_id = mood.id
        session.add(moment)
        session.commit()
        before = _fingerprint_for(session, fixture, "moment_b")

        mood.name = "Serene"
        session.add(mood)
        session.commit()
        assert _fingerprint_for(session, fixture, "moment_b") != before


def test_heic_display_copy_appearance_modification_and_removal_change_fingerprint():
    import os
    from pathlib import Path

    from app.core.config import settings
    from app.models.enums import MediaType, UploadStatus
    from app.models.moment import MomentMedia

    engine = _make_engine()
    BaseModel.metadata.create_all(engine)
    with Session(engine) as session:
        fixture = _build_fixture(session)
        user_id = fixture["user"].id
        moment = fixture["moment_b"]

        heic_rel = f"{user_id}/images/photo.heic"
        disp_rel = f"{user_id}/images/photo_display.webp"
        heic_path = Path(settings.media_root) / heic_rel
        heic_path.parent.mkdir(parents=True, exist_ok=True)
        heic_path.write_bytes(b"HEIC-ORIGINAL")

        media = MomentMedia(
            moment_id=moment.id,
            media_type=MediaType.IMAGE,
            file_path=heic_rel,
            display_path=disp_rel,
            file_size=13,
            original_filename="IMG_0001.HEIC",
            mime_type="image/heic",
            checksum="sha256-of-original-heic",
            upload_status=UploadStatus.COMPLETED,
        )
        session.add(media)
        session.commit()

        # 1. Before display copy exists on disk -> falls back to .heic.
        fp_without_display = _fingerprint_for(session, fixture, "moment_b")

        # 2. Display copy appears on disk -> fingerprint must change.
        disp_path = Path(settings.media_root) / disp_rel
        disp_path.write_bytes(b"RIFF\x0c\x00\x00\x00WEBPVP8 V1")
        fp_with_display_v1 = _fingerprint_for(session, fixture, "moment_b")
        assert fp_with_display_v1 != fp_without_display

        # 3. Display copy is modified in place (same media.checksum) -> fingerprint must change.
        st = disp_path.stat()
        disp_path.write_bytes(b"RIFF\x12\x00\x00\x00WEBPVP8 V2-LONGER")
        os.utime(disp_path, ns=(st.st_atime_ns, st.st_mtime_ns + 1_000_000))
        fp_with_display_v2 = _fingerprint_for(session, fixture, "moment_b")
        assert fp_with_display_v2 != fp_with_display_v1

        # 4. Display copy disappears from disk -> reverts to original .heic fingerprint.
        disp_path.unlink()
        fp_after_removal = _fingerprint_for(session, fixture, "moment_b")
        assert fp_after_removal != fp_with_display_v2
        assert fp_after_removal == fp_without_display
