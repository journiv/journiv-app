import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useNavigate,
  useParams,
  useRouter,
  useSearch,
} from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Download,
  Images,
  NotebookPen,
  Pencil,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { api } from "../../api/client/api";
import { isNotFound } from "../../api/client/errors";
import { entryQuery, momentQuery, promptQuery } from "../../api/query/options";
import { queryKeys } from "../../api/query/keys";
import type { MomentMediaResponse } from "../../api/generated/types.gen";
import { EntryHeader } from "../../components/journiv/EntryHeader";
import {
  AppAdaptiveMenu,
  type AppMenuAction,
} from "../../components/journiv/AppAdaptiveMenu";
import { JournalBadge } from "../../components/journiv/JournalBadge";
import { MomentChips } from "../../components/journiv/MomentChips";
import { PageBar } from "../../components/journiv/PageBar";
import { Button } from "../../components/ui/button";
import { IconButton } from "../../components/ui/icon-button";
import { Skeleton } from "../../components/ui/skeleton";
import { toast } from "../../components/ui/toast";
import {
  deleteMomentMedia,
  type MediaDeletion,
} from "../../components/journiv/deleteMomentMedia";
import { MomentMediaGallery } from "../../components/journiv/MomentMediaGallery";
import {
  MediaViewer,
  momentMediaToViewerItems,
} from "../../components/journiv/media/MediaViewer";
import { shouldClearMediaParam } from "../../components/journiv/media/mediaViewerNav";
import { formatClock } from "../../components/journiv/media/waveformPeaks";
import { StatusView } from "../../components/journiv/StatusView";
import { useMomentMedia } from "../../components/journiv/useMomentMedia";
import { useJournalLookup } from "../../lib/useJournalLookup";
import { mediaPath } from "../../lib/mediaUrl";
import { isUploadBusy } from "../../lib/uploadStatus";
import { momentKind, momentKindLabel, momentTitle } from "../../lib/moment";
import { EMPTY_DELTA } from "../editor/deltaProfile";
import { planReaderContent, QuillReader } from "../editor/QuillReader";
import { useAnchorPruning } from "../editor/useAnchorPruning";
import { PromptBanner } from "../prompts/PromptBanner";
import { scopeSearchFrom } from "../timeline/momentScope";
import { DeleteAudioDialog } from "./DeleteAudioDialog";
import { DeleteEntryDialog } from "./DeleteEntryDialog";
import "./reader.css";

// One stable id so the pending toast can be resolved (closed) on settle rather
// than lingering next to the outcome.
const PDF_TOAST_ID = "reader-entry-pdf";

/**
 * One Moment, read-only (docs/features/reader.md).
 *
 * It resolves the Moment, its Entry, its prompt attribution and its media as
 * four independent queries, so supplementary context can fail without taking
 * the Moment down with it. The media query is shared: the prose resolves its
 * inline embeds from it, and the gallery renders whatever is left over.
 *
 * The PageBar carries Edit (or Write) and one `Moment actions` menu. That menu
 * is not entry-scoped — it also deletes audio clips, so it appears on a Moment
 * with no writing at all.
 *
 * The full-screen viewer's open item lives in the URL as `?media=<id>`, so it
 * survives a reload and is linkable; this component owns the history rules
 * around it.
 */
export function ReaderPage() {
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
  const [deleteAudioOpen, setDeleteAudioOpen] = useState(false);
  // Kept after close so the dialog keeps its title while it animates out.
  const [audioToDelete, setAudioToDelete] = useState({
    id: "",
    title: "",
    token: Symbol(),
    deletion: { deleted: false } as MediaDeletion,
  });
  const currentAudioDeleteToken = useRef(audioToDelete.token);
  currentAudioDeleteToken.current = audioToDelete.token;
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
  // different journal), and an audio confirmation opened for one Moment must
  // never submit against the next. Search-only updates deliberately keep both.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the route params intentionally trigger this reset without being read in its body.
  useEffect(() => {
    viewerPushed.current = false;
    setDeleteAudioOpen(false);
    setAudioToDelete({
      id: "",
      title: "",
      token: Symbol(),
      deletion: { deleted: false },
    });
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
      if (!momentSurvived) goBack();
    },
  });
  // Deleting one attachment never prunes its Moment, so the reader stays where
  // it is and simply loses the item. Success closes only the confirmation it
  // was started from: a route change or a reopened confirmation for the same
  // item can have replaced it meanwhile, so the media id alone cannot tell.
  const removeAudio = useMutation({
    mutationFn: ({
      mediaId,
      deletion,
    }: {
      mediaId: string;
      token: symbol;
      deletion: MediaDeletion;
    }) => deleteMomentMedia(queryClient, momentId, mediaId, deletion),
    onSuccess: (_result, { token }) => {
      if (currentAudioDeleteToken.current === token) setDeleteAudioOpen(false);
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
        description: "Preparing your PDF…",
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
        description: "Couldn’t download PDF. Try again.",
        actionProps: {
          children: "Retry",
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
  // A refresh that fails keeps the Moment already in hand on screen; only a
  // Moment the server no longer knows is gone.
  if (!moment.data || isNotFound(moment.error)) {
    return (
      <div className="jv-pane-status">
        <StatusView
          role="alert"
          tone="danger"
          icon={<TriangleAlert size={20} />}
          title="Moment not found"
          description="It may have been deleted, or the link may be out of date."
          action={
            <>
              <Button variant="secondary" onClick={goBack}>
                Back to timeline
              </Button>
              <Button variant="ghost" onClick={() => moment.refetch()}>
                Try again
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
          label: download.isPending ? "Downloading PDF…" : "Download PDF",
          icon: Download,
          disabled: download.isPending,
          onSelect: () => download.mutate(entryId),
        },
        {
          kind: "command",
          id: "delete-entry",
          label: "Delete entry…",
          icon: Trash2,
          destructive: true,
          separatorBefore: true,
          onSelect: () => {
            remove.reset();
            setDeleteOpen(true);
          },
        },
      ]
    : [];
  // Media shown inside the prose must not be repeated in the gallery.
  const readerContent = hasWriting ? planReaderContent(content) : null;
  const inlinePaths = readerContent?.inlinePaths;
  // A clip the prose embeds belongs to the document, and the delete endpoint
  // does not read the Delta — deleting one from here would leave a broken
  // embed. Knowing which they are needs the entry in hand and readable: a
  // pending entry has reported nothing yet, and an unreadable one falls back
  // to plain text without saying what it embeds.
  const inlineMediaKnown =
    !hasWriting || (entry.isSuccess && readerContent?.renderable === true);
  let galleryAudio: MomentMediaResponse[] = [];
  if (inlineMediaKnown) {
    galleryAudio = (media.items ?? []).filter(
      (item) =>
        item.media_type === "audio" &&
        !inlinePaths?.has(mediaPath(item.signed_url ?? "")),
    );
  }
  // A clip is numbered by its row among the audio rows the gallery shows, so a
  // recording still processing above it counts even though it is not on offer.
  const firstReadyRow = galleryAudio.findIndex(
    (item) => !isUploadBusy(item.upload_status),
  );
  const audioActions: AppMenuAction[] = galleryAudio.flatMap((item, row) => {
    if (isUploadBusy(item.upload_status)) return [];
    let label = "Delete audio clip…";
    let dialogTitle = "Delete this audio clip?";
    if (galleryAudio.length > 1) {
      const altText = item.alt_text?.trim();
      let name = `audio clip ${row + 1}`;
      if (altText) name += ` (${altText})`;
      else if (item.duration) name += ` (${formatClock(item.duration)})`;
      label = `Delete ${name}…`;
      dialogTitle = `Delete ${name}?`;
    }
    return [
      {
        kind: "command",
        id: `delete-audio-${item.id}`,
        label,
        icon: Trash2,
        destructive: true,
        separatorBefore: row === firstReadyRow && entryActions.length > 0,
        onSelect: () => {
          removeAudio.reset();
          setAudioToDelete({
            id: item.id,
            title: dialogTitle,
            token: Symbol(),
            deletion: { deleted: false },
          });
          setDeleteAudioOpen(true);
        },
      },
    ];
  });
  const momentActions = [...entryActions, ...audioActions];

  return (
    <article className="jv-reader">
      <PageBar
        leading={
          <IconButton label="Back" onClick={goBack}>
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
                  Edit
                </>
              ) : (
                <>
                  <NotebookPen aria-hidden="true" size={15} />
                  Write
                </>
              )}
            </Button>
            {momentActions.length > 0 && (
              <AppAdaptiveMenu label="Moment actions" actions={momentActions} />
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

      <DeleteAudioDialog
        open={deleteAudioOpen}
        title={audioToDelete.title}
        onOpenChange={setDeleteAudioOpen}
        deleting={removeAudio.isPending}
        failed={removeAudio.isError}
        onConfirm={() => {
          // The entry can refetch while the dialog is open and start to embed
          // the clip, or become unreadable. A clip already deleted has left
          // the gallery, and its retry only refreshes the Moment.
          if (
            !audioToDelete.deletion.deleted &&
            !galleryAudio.some((item) => item.id === audioToDelete.id)
          ) {
            setDeleteAudioOpen(false);
            return;
          }
          removeAudio.mutate({
            mediaId: audioToDelete.id,
            token: audioToDelete.token,
            deletion: audioToDelete.deletion,
          });
        }}
      />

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
              title="Entry content could not be loaded"
              action={
                <Button variant="secondary" onClick={() => entry.refetch()}>
                  Try again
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
                    ? "This moment is a note"
                    : kind === "media-only"
                      ? "This moment has photos but no writing"
                      : "Nothing written yet"
                }
                description="Add an entry whenever you are ready."
                action={
                  <Button variant="default" onClick={edit}>
                    Write about this moment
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
  return (
    <div className="jv-reader" role="status" aria-label="Loading moment">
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
