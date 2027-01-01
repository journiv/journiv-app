from app.core.access import Capability, JournalRole
from app.schemas.journal import (
    JournalPermissions,
    JournalResponse,
    PendingTransfer,
    UserSummary,
)
from app.services.journal_service import JournalView

C = Capability


def build_journal_permissions(view: JournalView) -> JournalPermissions:
    caps = view.access.capabilities
    return JournalPermissions(
        can_create_entry=C.CREATE_ENTRY in caps,
        can_edit_others=C.EDIT_OTHERS in caps,
        can_delete_others=C.DELETE_OTHERS in caps,
        can_manage_journal=C.MANAGE_JOURNAL in caps,
        can_invite=C.INVITE_MEMBERS in caps,
        can_change_roles=C.CHANGE_MEMBER_ROLES in caps,
        can_remove_members=C.REMOVE_MEMBERS in caps,
        can_manage_co_owners=C.MANAGE_CO_OWNERS in caps,
        can_transfer=C.TRANSFER in caps,
        can_stop_sharing=C.STOP_SHARING in caps,
        can_delete_journal=C.DELETE_JOURNAL in caps,
        can_leave=C.LEAVE in caps,
        can_export_all=C.EXPORT_ALL in caps,
        can_export_own=C.EXPORT_OWN in caps,
        can_publish=C.PUBLISH in caps,
        can_view_activity=bool(caps & {C.VIEW_ACTIVITY_ALL, C.VIEW_ACTIVITY_MEMBERSHIP}),
    )


def build_journal_response(view: JournalView) -> JournalResponse:
    journal, access = view.journal, view.access
    pending_transfer = None
    if (
        journal.pending_owner_user_id is not None
        and journal.pending_owner_at is not None
        and (access.role is JournalRole.OWNER or journal.pending_owner_user_id == access.user_id)
    ):
        pending_transfer = PendingTransfer(
            to_user=UserSummary(
                id=journal.pending_owner_user_id, name=view.pending_owner_name or ""
            ),
            since=journal.pending_owner_at,
        )
    return JournalResponse(
        id=journal.id,
        user_id=journal.user_id,
        title=journal.title,
        description=journal.description,
        color=journal.color,
        icon=journal.icon,
        entry_template=journal.entry_template,
        is_favorite=view.is_favorite,
        is_archived=view.is_archived,
        position=view.position,
        entry_count=journal.entry_count,
        total_words=journal.total_words,
        last_entry_at=journal.last_entry_at,
        created_at=journal.created_at,
        updated_at=journal.updated_at,
        is_shared=access.is_shared,
        co_editing=journal.co_editing,
        access_role=access.role.value,
        owner=UserSummary(id=journal.user_id, name=view.owner_name),
        member_count=view.member_count,
        pending_invitation_count=(
            view.invited_count if C.INVITE_MEMBERS in access.capabilities else None
        ),
        pending_transfer=pending_transfer,
        include_in_timeline=view.include_in_timeline,
        permissions=build_journal_permissions(view),
    )
