import { useLingui } from "@lingui/react/macro";
import {
  type QueryClient,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { Download, Star, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { api } from "../../api/client/api";
import type {
  EntryResponse,
  JournalResponse,
  MomentResponse,
} from "../../api/generated/types.gen";
import { queryKeys } from "../../api/query/keys";
import { momentQuery } from "../../api/query/options";
import { useBootMode } from "../../app/offline/offlineMode";
import type { AppMenuAction } from "../../components/journiv/AppAdaptiveMenu";
import { toast } from "../../components/ui/toast";
import { momentTitle } from "../../lib/moment";
import { saveBlobInBrowser } from "../../lib/saveInBrowser";
import { isNativeApp } from "../../platform/env";
import { lightTap } from "../../platform/haptics";
import { safeName, saveBlobInApp } from "../../platform/saveFile";
import { journalPermissions } from "../sharing/permissions";
import { DeleteEntryDialog } from "./DeleteEntryDialog";

// One stable id so the pending toast can be resolved (closed) on settle rather
// than lingering next to the outcome.
const PDF_TOAST_ID = "reader-entry-pdf";

/**
 * What the caller may do with a Moment's entry. Shared journals: viewers read
 * only; others edit and delete what the server allows (sharing plan §5.11,
 * item 5). Every flag defaults to "yes", which is what a server without sharing
 * means. `entry`, once it is loaded, has the server's own answer; a list has
 * only the Moment and its journal, which lead to the same one.
 */
export function entryPermissions(
  moment: MomentResponse,
  journal: JournalResponse | undefined,
  entry?: Pick<EntryResponse, "can_edit" | "can_delete">,
) {
  const mine = moment.can_edit ?? true;
  const perms = journalPermissions(journal);
  // Someone else's needs a journal that says so, not one still loading.
  const others = Boolean(!mine && moment.entry && journal);
  return {
    /** Your own flag on your own entry. */
    canFavorite: mine && Boolean(moment.entry),
    canEdit:
      entry?.can_edit ??
      (mine ? perms.can_create_entry : others && perms.can_edit_others),
    canDelete:
      Boolean(moment.entry) &&
      (entry?.can_delete ??
        (mine ? perms.can_create_entry : others && perms.can_delete_others)),
  };
}

/** Changes one Moment in every loaded list, or takes it out (null), so that the
 *  list answers at once instead of after all its pages are loaded again. */
function updateInLists(
  queryClient: QueryClient,
  momentId: string,
  update: (moment: MomentResponse) => MomentResponse | null,
) {
  type Page = { items?: MomentResponse[] };
  const inPage = <T extends Page>(page: T): T =>
    page?.items?.some((item) => item.id === momentId)
      ? {
          ...page,
          items: page.items.flatMap((item) =>
            item.id === momentId ? (update(item) ?? []) : item,
          ),
        }
      : page;
  queryClient.setQueriesData<{ pages?: Page[] } & Page>(
    { queryKey: queryKeys.allMoments },
    (data) =>
      data?.pages
        ? { ...data, pages: data.pages.map(inPage) }
        : data && inPage(data),
  );
}

/**
 * Favorite, download and delete for one entry at a time, with their messages
 * and the question before deleting. The reader and the timeline's own menu both
 * use it, so an action works the same in either.
 */
export function useEntryActions({
  onMomentGone,
}: {
  /** The entry was all the Moment had, so it is gone too. */
  onMomentGone?: () => void;
} = {}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const offline = useBootMode() === "offline-restricted";
  const isPdfRetryInFlight = useRef(false);
  const isFavoriteRetryInFlight = useRef(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  // Kept after close so the dialog keeps its title while it animates out.
  const [toDelete, setToDelete] = useState<MomentResponse>();

  const toggleFavorite = useMutation({
    mutationFn: ({
      entryId,
      isFavorite,
    }: {
      momentId: string;
      entryId: string;
      isFavorite: boolean;
    }) => api.setEntryFavorite(entryId, isFavorite),
    onMutate: lightTap,
    onSuccess: async (updatedEntry, { momentId }) => {
      await queryClient.cancelQueries({
        queryKey: queryKeys.entry(updatedEntry.id),
      });
      queryClient.setQueryData(queryKeys.entry(updatedEntry.id), updatedEntry);
      const withFavorite = (moment: MomentResponse): MomentResponse =>
        moment.entry?.id === updatedEntry.id
          ? {
              ...moment,
              entry: {
                ...moment.entry,
                is_favorite: updatedEntry.is_favorite,
              },
            }
          : moment;
      queryClient.setQueryData<MomentResponse>(
        queryKeys.moment(momentId),
        (moment) => moment && withFavorite(moment),
      );
      updateInLists(queryClient, momentId, withFavorite);
      void queryClient.invalidateQueries({ queryKey: queryKeys.allMoments });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.moment(momentId),
      });
    },
    onSettled: () => {
      isFavoriteRetryInFlight.current = false;
    },
    onError: (_error, variables) => {
      toast.add({
        type: "error",
        priority: "high",
        description: t`Couldn’t update favorite status. Try again.`,
        actionProps: {
          children: t`Retry`,
          onClick: () => {
            if (isFavoriteRetryInFlight.current) return;
            isFavoriteRetryInFlight.current = true;
            toggleFavorite.mutate(variables);
          },
        },
      });
    },
  });

  const download = useMutation({
    mutationFn: async ({ moment }: { moment: MomentResponse }) => {
      if (!moment.entry) return;
      const { blob } = await api.downloadEntryPdf(moment.entry.id);
      // The server names it after the entry's id, which says nothing later.
      const name = [moment.logged_date_tz, momentTitle(moment)];
      const filename = safeName(`${name.filter(Boolean).join(" ")}.pdf`);
      if (isNativeApp()) await saveBlobInApp(blob, filename);
      else saveBlobInBrowser(blob, filename);
    },
    onMutate: () => {
      // The action menu closes on select, so its disabled "Downloading PDF…"
      // item is not on screen while the PDF renders. A pending toast carries
      // that state instead; the browser's own download is the success signal,
      // so success just clears this toast.
      toast.add({
        id: PDF_TOAST_ID,
        type: "loading",
        description: t`Preparing your PDF…`,
        timeout: 0,
      });
    },
    onSuccess: () => {
      toast.close(PDF_TOAST_ID);
    },
    onSettled: () => {
      isPdfRetryInFlight.current = false;
    },
    onError: (_error, variables) => {
      toast.close(PDF_TOAST_ID);
      toast.add({
        type: "error",
        priority: "high",
        description: t`Couldn’t download PDF. Try again.`,
        actionProps: {
          children: t`Retry`,
          onClick: () => {
            if (isPdfRetryInFlight.current) return;
            isPdfRetryInFlight.current = true;
            download.mutate(variables);
          },
        },
      });
    },
  });

  const remove = useMutation({
    mutationFn: async ({
      momentId,
      entryId,
    }: {
      momentId: string;
      entryId: string;
    }) => {
      await api.deleteEntry(entryId);

      queryClient.removeQueries({ queryKey: queryKeys.entry(entryId) });
      await queryClient.invalidateQueries({
        queryKey: queryKeys.moment(momentId),
        refetchType: "none",
      });
      let survived = true;
      try {
        await queryClient.fetchQuery({
          ...momentQuery(momentId),
          retry: false,
          staleTime: 0,
        });
      } catch {
        queryClient.removeQueries({ queryKey: queryKeys.moment(momentId) });
        survived = false;
      }
      updateInLists(queryClient, momentId, (moment) =>
        survived ? { ...moment, entry: null } : null,
      );
      for (const queryKey of [
        queryKeys.allMoments,
        queryKeys.allMomentCalendars,
        queryKeys.allMediaLibraries,
        queryKeys.journals,
        queryKeys.tags,
        queryKeys.insights,
      ])
        void queryClient.invalidateQueries({ queryKey });
      return survived;
    },
    onSuccess: (momentSurvived) => {
      setDeleteOpen(false);
      if (!momentSurvived) onMomentGone?.();
    },
  });

  /** For a button or a menu. `isFavorite` is what it is now. */
  const favoriteAction = (moment: MomentResponse, isFavorite: boolean) => ({
    label: offline
      ? t`Favorites need a connection`
      : isFavorite
        ? t`Remove from favorites`
        : t`Add to favorites`,
    icon: Star,
    disabled: offline || toggleFavorite.isPending,
    onSelect: () => {
      if (offline || !moment.entry) return;
      toggleFavorite.mutate({
        momentId: moment.id,
        entryId: moment.entry.id,
        isFavorite: !isFavorite,
      });
    },
  });

  const menuActions = (
    moment: MomentResponse,
    { canDelete }: { canDelete: boolean },
  ): AppMenuAction[] =>
    moment.entry
      ? [
          {
            kind: "command",
            id: "download-pdf",
            label: download.isPending ? t`Downloading PDF…` : t`Download PDF`,
            icon: Download,
            disabled: download.isPending,
            onSelect: () => download.mutate({ moment }),
          },
          ...(canDelete
            ? ([
                {
                  kind: "command",
                  id: "delete-entry",
                  label: offline
                    ? t`Delete entry (needs a connection)`
                    : t`Delete entry…`,
                  icon: Trash2,
                  destructive: true,
                  separatorBefore: true,
                  disabled: offline,
                  onSelect: () => {
                    if (offline) return;
                    remove.reset();
                    setToDelete(moment);
                    setDeleteOpen(true);
                  },
                },
              ] satisfies AppMenuAction[])
            : []),
        ]
      : [];

  const deleteDialog = toDelete?.entry && (
    <DeleteEntryDialog
      open={deleteOpen}
      onOpenChange={setDeleteOpen}
      entryTitle={momentTitle(toDelete)}
      deleting={remove.isPending}
      failed={remove.isError}
      onConfirm={() => {
        if (toDelete.entry)
          remove.mutate({ momentId: toDelete.id, entryId: toDelete.entry.id });
      }}
    />
  );

  return { offline, favoriteAction, menuActions, deleteDialog };
}
