"""
Journal PDF builder.

Turns each in-scope journal into one PDF: a cover page, then every entry
oldest-first, each rendered through the same per-entry path the Reader's
single-entry PDF uses. WeasyPrint holds a document's whole HTML tree in memory
before writing, so a journal is built and written in one call and a journal
over `pdf_export_max_entries_per_journal` is skipped rather than risking the
worker. Photos are handed to WeasyPrint as JPEG, which it embeds without
holding the decoded image (see `PDFMediaSources(printable_dir=...)`).
"""
import gc
import re
import shutil
import unicodedata
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional
from uuid import UUID

from sqlalchemy import func
from sqlalchemy.orm import Session, selectinload
from sqlmodel import col, select

from app.core.access import moment_record_owned_by, visible_journal_ids
from app.core.access.export import ExportScope, resolve_export_scope
from app.core.config import settings
from app.core.logging_config import log_info
from app.core.time_utils import to_local, utc_now
from app.models.entry import Entry
from app.models.enums import ExportType
from app.models.journal import Journal
from app.models.moment import Moment, MomentMedia
from app.models.mood import Mood
from app.models.user import User, UserSettings
from app.services.pdf_media import PDFMediaSources
from app.services.pdf_service import (
    EntryPDFService,
    PDFService,
)

# Entries fetched and rendered per round trip. The progress callback commits
# (and so expires) the session between chunks, never inside one.
ENTRY_CHUNK_SIZE = 100

ENTRYLESS_TITLE = "Moments without an entry"
ENTRYLESS_DESCRIPTION = "Moments you logged without writing an entry."


# Bytes for a PDF's filename stem, leaving room for "-N" and ".pdf".
FILENAME_STEM_MAX_BYTES = 200


class PDFExportError(Exception):
    """Nothing could be exported. The message is shown to the user."""


@dataclass(frozen=True)
class RenderedPDF:
    """One finished PDF on disk, and the name it should carry in a download."""
    title: str
    path: Path
    filename_stem: str
    entry_count: int


@dataclass(frozen=True)
class _Document:
    """What one PDF will contain. `journal_id=None` is the entry-less Moments PDF."""
    journal_id: Optional[UUID]
    title: str
    description: Optional[str]
    entry_count: int


@dataclass
class _Chunk:
    """Pre-rendered entries for one round trip, plus the dates they span."""
    entries: List[Dict[str, Any]] = field(default_factory=list)
    first_date: Optional[date] = None
    last_date: Optional[date] = None


class JournalPDFBuilder:
    """Builds one PDF per in-scope journal (plus, optionally, one for entry-less Moments)."""

    def __init__(
        self,
        db: Session,
        user_id: UUID,
        *,
        export_type: ExportType,
        journal_ids: Optional[List[str]] = None,
        include_media: bool = True,
        include_entryless: bool = False,
        start_date: Optional[date] = None,
        end_date: Optional[date] = None,
        max_entries_per_journal: Optional[int] = None,
    ):
        if start_date is not None and end_date is not None and start_date > end_date:
            raise ValueError("start_date must be before or equal to end_date")
        self.db = db
        self.user_id = user_id
        self.export_type = export_type
        self.journal_ids = [UUID(str(jid)) for jid in journal_ids] if journal_ids else None
        self.include_media = include_media
        # Entry-less Moments belong to no journal, so only an everything-scope
        # export has somewhere to put them.
        self.include_entryless = include_entryless and export_type == ExportType.FULL
        self.start_date = start_date
        self.end_date = end_date
        self.max_entries = (
            max_entries_per_journal
            if max_entries_per_journal is not None
            else settings.pdf_export_max_entries_per_journal
        )
        self.pdf_service = PDFService()
        self._scope: Optional[ExportScope] = None
        self._author_names: Dict[UUID, str] = {}
        self._entry_pdf: Optional[EntryPDFService] = None
        # The media the PDF being rendered may load; one per PDF.
        self._media_sources = PDFMediaSources()
        self.exported_on = to_local(utc_now(), self._user_timezone()).strftime("%B %d, %Y")

        self.warnings: List[str] = []
        # Documents that passed the size limit after planning.
        self._grown_past_cap: List[str] = []
        self.stats: Dict[str, Any] = {
            "journal_count": 0,
            "entry_count": 0,
            "moment_count": 0,
            "empty_journal_count": 0,
            "skipped_journal_count": 0,
        }

    def _user_timezone(self) -> Optional[str]:
        """The user's timezone, so the cover's export date is their date."""
        try:
            return self.db.execute(
                select(UserSettings.time_zone).where(col(UserSettings.user_id) == self.user_id)
            ).scalar_one_or_none()
        except Exception:  # noqa: BLE001 - the date falls back to UTC
            return None

    @property
    def entry_pdf(self) -> EntryPDFService:
        """Media/attachment helpers, built on first use: it prepares the media root."""
        if self._entry_pdf is None:
            self._entry_pdf = EntryPDFService(self.db)  # type: ignore[arg-type]
        return self._entry_pdf

    # -- planning ------------------------------------------------------------

    @property
    def scope(self) -> ExportScope:
        """Who and what may be included, checked once per run."""
        if self._scope is None:
            self._scope = resolve_export_scope(
                self.db,
                self.user_id,
                self.journal_ids if self.export_type == ExportType.JOURNAL else None,
                # Unavailable journals have nothing to export (the request was
                # checked when the job was created)
                skipped=[],
            )
        return self._scope

    def _resolve_journals(self) -> List[Journal]:
        if self.scope.all_data:
            query = select(Journal).where(col(Journal.id).in_(visible_journal_ids(self.user_id)))
        else:
            query = select(Journal).where(col(Journal.id).in_(self.scope.journal_ids))
        query = query.order_by(col(Journal.title), col(Journal.id))
        return list(self.db.execute(query).scalars().all())

    def _other_author_name(self, author_id: UUID) -> Optional[str]:
        if author_id == self.user_id:
            return None
        if author_id not in self._author_names:
            self._author_names[author_id] = (
                self.db.execute(select(col(User.name)).where(col(User.id) == author_id)).scalar_one_or_none()
                or "Former member"
            )
        return self._author_names[author_id]

    def _date_range_filters(self) -> tuple[Any, ...]:
        """Inclusive filters against each moment's user-local calendar date."""
        clauses: List[Any] = []
        if self.start_date is not None:
            clauses.append(col(Moment.logged_date_tz) >= self.start_date)
        if self.end_date is not None:
            clauses.append(col(Moment.logged_date_tz) <= self.end_date)
        return tuple(clauses)

    def _count_journal_entries(self, journal_id: UUID) -> int:
        query = select(func.count(col(Entry.id))).where(
            col(Entry.journal_id) == journal_id, self.scope.entries()
        )
        date_filters = self._date_range_filters()
        if date_filters:
            query = query.join(Moment, col(Moment.id) == col(Entry.moment_id)).where(*date_filters)
        return int(self.db.execute(query).scalar_one() or 0)

    def _entryless_filter(self):
        """Moments of this user that no Entry hangs off (quick logs are only
        ever their author's)."""
        return (
            moment_record_owned_by(self.user_id),
            ~select(Entry.id).where(col(Entry.moment_id) == col(Moment.id)).exists(),
            *self._date_range_filters(),
        )

    def _count_entryless_moments(self) -> int:
        return int(
            self.db.execute(
                select(func.count(Moment.id)).where(*self._entryless_filter())
            ).scalar_one()
            or 0
        )

    def _plan(self) -> tuple[List[_Document], List[str]]:
        """
        Decide what gets rendered, before rendering anything. Returns the
        documents to build and, for the over-cap ones, why nothing was built
        (kept separate from `self.warnings` so a total failure can say more).
        """
        documents: List[_Document] = []
        over_cap: List[str] = []

        for journal in self._resolve_journals():
            count = self._count_journal_entries(journal.id)
            if count == 0:
                # A cover page and nothing else is noise, not a document.
                self.stats["empty_journal_count"] += 1
                continue
            if count > self.max_entries:
                over_cap.append(self._over_cap_message(journal.title, count))
                continue
            documents.append(_Document(journal.id, journal.title, journal.description, count))

        if self.include_entryless:
            count = self._count_entryless_moments()
            if count > self.max_entries:
                over_cap.append(self._over_cap_message(ENTRYLESS_TITLE, count))
            elif count:
                documents.append(_Document(None, ENTRYLESS_TITLE, ENTRYLESS_DESCRIPTION, count))

        self.stats["skipped_journal_count"] = len(over_cap)
        return documents, over_cap

    def _over_cap_message(self, title: str, count: int) -> str:
        return (
            f"Skipped '{title}': {count} entries exceeds the "
            f"{self.max_entries}-entry PDF export limit"
        )

    def _nothing_to_export(self, over_cap: List[str]) -> PDFExportError:
        if not over_cap:
            if self.start_date is not None or self.end_date is not None:
                return PDFExportError(
                    "There are no entries to export as PDF for the selected date range."
                )
            return PDFExportError("There are no entries to export as PDF.")
        detail = "; ".join(message.removeprefix("Skipped ") for message in over_cap)
        return PDFExportError(
            f"Nothing was exported. {detail}. "
            "Export fewer entries at a time, or raise PDF_EXPORT_MAX_ENTRIES_PER_JOURNAL."
        )

    # -- rendering -----------------------------------------------------------

    def build(
        self,
        work_dir: Path,
        *,
        cancellation_check: Optional[Callable[[], None]] = None,
        progress_callback: Optional[Callable[[int, int], None]] = None,
    ) -> List[RenderedPDF]:
        """
        Render every in-scope document into `work_dir`.

        Raises PDFExportError when no document could be produced. When some
        were skipped for size but others rendered, the skips are recorded in
        `self.warnings` and the caller ends the job as partial.
        """
        documents, over_cap = self._plan()
        self.warnings.extend(over_cap)
        if not documents:
            raise self._nothing_to_export(over_cap)

        total = sum(document.entry_count for document in documents)
        processed = 0
        if progress_callback is not None:
            progress_callback(0, total)

        rendered: List[RenderedPDF] = []
        for index, document in enumerate(documents):
            if cancellation_check is not None:
                cancellation_check()

            def on_progress(done_in_document: int, base: int = processed) -> None:
                if progress_callback is not None:
                    progress_callback(base + done_in_document, total)

            pdf = self._render_document(
                document,
                output_path=work_dir / f"{index:04d}.pdf",
                cancellation_check=cancellation_check,
                on_progress=on_progress,
            )
            processed += document.entry_count
            if pdf is None:
                continue
            rendered.append(pdf)
            # Count what was rendered: rows can be deleted while the job runs.
            if document.journal_id is None:
                self.stats["moment_count"] += pdf.entry_count
            else:
                self.stats["journal_count"] += 1
                self.stats["entry_count"] += pdf.entry_count

        if not rendered:
            raise self._nothing_to_export(over_cap + self._grown_past_cap)
        return self._with_unique_stems(rendered)

    def _render_document(
        self,
        document: _Document,
        *,
        output_path: Path,
        cancellation_check: Optional[Callable[[], None]],
        on_progress: Callable[[int], None],
    ) -> Optional[RenderedPDF]:
        """
        Render one document from the rows it holds now, or return None when
        it has none left or has grown past the size limit since planning.
        """
        # A fixed list of ids, taken once: paging with OFFSET would skip a
        # row after a deletion, and a growing journal could pass the limit.
        row_ids = self._document_row_ids(document)
        if len(row_ids) > self.max_entries:
            # The id list stops at limit + 1; count exactly for the warning.
            count = (
                self._count_entryless_moments()
                if document.journal_id is None
                else self._count_journal_entries(document.journal_id)
            )
            message = self._over_cap_message(document.title, count)
            self.warnings.append(message)
            self._grown_past_cap.append(message)
            self.stats["skipped_journal_count"] += 1
            return None
        if not row_ids:
            return None

        entries: List[Dict[str, Any]] = []
        images_dir = output_path.with_name(f"{output_path.stem}-images")
        self._media_sources = PDFMediaSources(
            self.entry_pdf.media_service.media_root, self.user_id, printable_dir=images_dir
        )
        first_date: Optional[date] = None
        last_date: Optional[date] = None

        for start in range(0, len(row_ids), ENTRY_CHUNK_SIZE):
            if cancellation_check is not None:
                cancellation_check()
            chunk = self._render_chunk(document, row_ids[start:start + ENTRY_CHUNK_SIZE])
            entries.extend(chunk.entries)
            first_date = min(filter(None, (first_date, chunk.first_date)), default=None)
            last_date = max(filter(None, (last_date, chunk.last_date)), default=None)
            # The callback commits the session, so it only runs between chunks.
            on_progress(min(start + ENTRY_CHUNK_SIZE, document.entry_count))

        if not entries:
            # Every row was deleted after the ids were read.
            self._media_sources = PDFMediaSources()
            shutil.rmtree(images_dir, ignore_errors=True)
            return None
        rendered_count = len(entries)

        if cancellation_check is not None:
            cancellation_check()

        with self._media_sources.immich_loop():
            self.pdf_service.generate_journal_pdf(
                output_path=output_path,
                title=document.title,
                description=document.description,
                entries=entries,
                date_range=self._cover_date_range(first_date, last_date),
                exported_on=self.exported_on,
                kind="entry" if document.journal_id else "moment",
                base_url=EntryPDFService._get_base_url(),
                media_sources=self._media_sources,
            )
        log_info(
            f"Rendered PDF for '{document.title}' ({rendered_count} entries)",
            user_id=str(self.user_id),
        )
        del entries
        self._media_sources = PDFMediaSources()
        shutil.rmtree(images_dir, ignore_errors=True)
        gc.collect()  # the document's HTML tree is the memory peak; release it before the next one

        return RenderedPDF(
            title=document.title,
            path=output_path,
            filename_stem=self._filename_stem(document.title),
            entry_count=rendered_count,
        )

    def _document_row_ids(self, document: _Document) -> List[UUID]:
        """The document's Entry ids (Moment ids for the entry-less PDF), in order."""
        if document.journal_id is None:
            query = (
                select(Moment.id)
                .where(*self._entryless_filter())
                .order_by(col(Moment.logged_at_utc), col(Moment.id))
            )
        else:
            query = (
                select(Entry.id)
                .join(Moment, col(Moment.id) == col(Entry.moment_id))
                .where(
                    col(Entry.journal_id) == document.journal_id,
                    self.scope.entries(),
                    *self._date_range_filters(),
                )
                .order_by(col(Moment.logged_at_utc), col(Entry.id))
            )
        # One more than the limit is enough to know it was passed.
        return list(self.db.execute(query.limit(self.max_entries + 1)).scalars())

    def _render_chunk(self, document: _Document, row_ids: List[UUID]) -> _Chunk:
        if document.journal_id is None:
            query = (
                select(Moment)
                .where(*self._entryless_filter(), col(Moment.id).in_(row_ids))
                .order_by(col(Moment.logged_at_utc), col(Moment.id))
                .options(selectinload(Moment.tags))  # type: ignore[arg-type]
            )
            moments = list(self.db.execute(query).scalars())
            pairs = [(None, moment) for moment in moments]
        else:
            query = (
                select(Entry, Moment)
                .join(Moment, col(Moment.id) == col(Entry.moment_id))
                .where(
                    col(Entry.journal_id) == document.journal_id,
                    col(Entry.id).in_(row_ids),
                    self.scope.entries(),
                    *self._date_range_filters(),
                )
                .order_by(col(Moment.logged_at_utc), col(Entry.id))
                .options(selectinload(Moment.tags))  # type: ignore[arg-type]
            )
            pairs = [(entry, moment) for entry, moment in self.db.execute(query).all()]

        media_by_moment = self._load_media([moment.id for _, moment in pairs])
        mood_names = (
            self._load_mood_names([moment.primary_mood_id for _, moment in pairs])
            if document.journal_id is None
            else {}
        )

        chunk = _Chunk()
        for entry, moment in pairs:
            chunk.entries.append(
                self._render_entry(
                    entry,
                    moment,
                    media_by_moment.get(moment.id, []),
                    mood_names.get(moment.primary_mood_id) if moment.primary_mood_id else None,
                )
            )
            logged = moment.logged_date_tz
            if logged is not None:
                chunk.first_date = logged if chunk.first_date is None else min(chunk.first_date, logged)
                chunk.last_date = logged if chunk.last_date is None else max(chunk.last_date, logged)
        return chunk

    def _load_media(self, moment_ids: List[UUID]) -> Dict[UUID, List[MomentMedia]]:
        if not self.include_media or not moment_ids:
            return {}
        rows = self.db.execute(
            select(MomentMedia)
            .where(col(MomentMedia.moment_id).in_(moment_ids))
            .order_by(col(MomentMedia.created_at), col(MomentMedia.id))
        ).scalars()
        grouped: Dict[UUID, List[MomentMedia]] = {}
        for media in rows:
            grouped.setdefault(media.moment_id, []).append(media)
        return grouped

    def _load_mood_names(self, mood_ids: List[Optional[UUID]]) -> Dict[UUID, str]:
        wanted = [mood_id for mood_id in mood_ids if mood_id]
        if not wanted:
            return {}
        return {
            mood_id: name
            for mood_id, name in self.db.execute(
                select(Mood.id, Mood.name).where(col(Mood.id).in_(wanted))
            ).all()
        }

    def _render_entry(
        self,
        entry: Optional[Entry],
        moment: Moment,
        media_items: List[MomentMedia],
        mood_name: Optional[str],
    ) -> Dict[str, Any]:
        date_str, tags_str, location_str = EntryPDFService._extract_moment_metadata(moment)
        delta = (entry.content_delta if entry else None) or {"ops": []}

        media_url_resolver: Optional[Callable[[str, str], str]] = None
        media_preview_resolver: Optional[Callable[[str, str], Optional[str]]] = None
        attachment_items: List[Dict[str, Any]] = []
        # Audio can't play on paper; the single-entry PDF drops it too.
        suppress = {"audio"} if self.include_media else {"image", "video", "audio"}

        if media_items:
            media_url_resolver = self.entry_pdf._build_media_url_resolver(
                media_items=media_items,
                user_id=self.user_id,
                sources=self._media_sources,
                author_id=moment.user_id,
            )
            thumbnail_resolver = self.entry_pdf._build_media_url_resolver(
                media_items=media_items,
                user_id=self.user_id,
                variant="thumbnail",
                sources=self._media_sources,
                author_id=moment.user_id,
            )
            media_preview_resolver = thumbnail_resolver
            attachment_items = self.entry_pdf._collect_attachment_items(
                delta_payload=delta,
                media_items=media_items,
                media_url_resolver=media_url_resolver,
                thumbnail_url_resolver=thumbnail_resolver,
            )

        content_html = (
            self.pdf_service.render_content_html(
                delta,
                media_url_resolver=media_url_resolver,
                suppress_media_types=suppress,
                media_preview_resolver=media_preview_resolver,
            )
            if entry is not None
            else ""
        )

        return {
            "title": entry.title if entry else None,
            # Another member's entry in a shared journal
            "author": self._other_author_name(entry.user_id) if entry else None,
            "date": date_str,
            "location": location_str,
            "tags": tags_str,
            "mood": mood_name,
            # An entry's Moment note is its own field; only a card has no body to show it in.
            "note": moment.note if entry is None else None,
            "content_html": content_html,
            "attachment_items": attachment_items,
        }

    # -- output naming ---------------------------------------------------------

    def _cover_date_range(self, first: Optional[date], last: Optional[date]) -> Optional[str]:
        """Use the requested range with day precision when filtered, else the entries' month span."""
        if self.start_date is not None and self.end_date is not None:
            start = self.start_date.strftime("%B %d, %Y")
            end = self.end_date.strftime("%B %d, %Y")
            return start if start == end else f"{start} – {end}"
        if self.start_date is not None:
            return f"From {self.start_date.strftime('%B %d, %Y')}"
        if self.end_date is not None:
            return f"Through {self.end_date.strftime('%B %d, %Y')}"
        return self._format_date_range(first, last)

    @staticmethod
    def _format_date_range(first: Optional[date], last: Optional[date]) -> Optional[str]:
        if first is None or last is None:
            return None
        start, end = first.strftime("%B %Y"), last.strftime("%B %Y")
        return start if start == end else f"{start} – {end}"

    @staticmethod
    def _filename_stem(title: str) -> str:
        """
        A journal title as a filename. Letters of any script are kept, since
        zip entries and the download header both carry UTF-8 names; slashes
        become word breaks, not path parts.
        """
        name = unicodedata.normalize("NFC", title)
        name = re.sub(r"[\x00-\x1f\x7f]+", "", name).replace("..", "_")
        name = re.sub(r"[^\w.-]+", "-", name)
        name = re.sub(r"-{2,}", "-", name)
        # Most filesystems cap a name at 255 bytes; leave room for a "-N"
        # suffix and ".pdf". Cut on a character boundary.
        name = name.encode("utf-8")[:FILENAME_STEM_MAX_BYTES].decode("utf-8", errors="ignore")
        return name.strip(" .-_") or "journal"

    @staticmethod
    def _with_unique_stems(rendered: List[RenderedPDF]) -> List[RenderedPDF]:
        """
        Two journals may share a title; give each PDF a distinct filename,
        never one that another journal's title already takes ("Travel",
        "Travel", "Travel-2").
        """
        taken = {pdf.filename_stem.lower() for pdf in rendered}
        used: set = set()
        unique: List[RenderedPDF] = []
        for pdf in rendered:
            stem = pdf.filename_stem
            if stem.lower() in used:
                suffix = 2
                while f"{stem}-{suffix}".lower() in taken | used:
                    suffix += 1
                stem = f"{stem}-{suffix}"
            used.add(stem.lower())
            unique.append(
                RenderedPDF(pdf.title, pdf.path, stem, pdf.entry_count)
                if stem != pdf.filename_stem
                else pdf
            )
        return unique
