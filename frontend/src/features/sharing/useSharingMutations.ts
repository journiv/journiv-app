import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client/api";
import { queryKeys } from "../../api/query/keys";
import { invalidateSharedContent } from "./invalidateSharedContent";

type Role = "co_owner" | "writer" | "viewer";

/** Every sharing write for one journal. Each one refreshes the members list,
 *  and those that change who sees what refresh shared content too. */
export function useSharingMutations(journalId: string) {
  const qc = useQueryClient();
  const refreshMembers = () =>
    qc.invalidateQueries({ queryKey: queryKeys.journalSharing(journalId) });
  const refreshAll = () => invalidateSharedContent(qc, journalId);

  const invite = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: Role }) =>
      role === "co_owner"
        ? api.inviteCoOwner(journalId, userId)
        : api.inviteMember(journalId, userId, role),
    onSuccess: () =>
      Promise.all([
        refreshMembers(),
        qc.invalidateQueries({ queryKey: queryKeys.journals }),
      ]),
  });

  const changeRole = useMutation({
    mutationFn: ({
      userId,
      from,
      to,
    }: {
      userId: string;
      from: Role;
      to: Role;
    }) =>
      // Any change to or from co-owner is a Journiv Plus route.
      from === "co_owner" || to === "co_owner"
        ? api.changeCoOwnerRole(journalId, userId, to)
        : api.changeMemberRole(journalId, userId, to),
    onSuccess: refreshAll,
  });

  /** Cancel an invitation, or remove a member. */
  const remove = useMutation({
    mutationFn: (userId: string) => api.removeMember(journalId, userId),
    onSuccess: refreshAll,
  });

  const leave = useMutation({
    mutationFn: () => api.leaveJournal(journalId),
    onSuccess: refreshAll,
  });

  const stopSharing = useMutation({
    mutationFn: () => api.stopSharing(journalId),
    onSuccess: refreshAll,
  });

  const setCoEditing = useMutation({
    mutationFn: (coEditing: boolean) =>
      api.updateJournal(journalId, { co_editing: coEditing }),
    onSuccess: refreshAll,
  });

  const proposeTransfer = useMutation({
    mutationFn: (userId: string) => api.proposeTransfer(journalId, userId),
    onSuccess: refreshAll,
  });

  const cancelTransfer = useMutation({
    mutationFn: () => api.cancelTransfer(journalId),
    onSuccess: refreshAll,
  });

  return {
    invite,
    changeRole,
    remove,
    leave,
    stopSharing,
    setCoEditing,
    proposeTransfer,
    cancelTransfer,
  };
}

/** Accept or decline what the invitations list shows. */
export function useInvitationMutations() {
  const qc = useQueryClient();
  const refresh = () => invalidateSharedContent(qc);
  const accept = useMutation({
    mutationFn: (item: {
      kind: "member" | "ownership";
      membership_id?: string | null;
      journal_id: string;
    }): Promise<unknown> =>
      item.kind === "ownership"
        ? api.acceptTransfer(item.journal_id)
        : api.acceptInvitation(item.membership_id ?? ""),
    onSettled: refresh,
  });
  const decline = useMutation({
    mutationFn: (item: {
      kind: "member" | "ownership";
      membership_id?: string | null;
      journal_id: string;
    }): Promise<unknown> =>
      item.kind === "ownership"
        ? api.declineTransfer(item.journal_id)
        : api.declineInvitation(item.membership_id ?? ""),
    onSettled: refresh,
  });
  return { accept, decline };
}
