import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client/api";
import type {
  JournalCreate,
  JournalReorderRequest,
  JournalResponse,
  JournalUpdate,
} from "../../api/generated/types.gen";
import { queryKeys } from "../../api/query/keys";
import { lightTap } from "../../platform/haptics";
import { invalidateSharedContent } from "../sharing/invalidateSharedContent";

type List = JournalResponse[];

/**
 * All journal writes in one place, with optimistic cache updates against the
 * single cached list (`queryKeys.journals`) and rollback on failure. Callers
 * surface failure through a `role="alert"` with their own human message; the
 * raw error is never shown.
 */
export function useJournalMutations() {
  const qc = useQueryClient();

  const snapshot = () => qc.getQueryData<List>(queryKeys.journals);
  const write = (next: List) => qc.setQueryData(queryKeys.journals, next);
  const restore = (prev: List | undefined) => {
    if (prev) qc.setQueryData(queryKeys.journals, prev);
  };
  const patch = (id: string, changes: Partial<JournalResponse>) => {
    const prev = snapshot();
    if (prev) write(prev.map((j) => (j.id === id ? { ...j, ...changes } : j)));
    return prev;
  };
  const invalidate = () =>
    qc.invalidateQueries({ queryKey: queryKeys.journals });

  const create = useMutation({
    mutationFn: (body: JournalCreate) => api.createJournal(body),
    // Fails at once without a connection, instead of waiting silently for one
    // behind a form that says "Saving…".
    networkMode: "always",
    onSuccess: invalidate,
  });

  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: JournalUpdate }) =>
      api.updateJournal(id, body),
    onMutate: ({ id, body }) => ({
      prev: patch(id, body as Partial<JournalResponse>),
    }),
    onError: (_e, _v, ctx) => restore(ctx?.prev),
    onSettled: invalidate,
  });

  const toggleFavorite = useMutation({
    mutationFn: (journal: JournalResponse) =>
      api.toggleJournalFavorite(journal.id),
    onMutate: (journal) => {
      lightTap();
      return { prev: patch(journal.id, { is_favorite: !journal.is_favorite }) };
    },
    onError: (_e, _v, ctx) => restore(ctx?.prev),
    onSettled: invalidate,
  });

  const setArchived = useMutation({
    mutationFn: ({ id, archived }: { id: string; archived: boolean }) =>
      archived ? api.archiveJournal(id) : api.unarchiveJournal(id),
    onMutate: ({ id, archived }) => ({
      prev: patch(id, { is_archived: archived }),
    }),
    onError: (_e, _v, ctx) => restore(ctx?.prev),
    onSettled: invalidate,
  });

  const reorder = useMutation({
    mutationFn: (body: JournalReorderRequest) => api.reorderJournals(body),
    onMutate: (body) => {
      const prev = snapshot();
      if (prev) {
        const pos = new Map(body.updates.map((u) => [u.id, u.position]));
        write(
          prev.map((j) =>
            pos.has(j.id) ? { ...j, position: pos.get(j.id) ?? null } : j,
          ),
        );
      }
      return { prev };
    },
    onError: (_e, _v, ctx) => restore(ctx?.prev),
    onSettled: invalidate,
  });

  /** A member's own choice to show a shared journal in their timeline. */
  const setIncludeInTimeline = useMutation({
    mutationFn: ({ id, include }: { id: string; include: boolean }) =>
      api.setIncludeInTimeline(id, include),
    onMutate: ({ id, include }) => ({
      prev: patch(id, { include_in_timeline: include }),
    }),
    onError: (_e, _v, ctx) => restore(ctx?.prev),
    onSettled: () => {
      void invalidate();
      void qc.invalidateQueries({ queryKey: queryKeys.allMoments });
      void qc.invalidateQueries({ queryKey: queryKeys.allMomentCalendars });
      void qc.invalidateQueries({ queryKey: queryKeys.allMediaLibraries });
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.deleteJournal(id),
    // Entries in the journal are gone, some Moments were pruned, and members
    // lost the journal.
    onSuccess: (_data, id) => invalidateSharedContent(qc, id),
  });

  return {
    create,
    update,
    toggleFavorite,
    setArchived,
    reorder,
    setIncludeInTimeline,
    remove,
  };
}
