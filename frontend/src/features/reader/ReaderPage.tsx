import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useNavigate,
  useParams,
  useRouter,
  useSearch,
} from "@tanstack/react-router";
import {
  ArrowLeft,
  Download,
  Images,
  NotebookPen,
  Pencil,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api/client/api";
import { queryKeys } from "../../api/query/keys";
import { entryQuery, momentQuery, promptQuery } from "../../api/query/options";
import { useBootMode } from "../../app/offline/offlineMode";
import {
  AppAdaptiveMenu,
  type AppMenuAction,
} from "../../components/journiv/AppAdaptiveMenu";
import { EntryHeader } from "../../components/journiv/EntryHeader";
import { JournalBadge } from "../../components/journiv/JournalBadge";
import { MomentChips } from "../../components/journiv/MomentChips";
import { MomentMediaGallery } from "../../components/journiv/MomentMediaGallery";
import {
  MediaViewer,
  momentMediaToViewerItems,
} from "../../components/journiv/media/MediaViewer";
import { shouldClearMediaParam } from "../../components/journiv/media/mediaViewerNav";
import { PageBar } from "../../components/journiv/PageBar";
import { StatusView } from "../../components/journiv/StatusView";
import { useMomentMedia } from "../../components/journiv/useMomentMedia";
import { Button } from "../../components/ui/button";
import { IconButton } from "../../components/ui/icon-button";
import { Skeleton } from "../../components/ui/skeleton";
import { toast } from "../../components/ui/toast";
import { mediaPath } from "../../lib/mediaUrl";
import { momentKind, momentKindLabel, momentTitle } from "../../lib/moment";
import { useJournalLookup } from "../../lib/useJournalLookup";
import { EMPTY_DELTA } from "../editor/deltaProfile";
import { planReaderContent, QuillReader } from "../editor/QuillReader";
import { useAnchorPruning } from "../editor/useAnchorPruning";
import { PromptBanner } from "../prompts/PromptBanner";
import { scopeSearchFrom } from "../timeline/momentScope";
import { DeleteEntryDialog } from "./DeleteEntryDialog";
import "./reader.css";

// One stable id so the pending toast can be resolved (closed) on settle rather
// than lingering next to the outcome.
const PDF_TOAST_ID = "reader-entry-pdf";

export function ReaderPage() {
  const { t } = useLingui();
  const { momentId, journalId } = useParams({ strict: false }) as {
    momentId: string;
    journalId?: string;
  };
  const search = useSearch({ strict: false }) as {
    q?: string;
    view?: "calendar" | "media";
    month?: string;
    date?: string;
    person?: string;
    tag?: string;
    activity?: string;
    mood?: string;
    goal?: string;
    media?: string;
  };
  const { q = "", view, month, date, media: mediaParam } = search;
  const navigate = useNavigate();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const offline = useBootMode() === "offline-restricted";
  const isPdfRetryInFlight = useRef(false);
  // Carry the list-pane mode back so Back returns to the calendar or grid the
  // reader was opened from, not the plain list.
  const listSearch = {
    q,
    ...(view ? { view, month, date } : {}),
    ...scopeSearchFrom(search),
  };
  const journals = useJournalLookup();
  const moment = useQuery(momentQuery(momentId));
  const entry = useQuery({
    ...entryQuery(moment.data?.entry?.id ?? ""),
    enabled: Boolean(moment.data?.entry?.id),
  });
  // Prompt attribution is supplementary reading context: a missing or deleted
  // prompt never blocks the Moment itself from rendering.
  const prompt = useQuery({
    ...promptQuery(moment.data?.prompt_id ?? ""),
    enabled: Boolean(moment.data?.prompt_id),
  });
  // One media query for the whole reader: the prose resolves inline embeds from
  // it, and the gallery renders whatever is left over.
  const media = useMomentMedia(momentId, (moment.data?.media_count ?? 0) > 0);
  // Housekeeping for device-local dictation anchors whose media is gone — the
  // reader is where a writer lands after a save that dropped a recording.
  useAnchorPruning({
    momentId,
    mediaCount: moment.data?.media_count,
    media,
  });

  // Full-screen viewer. The array is the moment's ready image + video media
  // (inline and attached, in order) so prev/next walks everything; `mediaParam`
  // is the id of the open item, or absent when closed.
  const viewerItems = useMemo(
    () => momentMediaToViewerItems(media.items),
    [media.items],
  );
  const brokenViewerIds = useMemo(
    () => new Set(Object.keys(media.broken)),
    [media.broken],
  );
  const viewerPathToId = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of viewerItems) {
      if (item.src) map.set(mediaPath(item.src), item.id);
    }
    return map;
  }, [viewerItems]);
  // The media list is settled once its query has succeeded, or once we know the
  // moment has no media at all (the query never runs). Only then is an unknown
  // `?media=` id genuinely stale rather than not-loaded-yet.
  const mediaSettled =
    (media.isSuccess ||
      (moment.isSuccess && (moment.data.media_count ?? 0) === 0)) &&
    !media.isFetching;
  const activeViewerId =
    mediaParam && viewerItems.some((item) => item.id === mediaParam)
      ? mediaParam
      : null;
  // Set when this session opened the viewer, so the close control can step back
  // over the one pushed history entry (prev/next only replace it). A deep link
  // never sets it, so closing a deep-linked viewer just drops the param.
  const viewerPushed = useRef(false);

  // Reader detail routes reuse this component when their path parameters
  // change. A history entry pushed for one Moment must never affect a
  // deep-linked viewer for the next Moment (or for the same Moment in a
  // different journal). Search-only updates deliberately keep this ref.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the route params intentionally trigger this reset without being read in its body.
  useEffect(() => {
    viewerPushed.current = false;
  }, [momentId, journalId]);

  const setMediaParam = useCallback(
    (id: string | undefined, replace: boolean) => {
      const nextSearch = { ...search, q, media: id };
      if (journalId) {
        void navigate({
          to: "/journals/$journalId/$momentId",
          params: { journalId, momentId },
          search: nextSearch,
          replace,
        });
      } else {
        void navigate({
          to: "/timeline/$momentId",
          params: { momentId },
          search: nextSearch,
          replace,
        });
      }
    },
    [navigate, search, q, journalId, momentId],
  );
  const openViewer = (id: string) => {
    viewerPushed.current = true;
    setMediaParam(id, false);
  };
  const selectViewer = (id: string) => setMediaParam(id, true);
  const closeViewer = () => {
    if (viewerPushed.current) {
      viewerPushed.current = false;
      router.history.back();
      return;
    }
    setMediaParam(undefined, true);
  };
  const openInlineImage = (src: string) => {
    const id = viewerPathToId.get(mediaPath(src));
    if (id) openViewer(id);
  };

  // A stale or deleted `?media=` id must not sit in the URL — but only strip it
  // once the media list has definitively loaded without it.
  useEffect(() => {
    if (
      shouldClearMediaParam({
        mediaParam,
        settled: mediaSettled,
        hasItem: viewerItems.some((item) => item.id === mediaParam),
      })
    ) {
      setMediaParam(undefined, true);
    }
  }, [mediaParam, mediaSettled, viewerItems, setMediaParam]);

  const goBack = () => {
    if (journalId) {
      void navigate({
        to: "/journals/$journalId",
        params: { journalId },
        search: listSearch,
      });
    } else {
      void navigate({ to: "/timeline", search: listSearch });
    }
  };
  const edit = () => {
    if (journalId) {
      void navigate({
        to: "/journals/$journalId/$momentId/edit",
        params: { journalId, momentId },
        search: { q },
      });
    } else {
      void navigate({
        to: "/timeline/$momentId/edit",
        params: { momentId },
        search: { q },
      });
    }
  };
  const remove = useMutation({
    mutationFn: async (entryId: string) => {
      await api.deleteEntry(entryId);

      queryClient.removeQueries({ queryKey: queryKeys.entry(entryId) });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.allMoments }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.allMomentCalendars,
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.allMediaLibraries,
        }),
        queryClient.invalidateQueries({ queryKey: queryKeys.journals }),
        queryClient.invalidateQueries({ queryKey: queryKeys.tags }),
        queryClient.invalidateQueries({ queryKey: queryKeys.insights }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.moment(momentId),
          refetchType: "none",
        }),
      ]);

      try {
        await queryClient.fetchQuery({
          ...momentQuery(momentId),
          retry: false,
          staleTime: 0,
        });
        return true;
      } catch {
        queryClient.removeQueries({ queryKey: queryKeys.moment(momentId) });
        return false;
      }
    },
    onSuccess: (momentSurvived) => {
      setDeleteOpen(false);
      if (!momentSurvived) goBack();
    },
  });
  const download = useMutation({
    mutationFn: async (entryId: string) => {
      const { blob, filename } = await api.downloadEntryPdf(entryId);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename ?? "entry.pdf";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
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
    onError: (_error, entryId) => {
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
            download.mutate(entryId);
          },
        },
      });
    },
  });

  if (moment.isLoading) return <ReaderSkeleton />;
  if (moment.isError || !moment.data) {
    return (
      <div className="jv-pane-status">
        <StatusView
          role="alert"
          tone="danger"
          icon={<TriangleAlert size={20} />}
          title={t`Moment not found`}
          description={t`It may have been deleted, or the link may be out of date.`}
          action={
            <>
              <Button variant="secondary" onClick={goBack}>
                <Trans>Back to timeline</Trans>
              </Button>
              <Button variant="ghost" onClick={() => moment.refetch()}>
                <Trans>Try again</Trans>
              </Button>
            </>
          }
        />
      </div>
    );
  }

  const data = moment.data;
  const entryId = data.entry?.id;
  const kind = momentKind(data);
  const title = momentTitle(data);
  const journal = journals.get(data.entry?.journal_id ?? journalId);
  const hasWriting = Boolean(data.entry);
  const content = entry.data?.content_delta ?? EMPTY_DELTA;
  const entryActions: AppMenuAction[] = entryId
    ? [
        {
          kind: "command",
          id: "download-pdf",
          label: download.isPending ? t`Downloading PDF…` : t`Download PDF`,
          icon: Download,
          disabled: download.isPending,
          onSelect: () => download.mutate(entryId),
        },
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
            setDeleteOpen(true);
          },
        },
      ]
    : [];
  // Media shown inside the prose must not be repeated in the gallery.
  const inlinePaths = hasWriting
    ? planReaderContent(content).inlinePaths
    : undefined;

  return (
    <article className="jv-reader">
      <PageBar
        leading={
          <IconButton label={t`Back`} onClick={goBack}>
            <ArrowLeft aria-hidden="true" size={19} />
          </IconButton>
        }
        title={<JournalBadge journal={journal} />}
        actions={
          <>
            <Button
              variant={hasWriting ? "secondary" : "default"}
              onClick={edit}
            >
              {hasWriting ? (
                <>
                  <Pencil aria-hidden="true" size={15} />
                  <Trans>Edit</Trans>
                </>
              ) : (
                <>
                  <NotebookPen aria-hidden="true" size={15} />
                  <Trans>Write</Trans>
                </>
              )}
            </Button>
            {entryId && (
              <AppAdaptiveMenu
                label={t`Entry actions`}
                actions={entryActions}
              />
            )}
          </>
        }
      />

      {entryId && (
        <DeleteEntryDialog
          open={deleteOpen}
          onOpenChange={setDeleteOpen}
          entryTitle={title}
          deleting={remove.isPending}
          failed={remove.isError}
          onConfirm={() => remove.mutate(entryId)}
        />
      )}

      <div className="jv-reader__scroll">
        <div className="jv-reader__column">
          <EntryHeader
            loggedAtUtc={data.logged_at_utc}
            loggedTimezone={data.logged_timezone}
            moment={data}
            journal={journal}
            kindLabel={momentKindLabel(data, kind)}
            title={
              title ? <h1 className="jv-entry-title">{title}</h1> : undefined
            }
          />

          {prompt.data && <PromptBanner text={prompt.data.text} readOnly />}

          <MomentMediaGallery
            moment={data}
            media={media}
            excludePaths={inlinePaths}
            onOpenItem={openViewer}
          />

          {hasWriting && entry.isLoading && <ReaderBodySkeleton />}
          {hasWriting && entry.isError && (
            <StatusView
              role="alert"
              tone="danger"
              icon={<TriangleAlert size={20} />}
              title={t`Entry content could not be loaded`}
              action={
                <Button variant="secondary" onClick={() => entry.refetch()}>
                  <Trans>Try again</Trans>
                </Button>
              }
            />
          )}
          {hasWriting && !entry.isLoading && !entry.isError && (
            <QuillReader
              content={content}
              entryId={data.entry?.id ?? momentId}
              plainText={entry.data?.content_plain_text}
              // Inline sources are signed URLs inside the document, so a stale
              // signature is recovered by refetching the entry.
              onMediaError={() => void entry.refetch()}
              onImageActivate={openInlineImage}
            />
          )}

          {kind === "note-only" && (
            <div className="jv-reader__note">
              <p className="jv-prose jv-prose-compact">{data.note}</p>
            </div>
          )}

          {!hasWriting && (
            <div className="jv-reader__invitation">
              <StatusView
                icon={
                  kind === "media-only" ? (
                    <Images size={20} />
                  ) : (
                    <NotebookPen size={20} />
                  )
                }
                title={
                  kind === "note-only"
                    ? t`This moment is a note`
                    : kind === "media-only"
                      ? t`This moment has photos but no writing`
                      : t`Nothing written yet`
                }
                description={t`Add an entry whenever you are ready.`}
                action={
                  <Button variant="default" onClick={edit}>
                    <Trans>Write about this moment</Trans>
                  </Button>
                }
              />
            </div>
          )}

          <MomentChips moment={data} scopeLinks />
        </div>
      </div>

      <MediaViewer
        items={viewerItems}
        activeId={activeViewerId}
        onActiveIdChange={selectViewer}
        onClose={closeViewer}
        onItemError={media.reportLoadFailure}
        brokenIds={brokenViewerIds}
        onRetry={media.retryAll}
      />
    </article>
  );
}

function ReaderSkeleton() {
  const { t } = useLingui();
  return (
    <div className="jv-reader" role="status" aria-label={t`Loading moment`}>
      <PageBar title={<Skeleton height="0.9rem" width="6rem" />} />
      <div className="jv-reader__scroll">
        <div className="jv-reader__column">
          <div className="jv-entry-header">
            <Skeleton height="0.8rem" width="14rem" />
            <Skeleton height="2.2rem" width="72%" />
            <Skeleton height="0.8rem" width="40%" />
          </div>
          <ReaderBodySkeleton />
        </div>
      </div>
    </div>
  );
}

function ReaderBodySkeleton() {
  return (
    <div className="jv-reader__body-skeleton" aria-hidden="true">
      <Skeleton height="1.05rem" width="100%" />
      <Skeleton height="1.05rem" width="97%" />
      <Skeleton height="1.05rem" width="88%" />
      <Skeleton height="1.05rem" width="45%" />
    </div>
  );
}
