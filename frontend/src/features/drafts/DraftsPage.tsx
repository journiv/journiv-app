import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { FilePen, Trash2, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { queryKeys } from "../../api/query/keys";
import { currentUserQuery, draftsQuery } from "../../api/query/options";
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
import { draftRepository } from "../editor/draftRepository";
import { LibraryWorkspace } from "../library/LibraryWorkspace";
import { DraftPublishedError, deleteDraft } from "./deleteDraft";
import { buildDraftList, type DraftItem } from "./draftList";
import "./drafts.css";

function draftName(item: DraftItem) {
  return item.title ?? (item.text ? truncate(item.text, 80) : "Untitled draft");
}

/** Opens the ordinary editor; it shows a draft's Done as publishing it. */
function draftLink(item: DraftItem) {
  if (item.localDraftId || !item.server)
    return (
      <Link to="/timeline/new" search={{ q: "", draft: item.localDraftId }} />
    );
  return (
    <Link
      to="/timeline/$momentId/edit"
      params={{ momentId: item.server.momentId }}
      search={{ q: "" }}
    />
  );
}

/** `/drafts` — every entry started and not finished (docs/features/drafts.md). */
export function DraftsPage() {
  const queryClient = useQueryClient();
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
  const [target, setTarget] = useState<DraftItem>();

  const items = useMemo(
    () => buildDraftList(drafts.data?.pages.flat() ?? [], local.data ?? []),
    [drafts.data, local.data],
  );
  // Both sides settle first, so a draft never shows as empty and then fills in.
  const loading = drafts.isLoading || user.isLoading || local.isLoading;

  const remove = useMutation({
    mutationFn: (item: DraftItem) => deleteDraft(item, userId ?? ""),
    onSuccess: () => setTarget(undefined),
    // Refreshed on failure too: a part-finished delete or a draft published
    // elsewhere has changed what belongs in the list.
    onSettled: (_data, _error, item) =>
      Promise.all(
        [
          queryKeys.drafts,
          queryKeys.localDrafts(userId ?? ""),
          queryKeys.allMoments,
          queryKeys.allMomentCalendars,
          queryKeys.allMediaLibraries,
          queryKeys.insights,
          ...(item.server
            ? [
                queryKeys.entry(item.server.entryId),
                queryKeys.moment(item.server.momentId),
              ]
            : []),
        ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      ),
  });

  return (
    <LibraryWorkspace
      title="Drafts"
      intro="Entries you started and haven’t added to a journal yet."
      isLoading={loading}
    >
      {loading && <DraftsSkeleton />}

      {!loading && drafts.isError && (
        <StatusView
          role="alert"
          tone="danger"
          icon={<TriangleAlert size={20} />}
          title="Drafts could not be loaded"
          description={
            items.length
              ? "Only what could be loaded is shown below. Check your connection and try again."
              : "Check your connection and try again."
          }
          action={
            <Button variant="secondary" onClick={() => drafts.refetch()}>
              Try again
            </Button>
          }
        />
      )}

      {!loading && local.isError && (
        <StatusView
          role="alert"
          tone="danger"
          icon={<TriangleAlert size={20} />}
          title="Writing on this device could not be read"
          description="Drafts kept only in this browser may be missing from this list."
          action={
            <Button variant="secondary" onClick={() => local.refetch()}>
              Try again
            </Button>
          }
        />
      )}

      {!loading && !drafts.isError && !local.isError && items.length === 0 && (
        <StatusView
          icon={<FilePen size={20} />}
          title="No drafts"
          description="An entry you leave before pressing Done waits for you here."
        />
      )}

      {!loading && items.length > 0 && (
        <ul
          className="jv-lib-section__grid jv-drafts__list"
          aria-label="Drafts"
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
                  !item.server
                    ? "Only on this device"
                    : item.localKeys.length > 0
                      ? "Writing only on this device"
                      : null,
                  `Edited ${formatDateMedium(item.editedAt)}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                actions={
                  <IconButton
                    label={`Delete draft: ${draftName(item)}`}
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
            {drafts.isFetchingNextPage ? "Loading…" : "Load more"}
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
              ? `Delete “${draftName(target)}”?`
              : "Delete this draft?"
          }
          description={
            target.server
              ? "The writing in this draft will be permanently removed. If you added photos, a mood, tags or other details, they stay as a moment in your Timeline. This cannot be undone."
              : "This writing is only on this device and will be permanently removed. This cannot be undone."
          }
          confirmLabel={remove.isPending ? "Deleting…" : "Delete draft"}
          destructive
          pending={remove.isPending}
          onConfirm={() => remove.mutate(target)}
        >
          {remove.isError && (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription>
                {remove.error instanceof DraftPublishedError
                  ? "This draft has since been added to your journal, so it was not deleted. You can find it in the Timeline."
                  : "The draft couldn’t be deleted. Check your connection and try again."}
              </AlertDescription>
            </Alert>
          )}
        </AppConfirmDialog>
      )}
    </LibraryWorkspace>
  );
}

function DraftsSkeleton() {
  return (
    <ul
      className="jv-lib-section__grid jv-drafts__list"
      role="status"
      aria-label="Loading drafts"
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
