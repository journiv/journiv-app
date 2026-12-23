import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type {
  JournalPermissions,
  JournalResponse,
  UserSummary,
} from "../../api/generated/types.gen";

export type JournalRole = "owner" | "co_owner" | "writer" | "viewer";

/** Everything allowed: what an owner can do in a journal nobody shares. */
export const OWNER_PERMISSIONS: JournalPermissions = {
  can_create_entry: true,
  can_edit_others: true,
  can_delete_others: true,
  can_manage_journal: true,
  can_invite: true,
  can_change_roles: true,
  can_remove_members: true,
  can_manage_co_owners: true,
  can_transfer: true,
  can_stop_sharing: true,
  can_delete_journal: true,
  can_leave: false,
  can_export_all: true,
  can_export_own: true,
  can_publish: true,
  can_view_activity: true,
};

/**
 * What the caller may do in a journal. A response without `permissions` comes
 * from a server that predates sharing, where every journal you can see is your
 * own, so it is treated as the owner's (sharing plan §5.11).
 */
export function journalPermissions(
  journal: Pick<JournalResponse, "permissions"> | undefined | null,
): JournalPermissions {
  return journal?.permissions ?? OWNER_PERMISSIONS;
}

/** You can export or sync something from this journal: viewers can't. */
export function canExportFrom(
  journal: Pick<JournalResponse, "permissions">,
): boolean {
  const perms = journalPermissions(journal);
  return perms.can_export_all || perms.can_export_own;
}

export function journalRole(
  journal: Pick<JournalResponse, "access_role"> | undefined | null,
): JournalRole {
  return journal?.access_role ?? "owner";
}

/** A journal someone else owns that you are a member of. */
export function isMemberJournal(
  journal: Pick<JournalResponse, "access_role"> | undefined | null,
): boolean {
  return journalRole(journal) !== "owner";
}

/** Other people besides you can see this journal. */
export function isSharedJournal(
  journal:
    | Pick<JournalResponse, "is_shared" | "access_role">
    | undefined
    | null,
): boolean {
  return Boolean(journal?.is_shared) || isMemberJournal(journal);
}

/** The backend names a deleted user "Former member", in English. */
export const FORMER_MEMBER_NAME = "Former member";

/** A person's name for attribution, with "Former member" translated. */
export function personName(
  user: Pick<UserSummary, "name"> | null | undefined,
): string {
  if (!user || user.name === FORMER_MEMBER_NAME) {
    return i18n._(msg`Former member`);
  }
  return user.name;
}
