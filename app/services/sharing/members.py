"""Invitations, members and ownership transfer (sharing plan §5.7.9, §5.8).

Every change locks the journal row first, so concurrent changes to one
journal's members run one after another on SQLite and PostgreSQL alike, and
re-reads the caller's access after the lock. Each change writes its activity
event in the same transaction.
"""

import uuid
from dataclasses import dataclass
from typing import Iterable, List, Optional

from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import aliased
from sqlmodel import Session, col

from app.core.access import (
    Capability,
    JournalAccess,
    JournalRole,
    NotVisible,
    entry_record_owned_by,
    require,
    resolve_access,
)
from app.core.access.errors import (
    AccessDenied,
    InvitationGone,
    SharingBadRequest,
    SharingConflict,
)
from app.core.config import settings
from app.core.logging_config import log_error
from app.core.time_utils import utc_now
from app.models.entry import Entry
from app.models.journal import Journal
from app.models.journal_membership import (
    JournalActivity,
    JournalActivityAction,
    JournalMembership,
    MembershipRole,
    MembershipStatus,
)
from app.models.user import User
from app.schemas.journal import UserSummary
from app.schemas.sharing import InvitationResponse, MemberResponse, UserSearchResult

FORMER_MEMBER = "Former member"
_BASIC_ROLES = (MembershipRole.WRITER.value, MembershipRole.VIEWER.value)
_CURRENT = (MembershipStatus.INVITED.value, MembershipStatus.ACTIVE.value)


def plus_required() -> AccessDenied:
    return AccessDenied(
        "Co-owners are part of Journiv Plus and are managed through its sharing routes",
        "plus_required",
    )


def sharing_disabled() -> AccessDenied:
    return AccessDenied("Sharing is turned off on this server", "sharing_disabled")


# --- helpers shared with Plus (same SQL; parity tests) -------------------------


def lock_journal(session: Session, journal_id: uuid.UUID) -> None:
    """Make other membership changes to this journal wait until commit.
    Writes the row without changing it, because SQLite ignores
    SELECT ... FOR UPDATE."""
    session.execute(
        update(Journal)
        .where(col(Journal.id) == journal_id)
        .values(id=Journal.id)
        .execution_options(synchronize_session=False)
    )


def unpublish_entries_without_publish_right(
    session: Session, journal_id: uuid.UUID, user_id: uuid.UUID
) -> int:
    """Unpublish a user's entries in a journal when they lose PUBLISH there
    (removed, left, or demoted from co-owner). Returns how many. A licence
    lapse unpublishes nothing."""
    result = session.execute(
        update(Entry)
        .where(
            col(Entry.journal_id) == journal_id,
            entry_record_owned_by(user_id),
            col(Entry.is_published).is_(True),
        )
        .values(is_published=False, updated_at=utc_now())
        .execution_options(synchronize_session=False)
    )
    return int(getattr(result, "rowcount", 0) or 0)


def record_activity(
    session: Session,
    journal_id: uuid.UUID,
    actor_user_id: Optional[uuid.UUID],
    action: JournalActivityAction,
    *,
    target_user_id: Optional[uuid.UUID] = None,
    extra: Optional[dict] = None,
) -> None:
    session.add(
        JournalActivity(
            journal_id=journal_id,
            actor_user_id=actor_user_id,
            action=action.value,
            target_user_id=target_user_id,
            extra=extra or None,
        )
    )


def _escape_like(text: str) -> str:
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def search_users(
    session: Session, caller_id: uuid.UUID, q: str, limit: int = 10
) -> List[UserSearchResult]:
    """Active users whose name or email contains ``q`` (2-100 characters,
    already stripped), except the caller, ordered by name."""
    pattern = f"%{_escape_like(q)}%"
    rows = session.execute(
        select(col(User.id), col(User.name), col(User.email))
        .where(
            col(User.is_active).is_(True),
            col(User.id) != caller_id,
            or_(
                col(User.name).ilike(pattern, escape="\\"),
                col(User.email).ilike(pattern, escape="\\"),
            ),
        )
        .order_by(func.lower(col(User.name)), col(User.email))
        .limit(max(1, min(limit, 10)))
    ).all()
    return [UserSearchResult(id=uid, name=name, email=str(email)) for uid, name, email in rows]


@dataclass
class _Locked:
    journal: Journal
    access: JournalAccess


class MembershipService:
    """Membership changes, always on behalf of ``user_id``."""

    def __init__(self, session: Session, user_id: uuid.UUID):
        self.session = session
        self.user_id = user_id

    # --- access ---------------------------------------------------------------

    def _access(self, journal_id: uuid.UUID) -> JournalAccess:
        access = resolve_access(self.session, self.user_id, journal_id)
        if access is None:
            raise NotVisible("Journal not found")
        return access

    def _lock(self, journal_id: uuid.UUID) -> _Locked:
        """Check the journal is visible, lock it, then read it and the
        caller's access again: both may have changed while waiting."""
        self._access(journal_id)
        lock_journal(self.session, journal_id)
        access = self._access(journal_id)
        journal = self.session.execute(
            select(Journal)
            .where(col(Journal.id) == journal_id)
            .execution_options(populate_existing=True)
        ).scalar_one()
        return _Locked(journal=journal, access=access)

    def _current_row(self, journal_id: uuid.UUID, user_id: uuid.UUID) -> Optional[JournalMembership]:
        return self.session.execute(
            select(JournalMembership)
            .where(
                col(JournalMembership.journal_id) == journal_id,
                col(JournalMembership.user_id) == user_id,
                col(JournalMembership.status).in_(_CURRENT),
            )
            .execution_options(populate_existing=True)
        ).scalar_one_or_none()

    def _commit(self) -> None:
        try:
            self.session.commit()
        except Exception:
            self.session.rollback()
            raise

    def _refresh_streaks(self, user_ids: Iterable[uuid.UUID]) -> None:
        """Rebuild the writing streak of people who gained or lost sight of
        their own entries here. The change is already saved: failures are logged."""
        from app.services.analytics_service import AnalyticsService

        for user_id in user_ids:
            try:
                AnalyticsService(self.session).recalculate_writing_streak_stats(user_id)
            except Exception as exc:  # noqa: BLE001 - statistics never undo the change
                self.session.rollback()
                log_error(exc, message="Streak update after a membership change failed")

    # --- members ------------------------------------------------------------------

    def list_members(self, journal_id: uuid.UUID) -> List[MemberResponse]:
        """The owner first, then active members; invitations too for callers
        who can invite. Emails only for callers who can invite."""
        access = require(self._access(journal_id), Capability.READ)
        can_invite = access.can(Capability.INVITE_MEMBERS)
        journal = self.session.get(Journal, journal_id)
        assert journal is not None
        owner = self.session.get(User, journal.user_id)
        members = [
            MemberResponse(
                user_id=journal.user_id,
                name=owner.name if owner else FORMER_MEMBER,
                email=str(owner.email) if owner and can_invite else None,
                role="owner",
                status="active",
                joined_at=journal.created_at,
            )
        ]
        statuses = _CURRENT if can_invite else (MembershipStatus.ACTIVE.value,)
        rows = self.session.execute(
            select(JournalMembership, col(User.name), col(User.email))
            .join(User, col(User.id) == col(JournalMembership.user_id))
            .where(
                col(JournalMembership.journal_id) == journal_id,
                col(JournalMembership.status).in_(statuses),
            )
            .order_by(
                # Active first, then invitations; each in the order they came
                (col(JournalMembership.status) == MembershipStatus.INVITED.value),
                func.coalesce(col(JournalMembership.joined_at), col(JournalMembership.invited_at)),
            )
        ).all()
        for membership, name, email in rows:
            members.append(self._member_response(membership, name, email, can_invite))
        return members

    @staticmethod
    def _member_response(
        membership: JournalMembership, name: str, email: object, with_email: bool
    ) -> MemberResponse:
        return MemberResponse(
            user_id=membership.user_id,
            name=name,
            email=str(email) if with_email else None,
            role=membership.role,  # type: ignore[arg-type]
            status=membership.status,  # type: ignore[arg-type]
            invited_at=membership.invited_at,
            joined_at=membership.joined_at,
        )

    def invite(self, journal_id: uuid.UUID, target_user_id: uuid.UUID, role: str) -> MemberResponse:
        if not settings.sharing_enabled:
            raise sharing_disabled()
        if role == MembershipRole.CO_OWNER.value:
            raise plus_required()
        if role not in _BASIC_ROLES:
            raise SharingBadRequest("Unknown role", "invalid_role")

        locked = self._lock(journal_id)
        require(locked.access, Capability.INVITE_MEMBERS)
        if target_user_id == self.user_id:
            raise SharingBadRequest("You can't invite yourself", "cannot_invite_self")
        if target_user_id == locked.journal.user_id:
            raise SharingBadRequest("The owner is already in this journal", "cannot_invite_owner")
        target = self.session.get(User, target_user_id)
        if target is None or not target.is_active:
            raise NotVisible("User not found", "user_not_found")

        existing = self._current_row(journal_id, target_user_id)
        if existing is not None:
            if existing.status == MembershipStatus.ACTIVE.value:
                raise SharingConflict("Already a member of this journal", "already_member")
            raise SharingConflict("Already invited to this journal", "already_invited")

        membership = JournalMembership(
            journal_id=journal_id,
            user_id=target_user_id,
            role=role,
            status=MembershipStatus.INVITED.value,
            invited_by_user_id=self.user_id,
            invited_at=utc_now(),
        )
        self.session.add(membership)
        record_activity(
            self.session,
            journal_id,
            self.user_id,
            JournalActivityAction.MEMBER_INVITED,
            target_user_id=target_user_id,
            extra={"role": role},
        )
        try:
            self.session.commit()
        except IntegrityError:
            # Another request invited the same person a moment ago
            self.session.rollback()
            raise SharingConflict("Already invited to this journal", "already_invited") from None
        except Exception:
            self.session.rollback()
            raise
        return self._member_response(membership, target.name, target.email, True)

    def change_role(self, journal_id: uuid.UUID, target_user_id: uuid.UUID, role: str) -> MemberResponse:
        if role == MembershipRole.CO_OWNER.value:
            raise plus_required()
        if role not in _BASIC_ROLES:
            raise SharingBadRequest("Unknown role", "invalid_role")
        locked = self._lock(journal_id)
        require(locked.access, Capability.CHANGE_MEMBER_ROLES)
        membership = self._current_row(journal_id, target_user_id)
        if membership is None:
            raise NotVisible("Member not found", "member_not_found")
        if membership.role == MembershipRole.CO_OWNER.value:
            raise plus_required()

        old_role = membership.role
        if old_role != role:
            membership.role = role
            membership.updated_at = utc_now()
            self.session.add(membership)
            record_activity(
                self.session,
                journal_id,
                self.user_id,
                JournalActivityAction.MEMBER_ROLE_CHANGED,
                target_user_id=target_user_id,
                extra={"from_role": old_role, "to_role": role},
            )
            self._commit()
        user = self.session.get(User, target_user_id)
        return self._member_response(
            membership,
            user.name if user else FORMER_MEMBER,
            user.email if user else None,
            locked.access.can(Capability.INVITE_MEMBERS),
        )

    def set_include_in_timeline(self, journal_id: uuid.UUID, include: bool) -> None:
        access = self._access(journal_id)
        if access.is_owner:
            raise SharingBadRequest(
                "Your own journals are always in your timeline", "owner_always_in_timeline"
            )
        membership = self._current_row(journal_id, self.user_id)
        if membership is None or membership.status != MembershipStatus.ACTIVE.value:
            raise NotVisible("Journal not found")
        membership.include_in_timeline = include
        membership.updated_at = utc_now()
        self.session.add(membership)
        self._commit()

    def _end_membership(
        self,
        locked: _Locked,
        membership: JournalMembership,
        status: MembershipStatus,
        action: JournalActivityAction,
        extra: Optional[dict] = None,
        *,
        write_activity: bool = True,
    ) -> int:
        """End a current membership; unpublish when an active member goes, and
        clear a pending transfer that names them. Returns unpublished count."""
        was_active = membership.status == MembershipStatus.ACTIVE.value
        now = utc_now()
        membership.status = status.value
        membership.ended_at = now
        membership.updated_at = now
        self.session.add(membership)
        unpublished = 0
        if was_active:
            unpublished = unpublish_entries_without_publish_right(
                self.session, locked.journal.id, membership.user_id
            )
        details = dict(extra or {})
        if unpublished:
            details["unpublished_entries"] = unpublished
        if locked.journal.pending_owner_user_id == membership.user_id:
            locked.journal.pending_owner_user_id = None
            locked.journal.pending_owner_at = None
            self.session.add(locked.journal)
            details["transfer_cleared"] = True
        if write_activity:
            record_activity(
                self.session,
                locked.journal.id,
                self.user_id,
                action,
                target_user_id=membership.user_id,
                extra=details,
            )
        return unpublished

    def remove(self, journal_id: uuid.UUID, target_user_id: uuid.UUID) -> None:
        """Leave (yourself), cancel an invitation, or remove an active member."""
        if target_user_id == self.user_id:
            self.leave(journal_id)
            return
        locked = self._lock(journal_id)
        if not (
            locked.access.can(Capability.REMOVE_MEMBERS)
            or locked.access.can(Capability.INVITE_MEMBERS)
        ):
            # Before looking the person up: the answer mustn't say who is invited
            raise AccessDenied()
        membership = self._current_row(journal_id, target_user_id)
        if membership is None:
            raise NotVisible("Member not found", "member_not_found")

        is_owner = locked.access.is_owner
        was_active = membership.status == MembershipStatus.ACTIVE.value
        target_is_co_owner = membership.role == MembershipRole.CO_OWNER.value
        if membership.status == MembershipStatus.INVITED.value:
            require(locked.access, Capability.INVITE_MEMBERS)
            if target_is_co_owner and not is_owner:
                raise AccessDenied("Only the owner can cancel a co-owner invitation")
            self._end_membership(
                locked,
                membership,
                MembershipStatus.CANCELLED,
                JournalActivityAction.INVITATION_CANCELLED,
            )
        else:
            require(locked.access, Capability.REMOVE_MEMBERS)
            if target_is_co_owner and not is_owner:
                raise AccessDenied("Only the owner can remove a co-owner")
            self._end_membership(
                locked, membership, MembershipStatus.REMOVED, JournalActivityAction.MEMBER_REMOVED
            )
        self._commit()
        if was_active:
            self._refresh_streaks([target_user_id])

    def leave(self, journal_id: uuid.UUID) -> None:
        locked = self._lock(journal_id)
        if locked.access.is_owner:
            raise SharingBadRequest(
                "The owner can't leave. Transfer ownership first, or delete the journal.",
                "owner_cannot_leave",
            )
        require(locked.access, Capability.LEAVE)
        membership = self._current_row(journal_id, self.user_id)
        if membership is None or membership.status != MembershipStatus.ACTIVE.value:
            raise NotVisible("Journal not found")
        self._end_membership(locked, membership, MembershipStatus.LEFT, JournalActivityAction.MEMBER_LEFT)
        self._commit()
        self._refresh_streaks([self.user_id])

    def unshare(self, journal_id: uuid.UUID) -> None:
        """Stop sharing: remove every member, cancel every invitation, clear
        a pending transfer. The owner keeps everything, others' entries too."""
        locked = self._lock(journal_id)
        require(locked.access, Capability.STOP_SHARING)
        rows = self.session.execute(
            select(JournalMembership)
            .where(
                col(JournalMembership.journal_id) == journal_id,
                col(JournalMembership.status).in_(_CURRENT),
            )
            .execution_options(populate_existing=True)
        ).scalars().all()
        cancelled = unpublished = 0
        removed_ids: List[uuid.UUID] = []
        for membership in rows:
            if membership.status == MembershipStatus.ACTIVE.value:
                removed_ids.append(membership.user_id)
                unpublished += self._end_membership(
                    locked, membership, MembershipStatus.REMOVED,
                    JournalActivityAction.MEMBER_REMOVED, write_activity=False,
                )
            else:
                cancelled += 1
                self._end_membership(
                    locked, membership, MembershipStatus.CANCELLED,
                    JournalActivityAction.INVITATION_CANCELLED, write_activity=False,
                )
        if locked.journal.pending_owner_user_id is not None:
            locked.journal.pending_owner_user_id = None
            locked.journal.pending_owner_at = None
            self.session.add(locked.journal)
        extra = {"members_removed": len(removed_ids), "invitations_cancelled": cancelled}
        if unpublished:
            extra["unpublished_entries"] = unpublished
        record_activity(
            self.session, journal_id, self.user_id, JournalActivityAction.SHARING_STOPPED, extra=extra
        )
        self._commit()
        self._refresh_streaks(removed_ids)

    # --- ownership transfer ---------------------------------------------------------

    def propose_transfer(self, journal_id: uuid.UUID, target_user_id: uuid.UUID) -> None:
        locked = self._lock(journal_id)
        require(locked.access, Capability.TRANSFER)
        membership = self._current_row(journal_id, target_user_id)
        target = self.session.get(User, target_user_id)
        if (
            membership is None
            or membership.status != MembershipStatus.ACTIVE.value
            or target is None
            or not target.is_active
        ):
            raise SharingBadRequest(
                "Ownership can only go to an active member of this journal",
                "transfer_target_not_member",
            )
        now = utc_now()
        locked.journal.pending_owner_user_id = target_user_id
        locked.journal.pending_owner_at = now
        locked.journal.updated_at = now
        self.session.add(locked.journal)
        record_activity(
            self.session, journal_id, self.user_id,
            JournalActivityAction.OWNERSHIP_TRANSFER_PROPOSED, target_user_id=target_user_id,
        )
        self._commit()

    def cancel_transfer(self, journal_id: uuid.UUID) -> None:
        locked = self._lock(journal_id)
        require(locked.access, Capability.TRANSFER)
        self._clear_transfer(locked, reason="cancelled")

    def decline_transfer(self, journal_id: uuid.UUID) -> None:
        locked = self._lock(journal_id)
        if locked.journal.pending_owner_user_id != self.user_id:
            raise NotVisible("No ownership transfer for you in this journal", "no_pending_transfer")
        self._clear_transfer(locked, reason="declined")

    def _clear_transfer(self, locked: _Locked, *, reason: str) -> None:
        target = locked.journal.pending_owner_user_id
        if target is None:
            raise NotVisible("No ownership transfer is pending", "no_pending_transfer")
        locked.journal.pending_owner_user_id = None
        locked.journal.pending_owner_at = None
        self.session.add(locked.journal)
        record_activity(
            self.session, locked.journal.id, self.user_id,
            JournalActivityAction.OWNERSHIP_TRANSFER_CANCELLED,
            target_user_id=target, extra={"reason": reason},
        )
        self._commit()

    def accept_transfer(self, journal_id: uuid.UUID) -> None:
        """Become the owner. The old owner stays as a co-owner (a writer
        while the Plus extras are unavailable)."""
        locked = self._lock(journal_id)
        journal = locked.journal
        if journal.pending_owner_user_id != self.user_id:
            raise NotVisible("No ownership transfer for you in this journal", "no_pending_transfer")
        mine = self._current_row(journal_id, self.user_id)
        if mine is None or mine.status != MembershipStatus.ACTIVE.value:
            # Left or removed since it was proposed (those clear it too)
            raise InvitationGone("This transfer is no longer open")

        old_owner_id = journal.user_id
        now = utc_now()
        mine.status = MembershipStatus.LEFT.value
        mine.ended_at = now
        mine.updated_at = now
        self.session.add(mine)
        # Leave the partial unique index free before the old owner's row
        self.session.flush()
        self.session.add(
            JournalMembership(
                journal_id=journal_id,
                user_id=old_owner_id,
                role=MembershipRole.CO_OWNER.value,
                status=MembershipStatus.ACTIVE.value,
                invited_by_user_id=self.user_id,
                invited_at=now,
                joined_at=now,
                is_favorite=journal.is_favorite,
                is_archived=journal.is_archived,
                position=journal.position,
            )
        )
        journal.is_favorite = mine.is_favorite
        journal.is_archived = mine.is_archived
        journal.position = mine.position
        journal.user_id = self.user_id
        journal.pending_owner_user_id = None
        journal.pending_owner_at = None
        journal.updated_at = now
        self.session.add(journal)
        record_activity(
            self.session, journal_id, self.user_id, JournalActivityAction.OWNERSHIP_TRANSFERRED,
            target_user_id=old_owner_id, extra={"reason": "became_owner"},
        )
        self._commit()

    # --- invitations ---------------------------------------------------------------

    def list_invitations(self) -> List[InvitationResponse]:
        owner = aliased(User)
        inviter = aliased(User)
        rows = self.session.execute(
            select(
                JournalMembership,
                Journal,
                col(owner.id),
                col(owner.name),
                col(inviter.id),
                col(inviter.name),
            )
            .join(Journal, col(Journal.id) == col(JournalMembership.journal_id))
            .join(owner, col(owner.id) == col(Journal.user_id))
            .outerjoin(inviter, col(inviter.id) == col(JournalMembership.invited_by_user_id))
            .where(
                col(JournalMembership.user_id) == self.user_id,
                col(JournalMembership.status) == MembershipStatus.INVITED.value,
            )
            .order_by(col(JournalMembership.invited_at).desc())
        ).all()
        result = [
            InvitationResponse(
                kind="member",
                membership_id=membership.id,
                journal_id=journal.id,
                journal_title=journal.title,
                journal_color=journal.color.value if journal.color else None,
                journal_icon=journal.icon,
                owner=UserSummary(id=owner_id, name=owner_name),
                invited_by=UserSummary(id=inviter_id, name=inviter_name) if inviter_id else None,
                role=membership.role,
                invited_at=membership.invited_at,
            )
            for membership, journal, owner_id, owner_name, inviter_id, inviter_name in rows
        ]

        transfers = self.session.execute(
            select(Journal, col(JournalMembership.role), col(owner.id), col(owner.name))
            .join(
                JournalMembership,
                and_(
                    col(JournalMembership.journal_id) == col(Journal.id),
                    col(JournalMembership.user_id) == self.user_id,
                    col(JournalMembership.status) == MembershipStatus.ACTIVE.value,
                ),
            )
            .join(owner, col(owner.id) == col(Journal.user_id))
            .where(col(Journal.pending_owner_user_id) == self.user_id)
        ).all()
        for journal, role, owner_id, owner_name in transfers:
            result.append(
                InvitationResponse(
                    kind="ownership",
                    journal_id=journal.id,
                    journal_title=journal.title,
                    journal_color=journal.color.value if journal.color else None,
                    journal_icon=journal.icon,
                    owner=UserSummary(id=owner_id, name=owner_name),
                    invited_by=UserSummary(id=owner_id, name=owner_name),
                    role=role,
                    invited_at=journal.pending_owner_at or journal.updated_at,
                )
            )
        return result

    def _my_invitation(self, membership_id: uuid.UUID) -> JournalMembership:
        membership = self.session.get(JournalMembership, membership_id)
        if membership is None or membership.user_id != self.user_id:
            raise NotVisible("Invitation not found", "invitation_not_found")
        return membership

    def _locked_invitation(
        self, journal_id: uuid.UUID, membership_id: uuid.UUID
    ) -> JournalMembership:
        """Lock the journal and read the invitation again. It is gone if the
        journal was deleted while waiting."""
        lock_journal(self.session, journal_id)
        membership = self.session.execute(
            select(JournalMembership)
            .where(col(JournalMembership.id) == membership_id)
            .execution_options(populate_existing=True)
        ).scalar_one_or_none()
        if membership is None:
            self.session.rollback()
            raise NotVisible("Invitation not found", "invitation_not_found")
        return membership

    def accept_invitation(self, membership_id: uuid.UUID) -> uuid.UUID:
        """Join the journal. Accepting twice is fine. Returns the journal ID."""
        journal_id = self._my_invitation(membership_id).journal_id
        membership = self._locked_invitation(journal_id, membership_id)
        if membership.status == MembershipStatus.ACTIVE.value:
            self.session.rollback()
            return journal_id
        if membership.status != MembershipStatus.INVITED.value:
            self.session.rollback()
            raise InvitationGone()
        now = utc_now()
        membership.status = MembershipStatus.ACTIVE.value
        membership.joined_at = now
        membership.updated_at = now
        self.session.add(membership)
        record_activity(
            self.session, journal_id, self.user_id, JournalActivityAction.INVITATION_ACCEPTED,
            target_user_id=self.user_id, extra={"role": membership.role},
        )
        self._commit()
        # Someone who rejoins sees what they wrote here before
        self._refresh_streaks([self.user_id])
        return journal_id

    def decline_invitation(self, membership_id: uuid.UUID) -> None:
        journal_id = self._my_invitation(membership_id).journal_id
        membership = self._locked_invitation(journal_id, membership_id)
        if membership.status == MembershipStatus.DECLINED.value:
            self.session.rollback()
            return
        if membership.status != MembershipStatus.INVITED.value:
            self.session.rollback()
            raise InvitationGone()
        now = utc_now()
        membership.status = MembershipStatus.DECLINED.value
        membership.ended_at = now
        membership.updated_at = now
        self.session.add(membership)
        record_activity(
            self.session, journal_id, self.user_id, JournalActivityAction.INVITATION_DECLINED,
            target_user_id=self.user_id,
        )
        self._commit()


__all__ = [
    "JournalRole",
    "MembershipService",
    "lock_journal",
    "record_activity",
    "search_users",
    "unpublish_entries_without_publish_right",
]
