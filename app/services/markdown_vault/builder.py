"""
Markdown vault builder.

Iterates a user's in-scope Moments in bounded chunks and emits
`VaultZipEntry` values for the whole vault: README, `Journiv.base`, stub
notes, and Moment notes with their media. It writes no files itself.
"""
from dataclasses import dataclass, field
from pathlib import Path
from typing import (
    TYPE_CHECKING,
    Any,
    Callable,
    Dict,
    Iterator,
    List,
    Optional,
    Set,
    Tuple,
)
from uuid import UUID

from sqlalchemy import or_
from sqlmodel import col, select

from app.core.access import journal_archived_for
from app.core.access.export import (
    ExportScope,
    journals_in_all_data,
    resolve_export_scope,
)
from app.core.config import settings
from app.core.time_utils import to_local, utc_now
from app.models.entry import Entry
from app.models.enums import ExportType, MediaType
from app.models.journal import Journal
from app.models.moment import Moment
from app.models.moment_person_link import MomentPersonLink
from app.models.moment_tag_link import MomentTagLink
from app.models.person import Person
from app.models.tag import Tag
from app.models.user import User
from app.services.markdown_vault import naming, stubs
from app.services.markdown_vault.bases import build_journiv_base
from app.services.markdown_vault.delta_markdown import (
    render_delta_to_markdown,
    render_plain_text_as_markdown,
)
from app.services.markdown_vault.fingerprint import (
    EntityFingerprintRef,
    GoalLogFingerprintInput,
    MediaFingerprintInput,
    MomentFingerprintInput,
    compute_fingerprint,
    resolve_media_content_identity,
)
from app.services.markdown_vault.frontmatter import (
    GoalRef,
    MomentFrontmatterInput,
    WikilinkRef,
)
from app.services.markdown_vault.media import (
    MediaNamingInput,
    build_media_filename_resolver,
    is_immich_link_only,
    media_vault_path,
    resolve_media_filenames,
)
from app.services.markdown_vault.note import (
    MomentNoteInput,
    TrailingMediaEntry,
    build_moment_note,
)
from app.services.markdown_vault.readme import build_vault_readme
from app.utils.import_export.zip_handler import VaultZipEntry

if TYPE_CHECKING:
    from app.services.export_service import ExportService

MOMENT_CHUNK_SIZE = 500


@dataclass(frozen=True)
class EntityRefs:
    """
    The cheap (no Delta rendering, no media file I/O) part of a Moment's
    frontmatter: every referenced entity resolved to its current name and
    stub path, plus the location/weather/title fields read straight off the
    row, as `MarkdownVaultBuilder._build_one_moment` uses it.
    """
    title: Optional[str]
    people: List[WikilinkRef] = field(default_factory=list)
    tags: List[WikilinkRef] = field(default_factory=list)
    moods: List[WikilinkRef] = field(default_factory=list)
    activities: List[WikilinkRef] = field(default_factory=list)
    primary_mood: Optional[WikilinkRef] = None
    goals: List[GoalRef] = field(default_factory=list)
    journal: Optional[WikilinkRef] = None
    prompt_text: Optional[str] = None
    location_label: Optional[str] = None
    location_name: Optional[str] = None
    weather: Optional[str] = None
    temperature_c: Optional[float] = None


def resolve_entity_refs(
    *,
    moment: Moment,
    entry: Optional[Entry],
    tags_for_moment: list,
    goal_logs_for_moment: list,
    people_ids_for_moment: list,
    mood_activity_links: list,
    person_by_id: Dict[UUID, Person],
    people_paths: Dict[UUID, str],
    tag_paths: Dict[UUID, str],
    journal_by_id: Dict[UUID, Journal],
    journal_paths: Dict[UUID, str],
    prefetch: dict,
) -> EntityRefs:
    people_refs = [
        WikilinkRef(person_id, person_by_id[person_id].name, people_paths[person_id])
        for person_id in people_ids_for_moment
        if person_id in person_by_id
    ]
    # A tag created after the export started has no note; leave it out like
    # a person who is not in `person_by_id`.
    tag_refs = [
        WikilinkRef(tag.id, tag.name, tag_paths[tag.id])
        for tag in tags_for_moment
        if tag.id in tag_paths
    ]

    moods: List[WikilinkRef] = []
    activities: List[WikilinkRef] = []
    for link in mood_activity_links:
        if link.mood_id:
            mood = prefetch["mood_map"].get(link.mood_id)
            if mood:
                moods.append(WikilinkRef(mood.id, mood.name, ""))
        if link.activity_id:
            activity = prefetch["activity_map"].get(link.activity_id)
            if activity:
                activities.append(WikilinkRef(activity.id, activity.name, ""))

    primary_mood_ref = None
    if moment.primary_mood_id:
        mood = prefetch["mood_map"].get(moment.primary_mood_id)
        if mood:
            primary_mood_ref = WikilinkRef(mood.id, mood.name, "")

    goal_refs = [GoalRef(goal.id, goal.title) for _log, goal in goal_logs_for_moment]

    journal_ref = None
    if entry is not None:
        journal = journal_by_id.get(entry.journal_id)
        if journal is not None:
            journal_ref = WikilinkRef(journal.id, journal.title, journal_paths[journal.id])

    prompt_text = moment.prompt.text if moment.prompt else None

    location_json = moment.location_json if isinstance(moment.location_json, dict) else {}
    location_label = None
    for key in ("name", "locality", "admin_area", "country"):
        value = location_json.get(key)
        if isinstance(value, str) and value.strip():
            location_label = value.strip()
            break
    location_name = location_json.get("name") if isinstance(location_json.get("name"), str) else None

    weather_json = moment.weather_json if isinstance(moment.weather_json, dict) else {}
    weather = weather_json.get("condition") or moment.weather_summary
    temperature_c = weather_json.get("temp_c")

    title = entry.title if entry is not None else None

    return EntityRefs(
        title=title,
        people=people_refs,
        tags=tag_refs,
        moods=moods,
        activities=activities,
        primary_mood=primary_mood_ref,
        goals=goal_refs,
        journal=journal_ref,
        prompt_text=prompt_text,
        location_label=location_label,
        location_name=location_name,
        weather=weather,
        temperature_c=temperature_c,
    )


class MarkdownVaultBuilder:
    """Builds the Markdown vault entries for one export run."""

    def __init__(
        self,
        export_service: "ExportService",
        user_id: UUID,
        *,
        export_type: ExportType,
        journal_ids: Optional[List[str]] = None,
        include_media: bool = True,
        include_immich_originals: bool = True,
        generate_stubs: bool = True,
        generate_base: bool = True,
        generate_readme: bool = True,
        include_drafts: bool = True,
        include_archived: bool = True,
        include_entryless: bool = True,
    ) -> None:
        self.export_service = export_service
        self.db = export_service.db
        self.user_id = user_id
        self.export_type = export_type
        self.journal_ids = [UUID(jid) for jid in journal_ids] if journal_ids else None
        self.include_media = include_media
        self.include_immich_originals = include_immich_originals
        self.generate_stubs = generate_stubs
        self.generate_base = generate_base
        self.generate_readme = generate_readme
        # Markdown Sync's scope switches; an export always includes everything.
        self.include_drafts = include_drafts
        self.include_archived = include_archived
        self.include_entryless = include_entryless

        self.warnings: List[str] = []
        self.stats: Dict[str, Any] = {"note_count": 0, "stub_count": 0, "media_count": 0}
        # Journals a sync target names that the user can no longer export
        # are skipped, with a warning, instead of failing the run.
        self.skip_unavailable_journals = False
        self.skipped_journal_ids: List[UUID] = []
        # Journal notes a sync leaves in the folder though the journal is out
        # of scope: another journal must not be given the same name.
        self.reserved_journal_names: List[naming.StubNamingInput] = []
        self._scope: Optional[ExportScope] = None
        self._author_names: Dict[UUID, str] = {}

        self._prepared = False
        self.people: List[Person] = []
        self.tags: List[Tag] = []
        self.journals: List[Journal] = []
        self.person_by_id: Dict[UUID, Person] = {}
        self.journal_by_id: Dict[UUID, Journal] = {}
        self.people_paths: Dict[UUID, str] = {}
        self.tag_paths: Dict[UUID, str] = {}
        self.journal_paths: Dict[UUID, str] = {}
        self.moment_paths: Dict[UUID, str] = {}

    def prepare(self) -> None:
        """
        Resolve People/Tags/Journals, their stub paths, and every in-scope
        Moment's note path, caching them as instance state. `build()` calls
        this itself.
        """
        if self._prepared:
            return
        self.people, self.tags, self.journals = self._load_entities()
        self.person_by_id = {p.id: p for p in self.people}
        self.journal_by_id = {j.id: j for j in self.journals}
        self.people_paths = naming.resolve_stub_paths(
            [naming.StubNamingInput(p.id, p.name) for p in self.people], folder="People"
        )
        self.tag_paths = naming.resolve_stub_paths(
            [naming.StubNamingInput(t.id, t.name) for t in self.tags], folder="Tags"
        )
        self.journal_paths = naming.resolve_stub_paths(
            [naming.StubNamingInput(j.id, j.title) for j in self.journals]
            + [r for r in self.reserved_journal_names if r.entity_id not in self.journal_by_id],
            folder="Journals",
        )
        self.moment_paths = self._resolve_moment_paths()
        self._prepared = True

    # -- scope and entity loading ------------------------------------------

    @property
    def scope(self) -> ExportScope:
        """Who and what may be included. Checked again before each chunk."""
        return self._scope if self._scope is not None else self._resolve_scope()

    def _resolve_scope(self) -> ExportScope:
        # A sync run warns about journals it skips; an export leaves them
        # out (the request was checked when the job was created)
        skipped: List[UUID] = []
        self._scope = resolve_export_scope(
            self.db,
            self.user_id,
            self.journal_ids if self.export_type == ExportType.JOURNAL else None,
            skipped=skipped,
        )
        for journal_id in skipped if self.skip_unavailable_journals else []:
            if journal_id in self.skipped_journal_ids:
                continue
            self.skipped_journal_ids.append(journal_id)
            self.warnings.append(
                f"Journal {journal_id} was skipped: you can no longer see or export it. "
                "Notes already in the folder were kept."
            )
        return self._scope

    def _other_author_name(self, author_id: UUID) -> Optional[str]:
        """The author's name for another member's Moment, else None."""
        if author_id == self.user_id:
            return None
        if author_id not in self._author_names:
            self._author_names[author_id] = (
                self.db.execute(select(col(User.name)).where(col(User.id) == author_id)).scalar_one_or_none()
                or "Former member"
            )
        return self._author_names[author_id]

    def _scoped_moment_query(self):
        """The in-scope Moments' id, time and timezone, and their Entry's title."""
        query = (
            select(Moment.id, Moment.logged_at_utc, Moment.logged_timezone, Entry.title)
            .outerjoin(Entry, col(Entry.moment_id) == col(Moment.id))
            .where(self.scope.moments())
        )
        if not self.include_entryless:
            query = query.where(col(Entry.id).is_not(None))
        if not self.include_drafts:
            query = query.where(or_(col(Entry.id).is_(None), col(Entry.is_draft).is_(False)))
        if not self.include_archived:
            query = query.outerjoin(Journal, col(Journal.id) == col(Entry.journal_id)).where(
                or_(col(Journal.id).is_(None), journal_archived_for(self.user_id).is_(False))
            )
        return query

    def moment_ids_still_in_scope(self, moment_ids: List[UUID]) -> Set[UUID]:
        """
        Of `moment_ids`, those still in scope now: a Moment can become a
        draft, or its journal archived, after the run listed it. The user may
        also have lost the right to export other members' entries.
        """
        if not moment_ids:
            return set()
        self._resolve_scope()
        query = self._scoped_moment_query().where(col(Moment.id).in_(moment_ids))
        return {row[0] for row in self.db.execute(query).all()}

    def _resolve_moment_paths(self) -> Dict[UUID, str]:
        """
        One narrow pass over every in-scope Moment (id, occurred timestamp,
        timezone, and its Entry's title), so the basename collision rule
        (FORMAT.md §2) can be applied across the whole scope before any chunk
        is rendered — never one chunk deciding a path that a later chunk
        could collide with unnoticed. The title comes from the same query,
        not an IN list of every id, which databases cap at tens of thousands.
        """
        rows = self.db.execute(self._scoped_moment_query()).all()
        if not rows:
            return {}

        naming_inputs = []
        for moment_id, logged_at_utc, logged_timezone, title in rows:
            local_dt = to_local(logged_at_utc, logged_timezone)
            naming_inputs.append(
                naming.MomentNamingInput(
                    moment_id=moment_id,
                    occurred_date=local_dt.date(),
                    occurred_time=local_dt.time(),
                    title=title or None,
                )
            )
        return naming.resolve_moment_paths(naming_inputs)

    def _validate_media_relpath(self, rel_path: str, author_id: UUID) -> Tuple[Optional[Path], Optional[str]]:
        """
        Resolve `rel_path` under `settings.media_root`, rejecting escapes, the
        top-level UUID folder of anyone but the Moment's author, and
        non-existent/non-file paths.
        """
        media_root = Path(settings.media_root).resolve()
        resolved = (media_root / rel_path).resolve()
        if not resolved.is_relative_to(media_root):
            return None, "outside"
        # Media lives in {user_id}/..., except in old installs' shared folders.
        top_folder = resolved.relative_to(media_root).parts[:1]
        try:
            folder_user_id = UUID(top_folder[0]) if top_folder else None
        except ValueError:
            folder_user_id = None
        if folder_user_id is not None and folder_user_id != author_id:
            return None, "other_user"
        if not resolved.is_file():
            return None, "missing"
        return resolved, None

    @staticmethod
    def _detect_display_extension(path: Path) -> Optional[str]:
        """
        Inspect the leading bytes of a stored display copy and return the
        extension matching its actual image format, or None when unrecognized.
        Immich defaults to JPEG previews stored at `*_display.webp`, so trusting
        the path suffix alone would mislabel JPEG bytes as `.webp`.
        """
        try:
            with path.open("rb") as fh:
                header = fh.read(12)
        except OSError:
            return None
        if len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WEBP":
            return ".webp"
        if len(header) >= 3 and header[:3] == b"\xff\xd8\xff":
            return ".jpg"
        if len(header) >= 8 and header[:8] == b"\x89PNG\r\n\x1a\n":
            return ".png"
        return None

    def _usable_display_path(self, moment: Moment, media: Any) -> Optional[Tuple[Path, str]]:
        """
        Return `(resolved_path, extension)` for a validated on-disk display copy
        (e.g. `*_display.webp` for HEIC/HEIF photos) when safe, present, and of
        a recognized image format, else None so callers fall back to the
        original `file_path`.
        """
        if media.media_type != MediaType.IMAGE:
            return None
        if not media.file_path or not media.display_path:
            return None
        resolved, error_kind = self._validate_media_relpath(media.display_path, moment.user_id)
        if error_kind is not None or resolved is None:
            return None
        ext = self._detect_display_extension(resolved)
        if ext is None:
            return None
        return resolved, ext

    def _local_media_path(self, moment: Moment, media: Any) -> Optional[Path]:
        """
        The media file to copy into the vault, or None with a warning when the
        stored path is missing, leaves the media folder, or sits in the folder
        of anyone but the Moment's author (another member, in a shared
        journal). Stored paths come from imports too, so they are checked.
        """
        moment_id = moment.id
        if not media.file_path:
            self.warnings.append(f"Moment {moment_id}: media {media.id} has no file and was left out.")
            return None
        resolved, error_kind = self._validate_media_relpath(media.file_path, moment.user_id)
        if error_kind == "outside":
            self.warnings.append(
                f"Moment {moment_id}: media {media.id} is outside the media folder and was left out."
            )
            return None
        if error_kind == "other_user":
            self.warnings.append(
                f"Moment {moment_id}: media {media.id} belongs to another user and was left out."
            )
            return None
        if error_kind == "missing":
            self.warnings.append(
                f"Moment {moment_id}: media {media.id} is missing from disk and was left out."
            )
            return None
        return resolved

    def _load_entities(self):
        people_query = select(Person).where(col(Person.user_id) == self.user_id)
        tags_query = select(Tag).where(col(Tag.user_id) == self.user_id)
        if not self.scope.all_data:
            # A journal's vault names only the people and tags its Moments
            # use, so sharing it doesn't reveal the rest of the user's list.
            scoped_ids = (
                select(Moment.id)
                .outerjoin(Entry, col(Entry.moment_id) == col(Moment.id))
                .where(self.scope.moments())
            )
            people_query = people_query.where(
                col(Person.id).in_(
                    select(MomentPersonLink.person_id).where(col(MomentPersonLink.moment_id).in_(scoped_ids))
                )
            )
            tags_query = tags_query.where(
                col(Tag.id).in_(
                    select(MomentTagLink.tag_id).where(col(MomentTagLink.moment_id).in_(scoped_ids))
                )
            )
        people = list(self.db.execute(people_query).scalars().all())
        tags = list(self.db.execute(tags_query).scalars().all())
        if self.scope.all_data:
            journals_query = select(Journal).where(journals_in_all_data(self.user_id))
        else:
            journals_query = select(Journal).where(col(Journal.id).in_(self.scope.journal_ids))
        if not self.include_archived:
            journals_query = journals_query.where(journal_archived_for(self.user_id).is_(False))
        journals = list(self.db.execute(journals_query).scalars().all())
        return people, tags, journals

    # -- fingerprinting (Markdown Sync) ----------------------------------------------

    @staticmethod
    def _media_source_available(media) -> bool:
        if not media.file_path:
            return False
        try:
            return (Path(settings.media_root) / media.file_path).is_file()
        except OSError:
            return False

    @staticmethod
    def _stat_path(path: Path) -> Optional[Tuple[int, int]]:
        """`(st_size, st_mtime_ns)` of a file path, or None if unreadable."""
        try:
            stat_result = path.stat()
        except OSError:
            return None
        return (stat_result.st_size, stat_result.st_mtime_ns)

    @staticmethod
    def _stat_media_source(media) -> Optional[Tuple[int, int]]:
        """`(st_size, st_mtime_ns)` of a local media file, or None if unreadable."""
        if not media.file_path:
            return None
        return MarkdownVaultBuilder._stat_path(Path(settings.media_root) / media.file_path)

    def compute_moment_fingerprint(
        self,
        *,
        moment: Moment,
        entry: Optional[Entry],
        media_rows: list,
        tags_for_moment: list,
        goal_logs_for_moment: list,
        people_ids_for_moment: list,
        mood_activity_links: list,
        prefetch: dict,
        config_generation: int,
    ) -> str:
        """
        The render-input fingerprint Markdown Sync uses to skip unchanged Moments.
        Reads only already-loaded rows and, for a media row with no
        checksum, `stat`s its source file — it never calls the Delta
        renderer or resolves/copies media, which is what makes fingerprinting
        cheap enough to run before deciding whether to render at all.
        """
        refs = resolve_entity_refs(
            moment=moment,
            entry=entry,
            tags_for_moment=tags_for_moment,
            goal_logs_for_moment=goal_logs_for_moment,
            people_ids_for_moment=people_ids_for_moment,
            mood_activity_links=mood_activity_links,
            person_by_id=self.person_by_id,
            people_paths=self.people_paths,
            tag_paths=self.tag_paths,
            journal_by_id=self.journal_by_id,
            journal_paths=self.journal_paths,
            prefetch=prefetch,
        )

        media_inputs_list: List[MediaFingerprintInput] = []
        for media in media_rows:
            display = self._usable_display_path(moment, media)
            display_file = display[0] if display is not None else None
            display_available = display_file is not None
            if display_file is not None:
                source_available = True
                content_identity = resolve_media_content_identity(
                    checksum=None,
                    source_stat=self._stat_path(display_file),
                    external_asset_id=media.external_asset_id,
                    external_created_at=media.external_created_at,
                )
            else:
                source_available = self._media_source_available(media)
                content_identity = resolve_media_content_identity(
                    checksum=media.checksum,
                    source_stat=(
                        self._stat_media_source(media) if not media.checksum else None
                    ),
                    external_asset_id=media.external_asset_id,
                    external_created_at=media.external_created_at,
                )
            media_inputs_list.append(
                MediaFingerprintInput(
                    media_id=media.id,
                    media_type=media.media_type.value,
                    file_path=media.file_path,
                    display_path=media.display_path,
                    original_filename=media.original_filename,
                    mime_type=media.mime_type,
                    alt_text=media.alt_text,
                    upload_status=media.upload_status.value,
                    external_provider=media.external_provider,
                    external_asset_id=media.external_asset_id,
                    content_identity=content_identity,
                    source_available=source_available,
                    display_available=display_available,
                )
            )
        media_inputs = tuple(media_inputs_list)

        def _entity_ref(ref: WikilinkRef) -> EntityFingerprintRef:
            return EntityFingerprintRef(ref.entity_id, ref.name, ref.stub_path)

        def _optional_entity_ref(ref: Optional[WikilinkRef]) -> Optional[EntityFingerprintRef]:
            return _entity_ref(ref) if ref else None

        fingerprint_input = MomentFingerprintInput(
            moment_id=moment.id,
            logged_at_utc=moment.logged_at_utc,
            logged_date_tz=moment.logged_date_tz,
            logged_timezone=moment.logged_timezone,
            note=moment.note,
            primary_mood_id=moment.primary_mood_id,
            prompt_id=moment.prompt_id,
            is_pinned=moment.is_pinned,
            media_count=moment.media_count,
            latitude=moment.latitude,
            longitude=moment.longitude,
            location_json=moment.location_json if isinstance(moment.location_json, dict) else None,
            weather_json=moment.weather_json if isinstance(moment.weather_json, dict) else None,
            weather_summary=moment.weather_summary,
            entry_id=entry.id if entry is not None else None,
            entry_title=entry.title if entry is not None else None,
            entry_journal_id=entry.journal_id if entry is not None else None,
            entry_is_draft=entry.is_draft if entry is not None else None,
            entry_content_delta=entry.content_delta if entry is not None else None,
            media=media_inputs,
            people=tuple(_entity_ref(r) for r in refs.people),
            tags=tuple(_entity_ref(r) for r in refs.tags),
            moods=tuple(_entity_ref(r) for r in refs.moods),
            activities=tuple(_entity_ref(r) for r in refs.activities),
            journal=_optional_entity_ref(refs.journal),
            primary_mood=_optional_entity_ref(refs.primary_mood),
            goal_logs=tuple(
                GoalLogFingerprintInput(
                    goal_log_id=log.id,
                    goal_id=goal.id,
                    goal_title=goal.title,
                    count=log.count,
                    status=log.status.value,
                )
                for log, goal in goal_logs_for_moment
            ),
            prompt_text=refs.prompt_text,
            author_name=self._other_author_name(moment.user_id),
            config_generation=config_generation,
        )
        return compute_fingerprint(fingerprint_input)

    # -- top-level build -----------------------------------------------------

    def build(self, *, cancellation_check: Optional[Callable[[], None]] = None) -> Iterator[VaultZipEntry]:
        generated_at = utc_now()

        if self.generate_readme:
            yield VaultZipEntry(path="README.md", content=build_vault_readme(generated_at=generated_at))

        if self.generate_base:
            try:
                yield VaultZipEntry(path="Journiv.base", content=build_journiv_base())
            except Exception as exc:  # isolated, failure-tolerant (FORMAT.md §8)
                self.warnings.append(f"Could not generate Journiv.base: {exc}")

        self.prepare()

        if self.generate_stubs:
            for person in self.people:
                yield VaultZipEntry(
                    path=self.people_paths[person.id],
                    content=stubs.build_person_stub(
                        stubs.PersonStubInput(person.id, person.name, person.nickname)
                    ),
                )
                self.stats["stub_count"] += 1
            for tag in self.tags:
                yield VaultZipEntry(
                    path=self.tag_paths[tag.id],
                    content=stubs.build_tag_stub(stubs.TagStubInput(tag.id, tag.name)),
                )
                self.stats["stub_count"] += 1
            for journal in self.journals:
                yield VaultZipEntry(
                    path=self.journal_paths[journal.id],
                    content=stubs.build_journal_stub(stubs.JournalStubInput(journal.id, journal.title)),
                )
                self.stats["stub_count"] += 1

        moment_ids_ordered = sorted(self.moment_paths.keys(), key=lambda moment_id: str(moment_id))

        if cancellation_check is not None:
            cancellation_check()

        for chunk_start in range(0, len(moment_ids_ordered), MOMENT_CHUNK_SIZE):
            chunk_ids = moment_ids_ordered[chunk_start : chunk_start + MOMENT_CHUNK_SIZE]
            yield from self._build_chunk(chunk_ids, cancellation_check=cancellation_check)
            if cancellation_check is not None:
                cancellation_check()

    # -- per-chunk / per-moment rendering -------------------------------------

    def _build_chunk(
        self,
        chunk_ids: List[UUID],
        *,
        cancellation_check: Optional[Callable[[], None]],
    ) -> Iterator[VaultZipEntry]:
        moments = list(
            self.db.execute(select(Moment).where(col(Moment.id).in_(chunk_ids))).scalars().all()
        )
        prefetch = self.export_service._build_moment_prefetch(moments, include_media=True)
        extra = self.export_service._build_tags_and_goals_prefetch(chunk_ids, self.user_id)

        media_since_check = 0
        for moment in moments:
            entry = prefetch["entry_map"].get(moment.id)
            media_rows = sorted(
                prefetch["media_map"].get(moment.id, []), key=lambda m: str(m.id)
            )
            tags_for_moment = extra["tags_by_moment"].get(moment.id, [])
            goal_logs_for_moment = extra["goal_logs_by_moment"].get(moment.id, [])
            people_ids_for_moment = prefetch["people_links_by_moment"].get(moment.id, [])
            mood_activity_links = prefetch["links_by_moment"].get(moment.id, [])

            note_entry, media_entries = self._build_one_moment(
                moment=moment,
                entry=entry,
                media_rows=media_rows,
                tags_for_moment=tags_for_moment,
                goal_logs_for_moment=goal_logs_for_moment,
                people_ids_for_moment=people_ids_for_moment,
                mood_activity_links=mood_activity_links,
                moment_path=self.moment_paths[moment.id],
                prefetch=prefetch,
            )
            yield note_entry
            self.stats["note_count"] += 1

            for media_entry in media_entries:
                yield media_entry
                self.stats["media_count"] += 1
                media_since_check += 1
                if cancellation_check is not None and media_since_check % 25 == 0:
                    cancellation_check()

    def _build_one_moment(
        self,
        *,
        moment: Moment,
        entry: Optional[Entry],
        media_rows: list,
        tags_for_moment: list,
        goal_logs_for_moment: list,
        people_ids_for_moment: list,
        mood_activity_links: list,
        moment_path: str,
        prefetch: dict,
    ):
        local_dt = to_local(moment.logged_at_utc, moment.logged_timezone)

        # -- media: resolve filenames within this Moment's folder, stream files --
        media_zip_entries: List[VaultZipEntry] = []
        filenames_by_id: Dict[str, str] = {}
        all_media_entries: List[TrailingMediaEntry] = []

        if self.include_media and media_rows:
            resolvable = [
                m for m in media_rows if not is_immich_link_only(
                    external_provider=m.external_provider, file_path=m.file_path
                )
            ]
            display_by_id: Dict[UUID, Path] = {}
            naming_inputs: List[MediaNamingInput] = []
            for m in resolvable:
                display = self._usable_display_path(moment, m)
                if display is not None:
                    display_file, override_ext = display
                    display_by_id[m.id] = display_file
                else:
                    override_ext = None
                naming_inputs.append(
                    MediaNamingInput(
                        media_id=m.id,
                        original_filename=m.original_filename,
                        mime_type=m.mime_type,
                        override_extension=override_ext,
                    )
                )
            resolved_names = resolve_media_filenames(naming_inputs)
            for media in media_rows:
                if is_immich_link_only(external_provider=media.external_provider, file_path=media.file_path):
                    label = media.original_filename or f"{media.media_type.value} from Immich"
                    all_media_entries.append(
                        TrailingMediaEntry(
                            str(media.id),
                            unavailable_label=f"{label} (Immich original not included)",
                        )
                    )
                    self.warnings.append(
                        f"Moment {moment.id}: Immich-linked media {media.id} has no local file "
                        "and was not embedded; original was not fetched."
                    )
                    continue

                filename = resolved_names.get(media.id)
                if filename is None:
                    continue
                source_path = display_by_id.get(media.id) or self._local_media_path(moment, media)
                if source_path is None:
                    continue
                filenames_by_id[str(media.id)] = filename
                vault_path = media_vault_path(moment.id, filename)
                all_media_entries.append(TrailingMediaEntry(str(media.id), vault_path=vault_path))
                media_zip_entries.append(VaultZipEntry(path=vault_path, source_path=source_path))

        # -- body: Delta prose, or plain note text, or nothing --
        embedded_media_ids: frozenset = frozenset()
        body_markdown = ""
        suppress = {"image", "video", "audio"} if not self.include_media else None
        if entry is not None and entry.content_delta:
            resolver = build_media_filename_resolver(filenames_by_id)
            delta_result = render_delta_to_markdown(
                entry.content_delta,
                moment_id=moment.id,
                media_filename_resolver=resolver,
                suppress_media_types=suppress,
            )
            body_markdown = delta_result.markdown
            embedded_media_ids = delta_result.embedded_media_ids
            self.warnings.extend(delta_result.warnings)
        elif moment.note:
            body_markdown = render_plain_text_as_markdown(moment.note)

        if not self.include_media:
            all_media_entries = []
            media_zip_entries = []

        refs = resolve_entity_refs(
            moment=moment,
            entry=entry,
            tags_for_moment=tags_for_moment,
            goal_logs_for_moment=goal_logs_for_moment,
            people_ids_for_moment=people_ids_for_moment,
            mood_activity_links=mood_activity_links,
            person_by_id=self.person_by_id,
            people_paths=self.people_paths,
            tag_paths=self.tag_paths,
            journal_by_id=self.journal_by_id,
            journal_paths=self.journal_paths,
            prefetch=prefetch,
        )

        frontmatter_input = MomentFrontmatterInput(
            moment_id=moment.id,
            entry_id=entry.id if entry is not None else None,
            journal=refs.journal,
            title=refs.title,
            occurred_at=local_dt,
            occurred_date=local_dt.date(),
            timezone=moment.logged_timezone,
            primary_mood=refs.primary_mood,
            moods=refs.moods,
            activities=refs.activities,
            people=refs.people,
            tags=refs.tags,
            goals=refs.goals,
            prompt_id=moment.prompt_id,
            prompt_text=refs.prompt_text,
            location_label=refs.location_label,
            location_name=refs.location_name,
            latitude=moment.latitude,
            longitude=moment.longitude,
            weather=refs.weather,
            temperature_c=refs.temperature_c,
            pinned=moment.is_pinned,
            author=self._other_author_name(moment.user_id),
            is_draft=entry.is_draft if entry is not None else None,
            media_count=moment.media_count,
            created_at=moment.created_at,
            updated_at=moment.updated_at,
        )

        note_content = build_moment_note(
            MomentNoteInput(
                frontmatter=frontmatter_input,
                title=refs.title,
                occurred_at=local_dt,
                body_markdown=body_markdown,
                embedded_media_ids=embedded_media_ids,
                all_media=tuple(all_media_entries),
            )
        )

        return VaultZipEntry(path=moment_path, content=note_content), media_zip_entries
