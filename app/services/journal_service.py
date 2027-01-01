"""
Journal service for handling journal-related operations.

Who may see or change a journal is decided by ``app.core.access``. Each
user's preferences for a journal (favourite, archived, position, include in
timeline) live on the journal row for its owner and on the membership row
for a member; reads return the caller's effective values.
"""
import uuid
from dataclasses import dataclass
from typing import Any, List, Optional, cast

from sqlalchemy import ColumnElement, and_, case, or_, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import aliased
from sqlmodel import Session, col, func, select

from app.core.access import (
    Capability,
    JournalAccess,
    JournalRole,
    PlusExtrasEntitlement,
    capabilities_for,
    get_plus_extras_entitlement,
    journals_owned_by,
    memberships_condition,
    require,
    resolve_access,
)
from app.core.exceptions import JournalNotFoundError
from app.core.logging_config import log_error, log_info, log_warning
from app.core.time_utils import utc_now
from app.models.entry import Entry
from app.models.journal import Journal
from app.models.journal_membership import (
    JournalActivityAction,
    JournalMembership,
    MembershipStatus,
)
from app.models.user import User
from app.schemas.journal import JournalCreate, JournalUpdate

FORMER_MEMBER = "Former member"

_PREFERENCE_FIELDS = frozenset({"is_favorite", "is_archived"})


@dataclass
class JournalView:
    """One journal as one user sees it."""

    journal: Journal
    access: JournalAccess
    is_favorite: bool
    is_archived: bool
    position: Optional[int]
    include_in_timeline: bool
    owner_name: str
    member_count: int = 0
    invited_count: int = 0
    pending_owner_name: Optional[str] = None


class JournalService:
    """Service class for journal operations."""

    def __init__(self, session: Session):
        self.session = session
        self._entitlement: Optional[PlusExtrasEntitlement] = None

    # --- access ------------------------------------------------------------

    def _extras(self) -> PlusExtrasEntitlement:
        if self._entitlement is None:
            self._entitlement = get_plus_extras_entitlement(self.session)
        return self._entitlement

    def get_access(self, journal_id: uuid.UUID, user_id: uuid.UUID) -> JournalAccess:
        """The caller's access, or JournalNotFoundError if they can't see it."""
        access = resolve_access(self.session, user_id, journal_id, entitlement=self._extras())
        if access is None:
            log_warning(f"Journal not visible to user {user_id}: {journal_id}")
            raise JournalNotFoundError("Journal not found")
        return access

    def require(
        self, journal_id: uuid.UUID, user_id: uuid.UUID, capability: Capability
    ) -> JournalAccess:
        return require(self.get_access(journal_id, user_id), capability)

    def _prefs(self, access: JournalAccess) -> Journal | JournalMembership:
        """The row holding the caller's preferences: the journal for its
        owner, the active membership for a member."""
        if access.is_owner:
            return self._journal(access.journal_id)
        membership = self.session.exec(
            select(JournalMembership).where(
                col(JournalMembership.journal_id) == access.journal_id,
                col(JournalMembership.user_id) == access.user_id,
                col(JournalMembership.status) == MembershipStatus.ACTIVE.value,
            )
        ).first()
        if membership is None:  # left in the meantime
            raise JournalNotFoundError("Journal not found")
        return membership

    def _journal(self, journal_id: uuid.UUID) -> Journal:
        journal = self.session.get(Journal, journal_id)
        if journal is None:
            raise JournalNotFoundError("Journal not found")
        return journal

    # --- views -------------------------------------------------------------

    def _view_statement(self, user_id: uuid.UUID):
        """Journals visible to the user, with their effective preferences."""
        mine = aliased(JournalMembership)
        owner = aliased(User)
        is_owner = journals_owned_by(user_id)
        effective = {
            "is_favorite": case((is_owner, col(Journal.is_favorite)), else_=col(mine.is_favorite)),
            "is_archived": case((is_owner, col(Journal.is_archived)), else_=col(mine.is_archived)),
            "position": case((is_owner, col(Journal.position)), else_=col(mine.position)),
        }
        statement = (
            select(Journal, mine, col(owner.name))
            .outerjoin(
                mine,
                and_(
                    col(mine.journal_id) == col(Journal.id),
                    col(mine.user_id) == user_id,
                    col(mine.status) == MembershipStatus.ACTIVE.value,
                    memberships_condition(),
                ),
            )
            .join(owner, col(owner.id) == col(Journal.user_id))
            .where(or_(is_owner, col(mine.id).isnot(None)))
        )
        return statement, effective

    @staticmethod
    def _order(effective: dict[str, ColumnElement[Any]]):
        return (
            effective["is_favorite"].desc(),
            effective["position"].asc().nullslast(),
            col(Journal.created_at).desc(),
        )

    def _build_views(self, user_id: uuid.UUID, rows) -> List[JournalView]:
        rows = list(rows)
        if not rows:
            return []
        extras = self._extras()
        journal_ids = [journal.id for journal, _, _ in rows]

        counts: dict[uuid.UUID, dict[str, int]] = {}
        for journal_id, status, count in self.session.exec(
            select(
                col(JournalMembership.journal_id),
                col(JournalMembership.status),
                func.count(),
            )
            .where(
                col(JournalMembership.journal_id).in_(journal_ids),
                col(JournalMembership.status).in_(
                    [MembershipStatus.ACTIVE.value, MembershipStatus.INVITED.value]
                ),
            )
            .group_by(col(JournalMembership.journal_id), col(JournalMembership.status))
        ):
            counts.setdefault(journal_id, {})[status] = count

        pending_ids = {j.pending_owner_user_id for j, _, _ in rows if j.pending_owner_user_id}
        pending_names = (
            dict(
                self.session.exec(
                    select(col(User.id), col(User.name)).where(col(User.id).in_(pending_ids))
                ).all()
            )
            if pending_ids
            else {}
        )

        views = []
        for journal, membership, owner_name in rows:
            role = (
                JournalRole.OWNER
                if journal.user_id == user_id
                else JournalRole(membership.role)
            )
            journal_counts = counts.get(journal.id, {})
            member_count = journal_counts.get(MembershipStatus.ACTIVE.value, 0)
            access = JournalAccess(
                journal_id=journal.id,
                user_id=user_id,
                role=role,
                is_shared=member_count > 0,
                co_editing=journal.co_editing,
                capabilities=capabilities_for(
                    role, co_editing=journal.co_editing, extras_available=extras.available
                ),
            )
            prefs = journal if role is JournalRole.OWNER else membership
            views.append(
                JournalView(
                    journal=journal,
                    access=access,
                    is_favorite=prefs.is_favorite,
                    is_archived=prefs.is_archived,
                    position=prefs.position,
                    include_in_timeline=(
                        True if role is JournalRole.OWNER else membership.include_in_timeline
                    ),
                    owner_name=owner_name,
                    member_count=member_count,
                    invited_count=journal_counts.get(MembershipStatus.INVITED.value, 0),
                    pending_owner_name=(
                        pending_names.get(journal.pending_owner_user_id, FORMER_MEMBER)
                        if journal.pending_owner_user_id
                        else None
                    ),
                )
            )
        return views

    def get_journal_view(self, journal_id: uuid.UUID, user_id: uuid.UUID) -> JournalView:
        statement, _ = self._view_statement(user_id)
        views = self._build_views(
            user_id, self.session.exec(statement.where(col(Journal.id) == journal_id))
        )
        if not views:
            raise JournalNotFoundError("Journal not found")
        return views[0]

    # --- reads -------------------------------------------------------------

    def get_journal_by_id(self, journal_id: uuid.UUID, user_id: uuid.UUID) -> Optional[JournalView]:
        """A journal the user can see, or None."""
        try:
            return self.get_journal_view(journal_id, user_id)
        except JournalNotFoundError:
            return None

    def get_user_journals(
        self,
        user_id: uuid.UUID,
        include_archived: bool = False,
    ) -> List[JournalView]:
        """Journals the user owns or is a member of, in their own order:
        favourites first, then position, then newest."""
        statement, effective = self._view_statement(user_id)
        if not include_archived:
            statement = statement.where(effective["is_archived"].is_(False))
        statement = statement.order_by(*self._order(effective))
        return self._build_views(user_id, self.session.exec(statement))

    def get_favorite_journals(self, user_id: uuid.UUID) -> List[JournalView]:
        """The user's favourite journals: position ASC NULLS LAST, newest first."""
        statement, effective = self._view_statement(user_id)
        statement = statement.where(effective["is_favorite"].is_(True)).order_by(
            effective["position"].asc().nullslast(), col(Journal.created_at).desc()
        )
        return self._build_views(user_id, self.session.exec(statement))

    # --- positions across owned and member journals ------------------------

    def _shift_regular_positions(
        self, user_id: uuid.UUID, *, except_journal_id: Optional[uuid.UUID] = None
    ) -> None:
        """Move the user's non-favourite journals down one place, owned and
        member journals alike, to make room at position 0."""
        journal_attrs = cast(Any, Journal)
        owned = (
            update(Journal)
            .where(col(journal_attrs.user_id) == user_id)
            .where(col(Journal.is_favorite).is_(False))
            .where(col(journal_attrs.position).isnot(None))
        )
        member = (
            update(JournalMembership)
            .where(col(JournalMembership.user_id) == user_id)
            .where(col(JournalMembership.status) == MembershipStatus.ACTIVE.value)
            .where(col(JournalMembership.is_favorite).is_(False))
            .where(col(JournalMembership.position).isnot(None))
        )
        if except_journal_id is not None:
            owned = owned.where(col(journal_attrs.id) != except_journal_id)
            member = member.where(col(JournalMembership.journal_id) != except_journal_id)
        self.session.exec(owned.values(position=col(journal_attrs.position) + 1))
        self.session.exec(member.values(position=col(JournalMembership.position) + 1))

    def _max_favorite_position(self, user_id: uuid.UUID) -> Optional[int]:
        statement, effective = self._view_statement(user_id)
        positions = [
            row[0]
            for row in self.session.exec(
                statement.with_only_columns(effective["position"]).where(
                    effective["is_favorite"].is_(True)
                )
            )
            if row[0] is not None
        ]
        return max(positions) if positions else None

    # --- writes ------------------------------------------------------------

    def create_journal(self, user_id: uuid.UUID, journal_data: JournalCreate) -> Journal:
        """
        Create a new journal for a user.

        New journals are placed at position 0 in the regular (non-favorite) section,
        and existing regular journals are shifted down by 1.
        """
        try:
            self._shift_regular_positions(user_id)
            journal = Journal(
                title=journal_data.title,
                description=journal_data.description,
                color=journal_data.color,
                icon=journal_data.icon,
                entry_template=journal_data.entry_template,
                user_id=user_id,
                position=0,  # New journals appear at the top of regular section
            )

            self.session.add(journal)
            self.session.commit()
            self.session.refresh(journal)
        except SQLAlchemyError as exc:
            self.session.rollback()
            log_error(exc)
            raise

        log_info(f"Journal created for user {user_id}: {journal.id} at position 0")
        return journal

    def update_journal(
        self, journal_id: uuid.UUID, user_id: uuid.UUID, journal_data: JournalUpdate
    ) -> JournalView:
        """Update a journal's details (MANAGE_JOURNAL) and/or the caller's own
        favourite and archive preferences (anyone who can see it)."""
        access = self.get_access(journal_id, user_id)
        fields = {k for k, v in journal_data.model_dump(exclude_unset=True).items() if v is not None}
        # Null removes the template, so it changes the journal like a value does
        fields |= journal_data.model_fields_set & {"entry_template"}
        changes_journal = bool(fields - _PREFERENCE_FIELDS)
        if changes_journal:
            require(access, Capability.MANAGE_JOURNAL)
            access = self._lock_and_require(journal_id, user_id, Capability.MANAGE_JOURNAL)

        journal = self._journal(journal_id)
        prefs = journal if access.is_owner else self._prefs(access)
        if journal_data.title is not None:
            journal.title = journal_data.title
        if journal_data.description is not None:
            journal.description = journal_data.description
        if journal_data.color is not None:
            journal.color = journal_data.color
        if journal_data.icon is not None:
            journal.icon = journal_data.icon
        # Unlike the fields above, a template can be removed: an explicit null
        # (or blank text, normalised to null by the schema) clears it, while an
        # omitted field leaves it as it was.
        if "entry_template" in journal_data.model_fields_set:
            journal.entry_template = journal_data.entry_template
        if journal_data.co_editing is not None and journal_data.co_editing != journal.co_editing:
            journal.co_editing = journal_data.co_editing
            from app.services.sharing.members import record_activity

            record_activity(
                self.session,
                journal_id,
                user_id,
                JournalActivityAction.CO_EDITING_CHANGED,
                extra={"co_editing": journal_data.co_editing},
            )
        if journal_data.is_favorite is not None:
            prefs.is_favorite = journal_data.is_favorite
        if journal_data.is_archived is not None:
            prefs.is_archived = journal_data.is_archived

        now = utc_now()
        prefs.updated_at = now
        if changes_journal:
            # A member's own favourite or archive flag doesn't touch the journal
            journal.updated_at = now
        try:
            self.session.add(journal)
            self.session.add(prefs)
            self.session.commit()
        except SQLAlchemyError as exc:
            self.session.rollback()
            log_error(exc)
            raise

        log_info(f"Journal updated for {user_id}: {journal.id}")
        return self.get_journal_view(journal_id, user_id)

    def delete_journal(self, journal_id: uuid.UUID, user_id: uuid.UUID) -> bool:
        """
        Hard delete a journal and its entries while preserving moments as quick logs.

        Owner only. Every author keeps their moments as their own quick logs;
        empty ones are pruned per author.
        """
        self.require(journal_id, user_id, Capability.DELETE_JOURNAL)
        # An ownership transfer may be accepted at the same moment
        self._lock_and_require(journal_id, user_id, Capability.DELETE_JOURNAL)
        journal = self._journal(journal_id)
        moments_by_author = self.entry_moments_by_author(col(Entry.journal_id) == journal_id)

        # Hard delete the journal itself; entries, memberships and activity cascade
        self.session.delete(journal)

        try:
            self.session.commit()
        except SQLAlchemyError as exc:
            self.session.rollback()
            log_error(exc)
            raise

        self.tidy_authors_after_deletion(moments_by_author, also=user_id)

        log_info(
            f"Journal deleted and entries removed; moments preserved as quick logs for {user_id}: {journal_id}"
        )
        return True

    def _lock_and_require(
        self, journal_id: uuid.UUID, user_id: uuid.UUID, capability: Capability
    ) -> JournalAccess:
        """Lock the journal as membership changes do, then check the caller's
        right again and read the row again: both may have changed meanwhile."""
        from app.services.sharing.members import lock_journal

        lock_journal(self.session, journal_id)
        access = self.require(journal_id, user_id, capability)
        self.session.refresh(self._journal(journal_id))
        return access

    def entry_moments_by_author(
        self, condition: ColumnElement[bool]
    ) -> dict[uuid.UUID, list[uuid.UUID]]:
        """The Moments of the entries matching ``condition``, by author."""
        moments: dict[uuid.UUID, list[uuid.UUID]] = {}
        for author_id, moment_id in self.session.exec(
            select(col(Entry.user_id), col(Entry.moment_id)).where(condition)
        ).all():
            moments.setdefault(author_id, []).append(moment_id)
        return moments

    def tidy_authors_after_deletion(
        self, moments_by_author: dict[uuid.UUID, list[uuid.UUID]], *, also: Optional[uuid.UUID] = None
    ) -> None:
        """After journals were deleted: remove each author's Moments that are
        now empty and rebuild their streak. Failures are logged; the deletion
        is already saved."""
        if moments_by_author:
            from app.services.moment_service import MomentService

            moment_service = MomentService(self.session)
            for author_id, moment_ids in moments_by_author.items():
                try:
                    # In parts: databases limit how many IDs a query may name
                    pruned = sum(
                        moment_service.prune_empty_moments(
                            author_id, moment_ids=moment_ids[start : start + 500]
                        )
                        for start in range(0, len(moment_ids), 500)
                    )
                    if pruned > 0:
                        log_info(
                            f"Pruned {pruned} empty moments of user {author_id} after journal deletion"
                        )
                except Exception as exc:
                    self.session.rollback()
                    log_warning(f"Failed to prune empty moments after journal deletion: {exc}")

        # Every author's streak may have changed
        from app.services.analytics_service import AnalyticsService

        for author_id in moments_by_author.keys() | ({also} if also else set()):
            try:
                AnalyticsService(self.session).recalculate_writing_streak_stats(author_id)
            except Exception as exc:
                log_warning(f"Failed to update writing streak stats after journal deletion: {exc}")
                try:
                    self.session.rollback()
                except Exception:
                    # Session cleanup is best-effort only.
                    pass

    def toggle_favorite(self, journal_id: uuid.UUID, user_id: uuid.UUID) -> JournalView:
        """
        Toggle the caller's favourite flag for a journal and adjust position.

        When toggling favorite ON: Place at bottom of favorites section (MAX position + 1)
        When toggling favorite OFF: Place at top of regular journals section (position 0, shift others down)
        """
        access = self.get_access(journal_id, user_id)
        prefs = self._prefs(access)
        new_favorite_status = not prefs.is_favorite

        try:
            if new_favorite_status:
                max_fav_position = self._max_favorite_position(user_id)
                # Use explicit None check to preserve position 0
                prefs.position = (max_fav_position if max_fav_position is not None else -1) + 1
            else:
                self._shift_regular_positions(user_id, except_journal_id=journal_id)
                prefs.position = 0

            prefs.is_favorite = new_favorite_status
            prefs.updated_at = utc_now()
            self.session.add(prefs)
            self.session.commit()
        except SQLAlchemyError as exc:
            self.session.rollback()
            log_error(exc)
            raise

        log_info(f"Journal favorite toggled for {user_id}: {journal_id} -> {new_favorite_status}, position -> {prefs.position}")
        return self.get_journal_view(journal_id, user_id)

    def _set_archived(self, journal_id: uuid.UUID, user_id: uuid.UUID, archived: bool) -> JournalView:
        access = self.get_access(journal_id, user_id)
        prefs = self._prefs(access)
        prefs.is_archived = archived
        prefs.updated_at = utc_now()
        try:
            self.session.add(prefs)
            self.session.commit()
        except SQLAlchemyError as exc:
            self.session.rollback()
            log_error(exc)
            raise
        return self.get_journal_view(journal_id, user_id)

    def archive_journal(self, journal_id: uuid.UUID, user_id: uuid.UUID) -> JournalView:
        """Archive a journal for the caller."""
        view = self._set_archived(journal_id, user_id, True)
        log_info(f"Journal archived for {user_id}: {journal_id}")
        return view

    def unarchive_journal(self, journal_id: uuid.UUID, user_id: uuid.UUID) -> JournalView:
        """Unarchive a journal for the caller."""
        view = self._set_archived(journal_id, user_id, False)
        log_info(f"Journal unarchived for {user_id}: {journal_id}")
        return view

    def recalculate_journal_entry_count(self, journal_id: uuid.UUID) -> Journal:
        """
        Recalculate the entry count for a specific journal.

        Counts every author's non-draft entries in the journal and updates the
        journal's entry_count, last_entry_at and total_words. The caller has
        already checked access.
        """
        from app.models.moment import Moment

        journal = self._journal(journal_id)

        try:
            # Make concurrent recounts of this journal wait, so an older count can't
            # overwrite a newer one. Writes the row without changing it, because
            # SQLite ignores SELECT ... FOR UPDATE.
            self.session.execute(
                update(Journal)
                .where(col(Journal.id) == journal_id)
                .values(user_id=Journal.user_id)
                .execution_options(synchronize_session=False)
            )
            self.session.refresh(journal)

            stats = self.session.exec(
                select(
                    func.count(col(Entry.id)).label("count"),
                    func.sum(Entry.word_count).label("total_words"),
                    func.max(Moment.logged_at_utc).label("last_created")
                )
                .join(Moment, col(Entry.moment_id) == col(Moment.id))
                .where(
                    col(Entry.journal_id) == journal_id,
                    col(Entry.is_draft).is_(False)
                )
            ).first()
            entry_count = int(stats.count) if stats and stats.count is not None else 0
            total_words = int(stats.total_words) if stats and stats.total_words is not None else 0
            last_created = stats.last_created if stats else None

            journal.entry_count = entry_count
            journal.total_words = total_words
            journal.last_entry_at = last_created
            journal.updated_at = utc_now()
            self.session.add(journal)
            self.session.commit()
            self.session.refresh(journal)
        except SQLAlchemyError as exc:
            self.session.rollback()
            log_error(exc)
            raise

        log_info(f"Journal entry count recalculated: {journal.id} -> {entry_count} entries, {total_words} words")
        return journal

    def reorder_journals(self, user_id: uuid.UUID, updates: List[tuple[uuid.UUID, int]]) -> None:
        """
        Reorder the caller's journals, owned and member ones together, in one
        transaction.

        Args:
            user_id: The user's ID
            updates: List of (journal_id, position) tuples

        Raises:
            JournalNotFoundError: If any journal is not visible to the user
        """
        if not updates:
            return

        journal_ids = [jid for jid, _ in updates]
        statement, _ = self._view_statement(user_id)
        visible = {
            journal.id: membership is None
            for journal, membership, _ in self.session.exec(
                statement.where(col(Journal.id).in_(journal_ids))
            )
        }
        missing_ids = set(journal_ids) - set(visible)
        if missing_ids:
            log_warning(f"Journals not found or not visible to user {user_id}: {missing_ids}")
            raise JournalNotFoundError(f"Journals not found: {missing_ids}")

        owned = [(jid, pos) for jid, pos in updates if visible[jid]]
        member = [(jid, pos) for jid, pos in updates if not visible[jid]]
        now = utc_now()
        try:
            journal_attrs = cast(Any, Journal)
            if owned:
                self.session.exec(
                    update(Journal)
                    .where(col(journal_attrs.user_id) == user_id)
                    .where(col(journal_attrs.id).in_([jid for jid, _ in owned]))
                    .values(
                        position=case(
                            *[(col(journal_attrs.id) == jid, pos) for jid, pos in owned],
                            else_=col(journal_attrs.position),
                        ),
                        updated_at=now,
                    )
                )
            if member:
                self.session.exec(
                    update(JournalMembership)
                    .where(col(JournalMembership.user_id) == user_id)
                    .where(col(JournalMembership.status) == MembershipStatus.ACTIVE.value)
                    .where(col(JournalMembership.journal_id).in_([jid for jid, _ in member]))
                    .values(
                        position=case(
                            *[(col(JournalMembership.journal_id) == jid, pos) for jid, pos in member],
                            else_=col(JournalMembership.position),
                        ),
                        updated_at=now,
                    )
                )
            self.session.commit()
            log_info(f"Reordered {len(updates)} journals for user {user_id}")
        except SQLAlchemyError as exc:
            self.session.rollback()
            log_error(exc)
            raise

