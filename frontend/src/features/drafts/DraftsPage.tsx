import { i18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { FilePen, Trash2, TriangleAlert } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { isNotFound } from "../../api/client/errors";
import { queryKeys } from "../../api/query/keys";
import {
  currentUserQuery,
  draftsQuery,
  momentQuery,
} from "../../api/query/options";
import { useBootMode } from "../../app/offline/offlineMode";
import { AppConfirmDialog } from "../../components/journiv/AppConfirmDialog";
import { JournalDot } from "../../components/journiv/JournalBadge";
import { LibraryRow } from "../../components/journiv/LibraryRow";
import { StatusView } from "../../components/journiv/StatusView";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { IconButton } from "../../components/ui/icon-button";
import { Skeleton } from "../../components/ui/skeleton";
import { formatDateMedium } from "../../lib/datetime";
import { truncate } from "../../lib/moment";
import { useJournalLookup } from "../../lib/useJournalLookup";
import { DraftStorageError, draftRepository } from "../editor/draftRepository";
import {
  RecordingStorageError,
  recordingRepository,
} from "../editor/recordingRepository";
import { LibraryWorkspace } from "../library/LibraryWorkspace";
import {
  DeleteAllDraftsError,
  DraftPublishedError,
  deleteAllDrafts,
  deleteDraft,
} from "./deleteDraft";
import {
  buildDraftList,
  type DraftItem,
  type ServerDraft,
  unresolvedMomentIds,
} from "./draftList";
import "./drafts.css";

function draftName(item: DraftItem) {
  return (
    item.title ??
    (item.text
      ? truncate(item.text, 80)
      : item.voiceNote
        ? i18n._(msg`Voice note`)
        : i18n._(msg`Untitled draft`))
  );
}

/** Opens the ordinary editor; it shows a draft's Done as publishing it. */
function draftLink(item: DraftItem) {
  if (item.localDraftId || !item.server)
    return (
      <Link
        to="/timeline/new"
        search={{ q: "", draft: item.localDraftId, fromDrafts: true }}
      />
    );
  return (
    <Link
      to="/timeline/$momentId/edit"
      params={{ momentId: item.server.momentId }}
      search={{ q: "" }}
    />
  );
}

/** Where the writing is, when it is not all on the server. */
function storageNote(item: DraftItem) {
  if (!item.localKeys.length) return null;
  return item.server || item.unverified
    ? i18n._(msg`Writing only on this device`)
    : i18n._(msg`Only on this device`);
}

function deleteErrorMessage(error: Error) {
  if (error instanceof DraftPublishedError)
    return i18n._(
      msg`This draft has since been added to your journal, so it was not deleted. You can find it in the Timeline.`,
    );
  if (
    error instanceof DraftStorageError ||
    error instanceof RecordingStorageError
  )
    return i18n._(
      msg`This browser’s storage couldn’t be reached, so the draft wasn’t fully deleted. Try again.`,
    );
  return i18n._(
    msg`The draft couldn’t be deleted. Check your connection and try again.`,
  );
}

function deleteAllErrorMessage(error: Error) {
  if (error instanceof DeleteAllDraftsError) {
    const parts: string[] = [];
    if (error.published > 0) {
      parts.push(
        plural(error.published, {
          one: "1 draft has since been added to your journal, so it was not deleted. You can find it in the Timeline.",
          other:
            "# drafts have since been added to your journal, so they were not deleted. You can find them in the Timeline.",
        }),
      );
    }
    if (error.failed > 0) {
      parts.push(
        error.storageError
          ? i18n._(
              msg`This browser’s storage couldn’t be reached, so some drafts weren’t fully deleted. Try again.`,
            )
          : i18n._(
              msg`Some drafts couldn’t be deleted. Check your connection and try again.`,
            ),
      );
    }
    if (parts.length > 0) return parts.join(" ");
  }
  return i18n._(
    msg`The drafts couldn’t be deleted. Check your connection and try again.`,
  );
}

/** `/drafts` — every entry started and not finished (docs/features/drafts.md). */
export function DraftsPage() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const offline = useBootMode() === "offline-restricted";
  const journals = useJournalLookup();
  const user = useQuery(currentUserQuery());
  const userId = user.data?.id;
  const drafts = useInfiniteQuery(draftsQuery());
  const local = useQuery({
    queryKey: queryKeys.localDrafts(userId ?? ""),
    queryFn: () => draftRepository.listForUser(userId ?? ""),
    enabled: Boolean(userId),
    networkMode: "always",
    retry: false,
    staleTime: 0,
  });
  // For voice notes whose draft is gone. A database of its own, so it can fail
  // when the drafts can be read.
  const recordings = useQuery({
    queryKey: queryKeys.localRecordings(userId ?? ""),
    queryFn: () => recordingRepository.listUnfinished(userId ?? ""),
    enabled: Boolean(userId),
    networkMode: "always",
    retry: false,
    staleTime: 0,
  });
  // Without the user there is no telling whose writing on this device to read.
  const userUnknown = user.isError && !userId;
  const unread = [local, recordings].filter(
    (query) => query.isError || (query.isFetched && !query.data),
  );
  const deviceUnread = userUnknown || unread.length > 0;
  const retryDevice = () => {
    if (userUnknown) void user.refetch();
    else for (const query of unread) void query.refetch();
  };
  const [target, setTarget] = useState<DraftItem>();
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  /**
   * Failed items retained from a partial bulk delete (with their original
   * `localKeys`) so retrying still cleans up voice notes even after the local
   * draft record has disappeared from the refreshed list.
   */
  const [retryBatch, setRetryBatch] = useState<DraftItem[] | null>(null);

  const entries = useMemo(() => drafts.data?.pages.flat() ?? [], [drafts.data]);
  // Not while a failed read of this device is tried again: what could be read
  // stays, and so does the message.
  const settled =
    !drafts.isLoading &&
    !user.isLoading &&
    [local, recordings].every((query) => query.isFetched || !query.isLoading);
  const momentIds = useMemo(
    () => (settled ? unresolvedMomentIds(entries, local.data ?? []) : []),
    [settled, entries, local.data],
  );
  const moments = useQueries({
    queries: momentIds.map((id) => ({ ...momentQuery(id), staleTime: 0 })),
  });
  const items = buildDraftList(
    entries,
    local.data ?? [],
    new Map(
      momentIds.map((id, index): [string, ServerDraft | null | undefined] => {
        const { data, error } = moments[index];
        return [id, isNotFound(error) ? null : data && (data.entry ?? null)];
      }),
    ),
    // Without the drafts there is no telling which voice notes lost theirs.
    local.data ? recordings.data : [],
  );
  // Every side settles first, so a draft never shows as empty and then fills in.
  const loading = !settled || moments.some((moment) => moment.isLoading);

  /** For a delete that has to be retried; see `deleteDraft`. */
  const resolvedEntries = useRef(new Map<string, string>());
  const remove = useMutation({
    mutationFn: async (item: DraftItem) => {
      if (!userId) throw new Error("The signed-in user is not known");
      await deleteDraft(item, userId, resolvedEntries.current);
    },
    onSuccess: () => setTarget(undefined),
    // Refreshed on failure too: a part-finished delete or a draft published
    // elsewhere has changed what belongs in the list.
    onSettled: (_data, _error, item) =>
      Promise.all(
        [
          queryKeys.drafts,
          queryKeys.localDrafts(userId ?? ""),
          queryKeys.localRecordings(userId ?? ""),
          queryKeys.allMoments,
          queryKeys.allMomentCalendars,
          queryKeys.allMediaLibraries,
          queryKeys.insights,
          ...(item.server
            ? [
                queryKeys.entry(item.server.entryId),
                queryKeys.moment(item.server.momentId),
              ]
            : item.momentId
              ? [queryKeys.moment(item.momentId)]
              : []),
        ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      ),
  });

  const removeAll = useMutation({
    mutationFn: async (batch: readonly DraftItem[]) => {
      if (!userId) throw new Error("The signed-in user is not known");
      await deleteAllDrafts(batch, userId, resolvedEntries.current);
    },
    onSuccess: () => {
      setRetryBatch(null);
      setConfirmDeleteAll(false);
    },
    onError: (error) => {
      if (error instanceof DeleteAllDraftsError) {
        setRetryBatch(error.failedItems);
      }
    },
    onSettled: (_data, _error, batch) =>
      Promise.all(
        [
          queryKeys.drafts,
          queryKeys.localDrafts(userId ?? ""),
          queryKeys.localRecordings(userId ?? ""),
          queryKeys.allMoments,
          queryKeys.allMomentCalendars,
          queryKeys.allMediaLibraries,
          queryKeys.insights,
          ...batch.flatMap((item) =>
            item.server
              ? [
                  queryKeys.entry(item.server.entryId),
                  queryKeys.moment(item.server.momentId),
                ]
              : item.momentId
                ? [queryKeys.moment(item.momentId)]
                : [],
          ),
        ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      ),
  });

  const hasMore = Boolean(drafts.hasNextPage);
  const hasPendingRetry = Boolean(retryBatch && retryBatch.length > 0);
  const deleteAllTarget = retryBatch ?? items;

  return (
    <LibraryWorkspace
      title={t`Drafts`}
      intro={t`Entries you started and haven’t added to a journal yet.`}
      isLoading={loading}
      actions={
        <Button
          variant="destructive"
          disabled={
            offline ||
            loading ||
            // "All" would leave out what couldn't be listed.
            deviceUnread ||
            (items.length === 0 && !hasPendingRetry) ||
            remove.isPending ||
            removeAll.isPending
          }
          onClick={() => {
            if (!hasPendingRetry) removeAll.reset();
            setConfirmDeleteAll(true);
          }}
        >
          <Trash2 aria-hidden="true" size={16} />
          {hasMore ? (
            <Trans>Delete loaded drafts…</Trans>
          ) : (
            <Trans>Delete all drafts…</Trans>
          )}
        </Button>
      }
    >
      {loading && <DraftsSkeleton />}

      {!loading && drafts.isError && (
        <StatusView
          role="alert"
          tone="danger"
          icon={<TriangleAlert size={20} />}
          title={t`Drafts could not be loaded`}
          description={
            items.length
              ? t`Only what could be loaded is shown below. Check your connection and try again.`
              : t`Check your connection and try again.`
          }
          action={
            <Button variant="secondary" onClick={() => drafts.refetch()}>
              <Trans>Try again</Trans>
            </Button>
          }
        />
      )}

      {!loading && deviceUnread && (
        <StatusView
          role="alert"
          tone="danger"
          icon={<TriangleAlert size={20} />}
          title={t`Writing on this device could not be read`}
          description={t`Drafts kept only in this browser may be missing from this list.`}
          action={
            <Button variant="secondary" onClick={retryDevice}>
              <Trans>Try again</Trans>
            </Button>
          }
        />
      )}

      {!loading && !drafts.isError && !deviceUnread && items.length === 0 && (
        <StatusView
          icon={<FilePen size={20} />}
          title={t`No drafts`}
          description={t`An entry you leave before pressing Done waits for you here.`}
        />
      )}

      {!loading && items.length > 0 && (
        <ul
          className="jv-lib-section__grid jv-drafts__list"
          aria-label={t`Drafts`}
        >
          {items.map((item) => {
            const journal = journals.get(item.journalId);
            return (
              <LibraryRow
                key={item.id}
                rowLink={draftLink(item)}
                leading={<JournalDot journal={journal} />}
                title={draftName(item)}
                meta={[
                  journal?.title,
                  storageNote(item),
                  t`Edited ${formatDateMedium(item.editedAt)}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                actions={
                  <IconButton
                    label={t`Delete draft: ${draftName(item)}`}
                    disabled={offline || removeAll.isPending}
                    onClick={() => {
                      remove.reset();
                      setTarget(item);
                    }}
                  >
                    <Trash2 aria-hidden="true" size={16} />
                  </IconButton>
                }
              />
            );
          })}
        </ul>
      )}

      {drafts.hasNextPage && (
        <div className="jv-drafts__more">
          <Button
            variant="secondary"
            onClick={() => drafts.fetchNextPage()}
            disabled={drafts.isFetchingNextPage}
          >
            {drafts.isFetchingNextPage ? t`Loading…` : t`Load more`}
          </Button>
        </div>
      )}

      {target && (
        <AppConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open && !remove.isPending) setTarget(undefined);
          }}
          title={
            target.title || target.text
              ? t`Delete “${draftName(target)}”?`
              : t`Delete this draft?`
          }
          description={
            target.server || target.unverified
              ? t`The writing in this draft will be permanently removed. If you added photos, a mood, tags or other details, they stay as a moment in your Timeline. This cannot be undone.`
              : target.voiceNote
                ? t`This voice note is only on this device and will be permanently removed. This cannot be undone.`
                : t`This writing is only on this device and will be permanently removed. This cannot be undone.`
          }
          confirmLabel={remove.isPending ? t`Deleting…` : t`Delete draft`}
          destructive
          pending={remove.isPending}
          onConfirm={() => remove.mutate(target)}
        >
          {remove.isError && (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription>
                {deleteErrorMessage(remove.error)}
              </AlertDescription>
            </Alert>
          )}
        </AppConfirmDialog>
      )}

      {confirmDeleteAll && (
        <AppConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open && !removeAll.isPending) {
              setConfirmDeleteAll(false);
              // Keep non-empty retryBatch across close/reopen so failed items
              // (e.g. orphaned voice notes after local draft removal) remain
              // retryable until removeAll succeeds.
              setRetryBatch((current) =>
                current && current.length > 0 ? current : null,
              );
            }
          }}
          title={
            retryBatch !== null && deleteAllTarget.length === 0
              ? t`Some drafts were not deleted`
              : hasMore && retryBatch === null
                ? plural(deleteAllTarget.length, {
                    one: "Delete 1 loaded draft?",
                    other: "Delete # loaded drafts?",
                  })
                : plural(deleteAllTarget.length, {
                    one: "Delete 1 draft?",
                    other: "Delete # drafts?",
                  })
          }
          description={
            hasMore && retryBatch === null
              ? t`Only the drafts currently loaded on this page will be removed. All writing in these drafts will be permanently removed. Any photos, moods, tags or other details stay as moments in your Timeline. This cannot be undone.`
              : deleteAllTarget.some((item) => item.server || item.unverified)
                ? t`All writing in these drafts will be permanently removed. Any photos, moods, tags or other details stay as moments in your Timeline. This cannot be undone.`
                : t`All writing in these drafts is only on this device and will be permanently removed. This cannot be undone.`
          }
          confirmLabel={
            removeAll.isPending
              ? t`Deleting…`
              : retryBatch !== null
                ? deleteAllTarget.length > 0
                  ? t`Try again`
                  : t`Close`
                : hasMore
                  ? t`Delete loaded drafts`
                  : t`Delete all drafts`
          }
          destructive={deleteAllTarget.length > 0}
          pending={removeAll.isPending}
          onConfirm={() => {
            if (deleteAllTarget.length === 0) {
              setConfirmDeleteAll(false);
              setRetryBatch(null);
              return;
            }
            removeAll.mutate(deleteAllTarget);
          }}
        >
          {removeAll.isError && (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription>
                {deleteAllErrorMessage(removeAll.error)}
              </AlertDescription>
            </Alert>
          )}
        </AppConfirmDialog>
      )}
    </LibraryWorkspace>
  );
}

function DraftsSkeleton() {
  const { t } = useLingui();
  return (
    <ul
      className="jv-lib-section__grid jv-drafts__list"
      role="status"
      aria-label={t`Loading drafts`}
    >
      {["a", "b", "c", "d"].map((key) => (
        <li className="jv-lib-row" key={key}>
          <Skeleton height="0.9rem" width="45%" />
          <Skeleton height="0.75rem" width="30%" />
        </li>
      ))}
    </ul>
  );
}
