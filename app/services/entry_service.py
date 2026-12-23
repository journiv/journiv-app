"""
Entry service for managing journal entries.
"""
import re
import secrets
import uuid
from typing import TYPE_CHECKING, Any, List, Optional, cast

from sqlalchemy import update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import joinedload
from sqlalchemy.orm.attributes import QueryableAttribute
from sqlmodel import Session, col, select

from app.core.access import (
    AccessDenied,
    Capability,
    NotAllowedChange,
    entries_authored_by,
    entries_visible_to,
    require,
)
from app.core.exceptions import (
    ConcurrentModificationError,
    EntryNotDraftError,
    EntryNotFoundError,
    JournalNotFoundError,
    MediaNotFoundError,
    ValidationError,
)
from app.core.logging_config import log_debug, log_error, log_info, log_warning
from app.core.time_utils import ensure_utc, utc_now
from app.models.entry import Entry
from app.models.journal_membership import JournalActivity, JournalActivityAction
from app.models.moment import MomentMedia
from app.schemas.entry import (
    EntryCreate,
    EntryDraftCreate,
    EntryUpdate,
)
from app.services.media_service import MediaService
from app.services.moment_lookup import MomentNotFoundError, get_owned_moment
from app.utils.quill_delta import (
    extract_media_sources,
    extract_plain_text,
    media_embeds,
)

if TYPE_CHECKING:
    from app.core.access import JournalAccess
    from app.services.journal_service import JournalService

DEFAULT_ENTRY_PAGE_LIMIT = 50

# What another member may change when co-editing (sharing plan §5.7.2)
_CO_EDITABLE_FIELDS = frozenset({"title", "content_delta"})


class EntryService:
    """Service class for entry operations."""

    def __init__(self, session: Session):
        self.session = session

    @staticmethod
    def _entry_moment_relation() -> QueryableAttribute[Any]:
        return cast(QueryableAttribute[Any], Entry.moment)

    @staticmethod
    def _escape_like_pattern(query: str) -> str:
        """Escape SQL LIKE wildcards (% and _) in user query."""
        if not query:
            return query
        return query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")

    def generate_unique_slug(self, title: str) -> str:
        """
        Generate a unique URL slug from an entry title.

        Aggressively cleans the title to only include:
        - lowercase letters (a-z)
        - numbers (0-9)
        - hyphens (-)

        If a collision is detected, appends -1, -2, etc. until unique.

        Args:
            title: Entry title to convert to slug

        Returns:
            Unique URL-safe slug (max 255 chars)

        Raises:
            ValidationError: If title cannot be converted to valid slug
        """
        if not title or not title.strip():
            raise ValidationError("Title is required to generate slug")

        # Convert to lowercase and replace whitespace with hyphens
        slug = title.lower().strip()
        slug = re.sub(r'\s+', '-', slug)

        # Remove all characters except a-z, 0-9, and hyphens
        slug = re.sub(r'[^a-z0-9-]', '', slug)

        # Remove consecutive hyphens
        slug = re.sub(r'-+', '-', slug)

        # Remove leading/trailing hyphens
        slug = slug.strip('-')

        if not slug:
            raise ValidationError("Title must contain at least one alphanumeric character")

        # Truncate to 240 chars to leave room for collision suffix
        base_slug = slug[:240]

        # Check for uniqueness and append suffix if needed
        final_slug = base_slug
        counter = 1

        while True:
            # Check if slug already exists
            existing = self.session.exec(
                select(Entry).where(Entry.slug == final_slug)
            ).first()

            if not existing:
                return final_slug

            # Collision detected, try next suffix
            final_slug = f"{base_slug}-{counter}"
            counter += 1

            # Safety limit to prevent infinite loops
            if counter > 1000:
                raise ValidationError("Unable to generate unique slug after 1000 attempts")

    def generate_unique_public_id(self) -> str:
        """
        Generate a unique public_id for published entries.

        Uses secrets.token_urlsafe(9) to generate a 12-character URL-safe identifier.

        Returns:
            Unique 12-character public ID

        Raises:
            ValidationError: If unable to generate unique ID after many attempts
        """
        max_attempts = 100
        for _ in range(max_attempts):
            # Generate 12-char URL-safe token
            public_id = secrets.token_urlsafe(9)

            # Check for collision
            existing = self.session.exec(
                select(Entry).where(Entry.public_id == public_id)
            ).first()

            if not existing:
                return public_id

        raise ValidationError("Unable to generate unique public_id after multiple attempts")

    def _get_visible_entry(
        self, entry_id: uuid.UUID, user_id: uuid.UUID, *, reload: bool = False
    ) -> Entry:
        """An entry the user can see (another member's drafts never).
        ``reload`` reads it again from the database, after taking a lock."""
        statement = select(Entry).where(
            col(Entry.id) == entry_id,
            entries_visible_to(user_id),
        ).options(joinedload(self._entry_moment_relation()))
        if reload:
            statement = statement.execution_options(populate_existing=True)

        entry = self.session.exec(statement).first()
        if not entry:
            log_warning(f"Entry not found for user {user_id}: {entry_id}")
            raise EntryNotFoundError("Entry not found")
        return entry

    def _get_owned_entry(self, entry_id: uuid.UUID, user_id: uuid.UUID) -> Entry:
        """The user's own entry, for author-only actions. Another member's
        entry is a 403 (they can see it), anything else a 404."""
        entry = self._get_visible_entry(entry_id, user_id)
        if entry.user_id != user_id:
            raise AccessDenied("Only the entry's author can do that", "not_author")
        return entry

    def _journals(self) -> "JournalService":
        # Imported here, as before, to avoid an import cycle
        from app.services.journal_service import JournalService

        return JournalService(self.session)

    def _lock_entry(self, entry_id: uuid.UUID) -> None:
        """Make other requests wait to change this entry until commit. Writes
        the row without changing it, because SQLite ignores SELECT ... FOR
        UPDATE (same pattern as _lock_draft)."""
        self.session.execute(
            update(Entry)
            .where(col(Entry.id) == entry_id)
            .values(id=Entry.id)
            .execution_options(synchronize_session=False)
        )

    def _commit(self) -> None:
        """Commit database changes with proper error handling."""
        try:
            self.session.commit()
        except SQLAlchemyError as exc:
            self.session.rollback()
            log_error(exc)
            raise

    def create_entry(
        self,
        user_id: uuid.UUID,
        entry_data: EntryCreate | EntryDraftCreate,
        *,
        is_draft: bool = False,
        skip_moment_sync: bool = False,
        commit: bool = True,
        run_side_effects: bool = True,
    ) -> Entry:
        """Create a new entry linked to a moment.

        Args:
            user_id: User ID creating the entry
            entry_data: Entry creation data (content + journal_id + moment_id)

        Returns:
            Created entry instance
        """
        # The journal must be visible and the caller allowed to write in it
        self._journals().require(entry_data.journal_id, user_id, Capability.CREATE_ENTRY)

        try:
            get_owned_moment(self.session, user_id, entry_data.moment_id)
        except MomentNotFoundError:
            log_warning(f"Moment not found for user {user_id}: {entry_data.moment_id}")
            raise ValidationError("Moment not found") from None

        normalized_delta: Optional[dict] = None
        if entry_data.content_delta is not None:
            from app.core.media_signing import normalize_delta_media_ids

            delta_payload = entry_data.content_delta.model_dump()
            sources = extract_media_sources(delta_payload)
            log_debug(
                "Entry create: incoming delta media sources",
                user_id=user_id,
                journal_id=str(entry_data.journal_id),
                media_source_count=len(sources),
                redacted_media_ids=[f"{s[:8]}..." for s in sources[:5]],
            )

            # Normalize media references to bare media IDs before persistence,
            # exactly as update_entry does. Without this a client that sends a
            # hydrated signed URL (uid/exp/sig) would have it stored verbatim as
            # permanent journal content, and import_service.replace_media_ids
            # only remaps exact IDs — so the reference would not survive an
            # export/import round trip.
            media_items = self.session.exec(
                select(MomentMedia).where(MomentMedia.moment_id == entry_data.moment_id)
            ).all()
            for media in media_items:
                self.session.expunge(media)
            normalized_delta = normalize_delta_media_ids(delta_payload, list(media_items))
            log_debug(
                "Entry create: normalized delta media sources",
                user_id=user_id,
                media_source_count=len(extract_media_sources(normalized_delta or {})),
            )

        plain_text = extract_plain_text(normalized_delta)
        word_count = len(plain_text.split()) if plain_text else 0

        entry = Entry(
            title=entry_data.title,
            content_delta=normalized_delta,
            content_plain_text=plain_text or None,
            journal_id=entry_data.journal_id,
            moment_id=entry_data.moment_id,
            word_count=word_count,
            user_id=user_id,
            is_draft=is_draft,
        )

        try:
            self.session.add(entry)
            self.session.flush()
            if not skip_moment_sync:
                from app.services.moment_service import MomentService
                moment_service = MomentService(self.session)
                moment_service.ensure_moment_for_entry(
                    user_id,
                    entry,
                    primary_mood_id=getattr(entry_data, "primary_mood_id", None),
                    commit=False,
                )
            if commit:
                self._commit()
                self.session.refresh(entry)
        except ValidationError:
            self.session.rollback()
            raise
        except SQLAlchemyError as exc:
            self.session.rollback()
            log_error(exc)
            raise

        log_info(
            f"Entry created for user {user_id} in journal {entry.journal_id}: {entry.id} (draft={is_draft})"
        )

        if run_side_effects:
            self._run_entry_side_effects(
                entry,
                user_id,
                skip_moment_sync=True,
                primary_mood_id=getattr(entry_data, "primary_mood_id", None),
            )

        return entry

    def _run_entry_side_effects(
        self,
        entry: Entry,
        user_id: uuid.UUID,
        *,
        skip_moment_sync: bool = False,
        primary_mood_id: Optional[uuid.UUID] = None,
    ) -> None:
        try:
            self._journals().recalculate_journal_entry_count(entry.journal_id)
        except JournalNotFoundError:
            log_warning(f"Journal missing during entry recount for user {user_id}: {entry.journal_id}")
        except SQLAlchemyError as exc:
            log_error(exc)
        except Exception as exc:
            log_error(exc)

        # Update writing streak analytics (only for published entries)
        if not entry.is_draft and entry.moment_id:
            try:
                from app.models.moment import Moment
                from app.services.analytics_service import AnalyticsService
                moment = self.session.get(Moment, entry.moment_id)
                if moment and moment.logged_date_tz:
                    analytics_service = AnalyticsService(self.session)
                    analytics_service.update_writing_streak(entry.user_id, moment.logged_date_tz)
            except Exception as exc:
                log_error(exc)

        if not skip_moment_sync:
            try:
                from app.services.moment_service import MomentService
                moment_service = MomentService(self.session)
                moment_service.ensure_moment_for_entry(
                    user_id,
                    entry,
                    primary_mood_id=primary_mood_id,
                )
            except Exception as exc:
                log_error(exc)

    def get_entry_by_id(self, entry_id: uuid.UUID, user_id: uuid.UUID) -> Optional[Entry]:
        """Get an entry by ID if the user can see it."""
        statement = select(Entry).where(
            col(Entry.id) == entry_id,
            entries_visible_to(user_id),
        )
        return self.session.exec(statement).first()

    def get_journal_entries(
        self,
        journal_id: uuid.UUID,
        user_id: uuid.UUID,
        limit: int = DEFAULT_ENTRY_PAGE_LIMIT,
        offset: int = 0,
        include_drafts: bool = False,
        include_pinned: bool = True,
    ) -> List[Entry]:
        """Get entries for a specific journal."""
        from app.models.moment import Moment

        self._journals().require(journal_id, user_id, Capability.READ)

        # Join with Moment to access pinned status; every entry must have a moment.
        statement = select(Entry).join(Moment, col(Entry.moment_id) == col(Moment.id))
        statement = statement.where(col(Entry.journal_id) == journal_id, entries_visible_to(user_id))
        statement = statement.options(
            joinedload(self._entry_moment_relation()).selectinload(Moment.tags),  # type: ignore[arg-type]
            joinedload(self._entry_moment_relation()).selectinload(Moment.mood_activity_links),  # type: ignore[arg-type]
            joinedload(self._entry_moment_relation()).selectinload(Moment.media),  # type: ignore[arg-type]
        )

        if not include_drafts:
            statement = statement.where(col(Entry.is_draft).is_(False))

        if not include_pinned:
            # Filter out pinned moments
            statement = statement.where(col(Moment.is_pinned).is_(False))
            # Standard sort by created_at
            statement = statement.order_by(col(Entry.created_at).desc())
        else:
            # Sort pinned items first, then by date
            statement = statement.order_by(
                col(Moment.is_pinned).desc(),  # True (pinned) comes before False
                col(Entry.created_at).desc(),
            )

        statement = statement.offset(offset).limit(limit)

        return list(self.session.exec(statement))

    def get_user_entries(
        self,
        user_id: uuid.UUID,
        limit: int = DEFAULT_ENTRY_PAGE_LIMIT,
        offset: int = 0,
        include_drafts: bool = False,
        favorites_only: bool = False,
    ) -> List[Entry]:
        """Entries the user can see across all journals. ``include_drafts``
        means the user's own drafts; ``favorites_only`` the user's own
        favourites (the flag is the author's)."""
        statement = select(Entry).where(
            entries_visible_to(user_id),
        ).options(joinedload(self._entry_moment_relation())).order_by(col(Entry.created_at).desc())

        if not include_drafts:
            statement = statement.where(col(Entry.is_draft).is_(False))
        if favorites_only:
            statement = statement.where(
                entries_authored_by(user_id), col(Entry.is_favorite).is_(True)
            )

        statement = statement.offset(offset).limit(limit)

        return list(self.session.exec(statement))

    def get_user_drafts(
        self,
        user_id: uuid.UUID,
        limit: int = DEFAULT_ENTRY_PAGE_LIMIT,
        offset: int = 0,
        journal_id: Optional[uuid.UUID] = None,
    ) -> List[Entry]:
        """The user's own drafts in journals they can see, newest updated first."""
        statement = select(Entry).where(
            entries_authored_by(user_id),
            col(Entry.is_draft).is_(True),
        ).options(joinedload(self._entry_moment_relation()))

        if journal_id:
            statement = statement.where(col(Entry.journal_id) == journal_id)

        statement = statement.order_by(
            col(Entry.updated_at).desc(),
        ).offset(offset).limit(limit)

        return list(self.session.exec(statement))

    @staticmethod
    def _check_expected_version(entry: Entry, expected_updated_at) -> None:
        """Refuse an update built on a version the entry has moved past.

        Compared as instants rather than as strings: the client sends back what
        it was given, but a timezone-naive column and an offset-bearing payload
        are the same moment and must compare equal.
        """
        if expected_updated_at is None:
            return
        current = ensure_utc(entry.updated_at)
        if ensure_utc(expected_updated_at) == current:
            return
        log_info(
            f"Refused concurrent update of entry {entry.id}: "
            f"expected {expected_updated_at}, current {current}"
        )
        raise ConcurrentModificationError(
            "This entry changed somewhere else since it was opened",
            current_updated_at=current,
            last_edited_by_user_id=entry.last_edited_by_user_id or entry.user_id,
        )

    def _require_may_update(
        self, entry: Entry, user_id: uuid.UUID, entry_data: EntryUpdate
    ) -> "JournalAccess":
        """What update_entry allows the caller to send for this entry."""
        access = self._journals().get_access(entry.journal_id, user_id)
        is_author = entry.user_id == user_id
        sent = {
            field
            for field, value in entry_data.model_dump(exclude_unset=True).items()
            if value is not None and field != "expected_updated_at"
        }
        if is_author:
            require(access, Capability.EDIT_OWN)
        else:
            require(access, Capability.EDIT_OTHERS)
            not_editable = sorted(sent - _CO_EDITABLE_FIELDS)
            if not_editable:
                raise NotAllowedChange(
                    "Only the title and text of another member's entry can be changed",
                    "field_not_editable",
                    extra={"fields": not_editable},
                )
            if entry_data.expected_updated_at is None:
                raise NotAllowedChange(
                    "Editing another member's entry needs expected_updated_at",
                    "expected_updated_at_required",
                )
        return access

    def update_entry(self, entry_id: uuid.UUID, user_id: uuid.UUID, entry_data: EntryUpdate) -> Entry:
        """Update an entry — content fields only. Metadata lives on Moment.

        The author may change everything, as before. Another member may change
        only the title and text, in a journal with co-editing on, and must say
        which version they edited (``expected_updated_at``).
        """
        entry = self._get_visible_entry(entry_id, user_id)
        self._require_may_update(entry, user_id, entry_data)

        if entry_data.journal_id is not None and entry_data.journal_id != entry.journal_id:
            # The right to publish in the new journal decides whether the entry
            # stays public. Losing that right locks the journal, then its
            # entries, so take them in the same order.
            from app.services.sharing.members import lock_journal

            lock_journal(self.session, entry_data.journal_id)

        # Serialize concurrent edits, then check again under the lock: while
        # waiting, the entry may have been deleted, moved or turned into a
        # draft, and the caller removed or given another role.
        self._lock_entry(entry_id)
        entry = self._get_visible_entry(entry_id, user_id, reload=True)
        access = self._require_may_update(entry, user_id, entry_data)
        is_author = entry.user_id == user_id
        self._check_expected_version(entry, entry_data.expected_updated_at)
        was_draft = entry.is_draft
        media_service = MediaService(self.session)
        author_id = entry.user_id

        # Initialize variables for post-commit cleanup
        orphaned_files = []
        orphaned_immich_assets = []

        # Handle journal change if requested (author only: checked above)
        old_journal_id = None
        new_journal_id = None
        if entry_data.journal_id is not None and entry_data.journal_id != entry.journal_id:
            require(access, Capability.DELETE_OWN)
            try:
                target = self._journals().get_journal_view(entry_data.journal_id, user_id)
            except JournalNotFoundError:
                log_warning(f"Target journal not found for user {user_id}: {entry_data.journal_id}")
                raise JournalNotFoundError("Target journal not found") from None
            require(target.access, Capability.CREATE_ENTRY)

            if target.is_archived:
                log_warning(f"Cannot move entry {entry_id} to archived journal {entry_data.journal_id}")
                raise ValidationError("Cannot move entry to an archived journal")

            old_journal_id = entry.journal_id
            new_journal_id = entry_data.journal_id
            entry.journal_id = new_journal_id
            if entry.is_published and not target.access.can(Capability.PUBLISH):
                # Moving an entry doesn't bring the right to publish with it
                entry.is_published = False
            log_info(f"Entry {entry_id} journal changed from {old_journal_id} to {new_journal_id}")

        if entry_data.title is not None:
            entry.title = entry_data.title
        if entry_data.is_draft is not None:
            entry.is_draft = entry_data.is_draft
        if entry_data.is_favorite is not None:
            entry.is_favorite = entry_data.is_favorite
        if entry_data.content_delta is not None:
            from app.core.media_signing import normalize_delta_media_ids

            delta_payload = entry_data.content_delta.model_dump()
            sources = extract_media_sources(delta_payload)
            log_debug(
                "Entry update: incoming delta media sources",
                entry_id=str(entry.id),
                user_id=user_id,
                media_source_count=len(sources),
                redacted_media_ids=[f"{s[:8]}..." for s in sources[:5]],
            )
            # Get media via moment_id
            media_items = []
            if entry.moment_id:
                media_items = self.session.exec(
                    select(MomentMedia).where(MomentMedia.moment_id == entry.moment_id)
                ).all()
            log_debug(
                "Entry update: existing media items",
                entry_id=str(entry.id),
                user_id=user_id,
                media_count=len(media_items),
                media_ids=[str(media.id) for media in media_items[:5]],
                immich_asset_count=len(
                    [
                        media
                        for media in media_items
                        if media.external_provider == "immich"
                        and media.external_asset_id
                    ]
                ),
            )
            for media in media_items:
                self.session.expunge(media)
            normalized_delta = normalize_delta_media_ids(delta_payload, list(media_items)) or {}
            normalized_sources = extract_media_sources(normalized_delta)
            if not is_author and media_embeds(normalized_delta) != media_embeds(
                normalize_delta_media_ids(entry.content_delta or {}, list(media_items))
            ):
                raise NotAllowedChange(
                    "Photos and recordings in another member's entry can't be changed",
                    "media_change_not_allowed",
                )
            log_debug(
                "Entry update: normalized delta media sources",
                entry_id=str(entry.id),
                user_id=user_id,
                media_source_count=len(normalized_sources),
                redacted_media_ids=[f"{s[:8]}..." for s in normalized_sources[:5]],
            )

            if entry.moment_id and is_author:
                # Delete media that was removed from the delta
                orphaned_files, orphaned_immich_assets = media_service.delete_orphaned_media_for_delta(
                    entry.moment_id, user_id, entry.content_delta or {}, normalized_delta
                )

            entry.content_delta = normalized_delta
            plain_text = extract_plain_text(normalized_delta)
            entry.content_plain_text = plain_text or None
            entry.word_count = len(plain_text.split()) if plain_text else 0

        if entry_data.title is not None or entry_data.content_delta is not None:
            entry.last_edited_by_user_id = user_id
        entry.updated_at = utc_now()
        try:
            self.session.add(entry)
            self._commit()
            self.session.refresh(entry)
        except SQLAlchemyError as exc:
            self.session.rollback()
            log_error(exc)
            raise

        # Delete orphaned media files AFTER successful commit
        media_service.delete_media_files_post_commit(
            user_id, orphaned_files, orphaned_immich_assets
        )

        # Recalculate stats for both journals if journal was changed
        if old_journal_id is not None and new_journal_id is not None:
            try:
                journal_service = self._journals()
                journal_service.recalculate_journal_entry_count(old_journal_id)
                journal_service.recalculate_journal_entry_count(new_journal_id)
            except JournalNotFoundError:
                log_warning(f"Journal missing during entry update recount for user {user_id}")
            except SQLAlchemyError as exc:
                log_error(exc)
            except Exception as exc:
                log_error(exc)


        if not was_draft and entry.is_draft and old_journal_id is None:
            # A draft no longer counts towards its journal
            try:
                self._journals().recalculate_journal_entry_count(entry.journal_id)
            except Exception as exc:
                log_error(exc)

        # Draft -> published transition is treated as finalize.
        if was_draft and not entry.is_draft:
            self._run_entry_side_effects(entry, user_id, skip_moment_sync=True)
        elif not was_draft and entry.is_draft:
            # Removing a published entry can change both its totals and the
            # dates that define the current and longest writing streaks.
            try:
                from app.services.analytics_service import AnalyticsService
                AnalyticsService(self.session).recalculate_writing_streak_stats(author_id)
            except Exception as exc:
                log_warning(f"Failed to recalculate writing streak stats after drafting entry: {exc}")
        elif not entry.is_draft and entry_data.content_delta is not None:
            # A published entry's body changed, so its word_count may have too.
            # Keep the cached writing-streak totals in step (the finalize branch
            # above already covers the draft -> published case).
            try:
                from app.services.analytics_service import AnalyticsService
                AnalyticsService(self.session).refresh_entry_totals(author_id)
            except Exception as exc:
                log_warning(f"Failed to refresh writing streak totals after entry edit: {exc}")

        log_info(f"Entry updated for user {user_id}: {entry.id}")
        return entry

    def _lock_draft(self, entry_id: uuid.UUID, user_id: uuid.UUID) -> None:
        """Make other requests wait to change this draft until commit.

        Checks `is_draft` in the same statement that takes the lock, so an entry
        published by another request is never mistaken for a draft. Writes the
        row without changing it, because SQLite ignores SELECT ... FOR UPDATE.
        """
        locked = self.session.execute(
            update(Entry)
            .where(
                col(Entry.id) == entry_id,
                entries_authored_by(user_id),
                col(Entry.is_draft).is_(True),
            )
            .values(is_draft=Entry.is_draft)
            .execution_options(synchronize_session=False)
        )
        if cast(Any, locked).rowcount == 0:
            self.session.rollback()
            # Raises EntryNotFoundError if it was deleted rather than published
            self._get_owned_entry(entry_id, user_id)
            raise EntryNotDraftError("Entry is not a draft")

    def delete_entry(
        self, entry_id: uuid.UUID, user_id: uuid.UUID, draft_only: bool = False
    ) -> bool:
        """
        Hard delete an entry.

        Note: The associated Moment and its context (media, tags, mood, etc.) are NOT deleted.
        This effectively "reverts" a detailed entry back to a "Quick Log" (Moment without Entry).

        With `draft_only`, raises EntryNotDraftError and deletes nothing if the
        entry is no longer a draft.
        """
        if draft_only:
            self._lock_draft(entry_id, user_id)
        entry = self._get_visible_entry(entry_id, user_id)
        if entry.user_id != user_id:
            from app.services.sharing.members import lock_journal

            lock_journal(self.session, entry.journal_id)
        # Check again under the lock: the author may have moved it to a
        # journal of their own meanwhile
        self._lock_entry(entry_id)
        entry = self._get_visible_entry(entry_id, user_id, reload=True)
        author_id = entry.user_id
        by_moderator = author_id != user_id
        self._journals().require(
            entry.journal_id,
            user_id,
            Capability.DELETE_OTHERS if by_moderator else Capability.DELETE_OWN,
        )

        # Store related IDs before deleting the entry
        journal_id = entry.journal_id
        moment_id = entry.moment_id

        # Hard delete the entry only — moment, media, and tags remain on the
        # moment, which becomes the author's quick log
        self.session.delete(entry)
        if by_moderator:
            self.session.add(
                JournalActivity(
                    journal_id=journal_id,
                    actor_user_id=user_id,
                    action=JournalActivityAction.ENTRY_DELETED_BY_MODERATOR.value,
                    target_user_id=author_id,
                    target_entry_id=entry_id,
                )
            )

        try:
            self._commit()
        except SQLAlchemyError as exc:
            self.session.rollback()
            log_error(exc)
            raise

        try:
            self._journals().recalculate_journal_entry_count(journal_id)
        except JournalNotFoundError:
            log_warning(f"Journal missing during entry delete recount for user {user_id}: {journal_id}")
        except SQLAlchemyError as exc:
            log_error(exc)
        except Exception as exc:
            log_error(exc)

        try:
            from app.services.analytics_service import AnalyticsService
            analytics_service = AnalyticsService(self.session)
            analytics_service.recalculate_writing_streak_stats(author_id)
        except Exception as exc:
            log_warning(f"Failed to update writing streak stats after entry deletion: {exc}")

        # Clean up any orphaned moment that became structurally empty after entry deletion.
        try:
            from app.services.moment_service import MomentService
            deleted_count = MomentService(self.session).prune_empty_moments(
                author_id,
                moment_ids=[moment_id],
            )
            if deleted_count > 0:
                log_info(f"Pruned empty moment after entry deletion for user {author_id}: {moment_id}")
        except Exception as exc:
            # Non-critical cleanup; timeline filtering still prevents empty-card rendering.
            log_warning(f"Failed to prune empty moment after entry deletion: {exc}")

        log_info(f"Entry hard-deleted for user {user_id}: {entry_id}")
        return True

    def delete_entry_media(self, media_id: uuid.UUID, user_id: uuid.UUID) -> bool:
        """Hard delete an entry media file.

        Args:
            media_id: Media ID to delete
            user_id: User ID for authorization

        Returns:
            True if deleted successfully

        Raises:
            EntryNotFoundError: If media doesn't exist or doesn't belong to user's entry
        """
        try:
            return MediaService(self.session).delete_media_by_id_sync(media_id, user_id)
        except MediaNotFoundError as exc:
            raise EntryNotFoundError("Media not found") from exc

    def finalize_entry(self, entry_id: uuid.UUID, user_id: uuid.UUID) -> Entry:
        """Finalize a draft entry by marking is_draft=False via standard update flow."""
        return self.update_entry(entry_id, user_id, EntryUpdate(is_draft=False))

    def toggle_favorite(self, entry_id: uuid.UUID, user_id: uuid.UUID) -> Entry:
        """Toggle favorite status of an entry (on/off)."""
        entry = self._get_owned_entry(entry_id, user_id)
        self._journals().require(entry.journal_id, user_id, Capability.EDIT_OWN)
        entry.is_favorite = not entry.is_favorite
        entry.updated_at = utc_now()
        try:
            self.session.add(entry)
            self._commit()
            self.session.refresh(entry)
        except SQLAlchemyError as exc:
            self.session.rollback()
            log_error(exc)
            raise
        log_info(
            f"Entry favorite toggled for user {user_id}: {entry.id} (is_favorite={entry.is_favorite})"
        )
        return entry
