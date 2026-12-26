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
  CloudOff,
  Download,
  Images,
  NotebookPen,
  Pencil,
  Star,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api/client/api";
import { isNotFound, isUnreachable } from "../../api/client/errors";
import type { MomentMediaResponse } from "../../api/generated/types.gen";
import { queryKeys } from "../../api/query/keys";
import { entryQuery, momentQuery, promptQuery } from "../../api/query/options";
import { isOfflineReadingEnabled } from "../../app/offline/offlineCache";
import { useBootMode } from "../../app/offline/offlineMode";
import { goUp } from "../../app/router/tabs";
import {
  AppAdaptiveMenu,
  type AppMenuAction,
} from "../../components/journiv/AppAdaptiveMenu";
import { mediaOrigin } from "../../components/journiv/mediaDescription";
import { deleteMomentMedia } from "../../components/journiv/deleteMomentMedia";
import { EntryHeader } from "../../components/journiv/EntryHeader";
import { JournalBadge } from "../../components/journiv/JournalBadge";
import { MomentChips } from "../../components/journiv/MomentChips";
import { MomentMediaGallery } from "../../components/journiv/MomentMediaGallery";
import {
  MediaViewer,
  momentMediaToViewerItems,
} from "../../components/journiv/media/MediaViewer";
import { shouldClearMediaParam } from "../../components/journiv/media/mediaViewerNav";
import { formatClock } from "../../components/journiv/media/waveformPeaks";
import { PageBar } from "../../components/journiv/PageBar";
import { StatusView } from "../../components/journiv/StatusView";
import { useMomentMedia } from "../../components/journiv/useMomentMedia";
import { Button } from "../../components/ui/button";
import { IconButton } from "../../components/ui/icon-button";
import { Skeleton } from "../../components/ui/skeleton";
import { toast } from "../../components/ui/toast";
import { mediaPath } from "../../lib/mediaUrl";
import { momentKind, momentKindLabel, momentTitle } from "../../lib/moment";
import { isUploadBusy } from "../../lib/uploadStatus";
import { useJournalLookup } from "../../lib/useJournalLookup";
import { scrollPane } from "../../lib/usePaneScrollRestoration";
import { isNativeApp } from "../../platform/env";
import { lightTap } from "../../platform/haptics";
import { safeName, saveBlobInApp } from "../../platform/saveFile";
import { EMPTY_DELTA } from "../editor/deltaProfile";
import { planReaderContent, QuillReader } from "../editor/QuillReader";
import { useAnchorPruning } from "../editor/useAnchorPruning";
import { PromptBanner } from "../prompts/PromptBanner";
import { Byline } from "../sharing/Byline";
import { isSharedJournal, journalPermissions } from "../sharing/permissions";
import {
  AuthorPhotosNotice,
  useAuthorPhotos,
} from "../sharing/useAuthorPhotos";
import { scopeSearchFrom } from "../timeline/momentScope";
import { DeleteAudioDialog } from "./DeleteAudioDialog";
import { DeleteEntryDialog } from "./DeleteEntryDialog";
import { DeleteVideoDialog } from "./DeleteVideoDialog";
import "./reader.css";

// One stable id so the pending toast can be resolved (closed) on settle rather
// than lingering next to the outcome.
const PDF_TOAST_ID = "reader-entry-pdf";

type DeletableMediaKind = "audio" | "video";

/**
 * One Moment, read-only (docs/features/reader.md).
 *
 * It resolves the Moment, its Entry, its prompt attribution and its media as
 * four independent queries, so supplementary context can fail without taking
 * the Moment down with it. The media query is shared: the prose resolves its
 * inline embeds from it, and the gallery renders whatever is left over.
 *
 * The PageBar carries Edit (or Write) and one `Moment actions` menu. That menu
 * is not entry-scoped — it also deletes audio clips and videos, so it appears
 * on a Moment with no writing at all.
 *
 * The full-screen viewer's open item lives in the URL as `?media=<id>`, so it
 * survives a reload and is linkable; this component owns the history rules
 * around it.
 */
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
  const [deleteMediaOpen, setDeleteMediaOpen] = useState(false);
  // Kept after close so the dialog keeps its title while it animates out.
  const [mediaToDelete, setMediaToDelete] = useState<{
    id: string;
    kind: DeletableMediaKind;
    title: string;
  }>({ id: "", kind: "audio", title: "" });
  const isPdfRetryInFlight = useRef(false);
  const isFavoriteRetryInFlight = useRef(false);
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
  const authorPhotos = useAuthorPhotos(
    momentId,
    moment.data?.can_edit === false,
    media,
  );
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
  // For the descriptions of media nobody described.
  const origin = moment.data ? mediaOrigin(moment.data) : undefined;
  const viewerItems = useMemo(
    () => momentMediaToViewerItems(media.items, origin),
    [media.items, origin],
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
  // `?media=` id genuinely stale rather than not-loaded-yet. A saved copy from
  // before the photo was added says "no media" too, so its refresh has to end.
  const mediaSettled =
    (media.isSuccess ||
      (moment.isSuccess &&
        !moment.isFetching &&
        (moment.data.media_count ?? 0) === 0)) &&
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
  // different journal), and a media confirmation opened for one Moment must
  // never submit against the next. Search-only updates deliberately keep both.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the route params intentionally trigger this reset without being read in its body.
  useEffect(() => {
    viewerPushed.current = false;
    setDeleteMediaOpen(false);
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

  /** Back to where the entry was opened from, which keeps its place. */
  const goBack = () => {
    const list = journalId
      ? router.buildLocation({
          to: "/journals/$journalId",
          params: { journalId },
          search: listSearch,
        })
      : router.buildLocation({ to: "/timeline", search: listSearch });
    goUp(router.history, list.href, { skipReaders: true });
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
  // Deleting one attachment never prunes its Moment, so the reader stays where
  // it is and simply loses the item.
  const removeMedia = useMutation({
    mutationFn: (mediaId: string) =>
      deleteMomentMedia(queryClient, momentId, mediaId),
    onSuccess: () => setDeleteMediaOpen(false),
  });
  const toggleFavorite = useMutation({
    mutationFn: ({
      entryId,
      isFavorite: nextFavorite,
    }: {
      entryId: string;
      isFavorite: boolean;
    }) => api.setEntryFavorite(entryId, nextFavorite),
    onMutate: lightTap,
    onSuccess: async (updatedEntry) => {
      await queryClient.cancelQueries({
        queryKey: queryKeys.entry(updatedEntry.id),
      });
      queryClient.setQueryData(queryKeys.entry(updatedEntry.id), updatedEntry);
      queryClient.setQueryData(queryKeys.moment(momentId), (current) => {
        if (!current || typeof current !== "object" || !("entry" in current)) {
          return current;
        }
        const momentData = current as typeof moment.data;
        if (!momentData?.entry || momentData.entry.id !== updatedEntry.id) {
          return current;
        }
        return {
          ...momentData,
          entry: {
            ...momentData.entry,
            is_favorite: updatedEntry.is_favorite,
          },
        };
      });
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
    mutationFn: async (entryId: string) => {
      const { blob } = await api.downloadEntryPdf(entryId);
      // The server names it after the entry's id, which says nothing later.
      const name = [
        moment.data?.logged_date_tz,
        moment.data && momentTitle(moment.data),
      ];
      const filename = safeName(`${name.filter(Boolean).join(" ")}.pdf`);
      if (isNativeApp()) {
        await saveBlobInApp(blob, filename);
        return;
      }
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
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
  if (!moment.data) {
    // "Not found" only when the server said so. Everything else is about the
    // connection or the server, and the moment is most likely fine.
    const notFound = isNotFound(moment.error);
    const noAnswer = moment.isPaused || isUnreachable(moment.error);
    return (
      <div className="jv-pane-status">
        <StatusView
          heading
          role="alert"
          tone={noAnswer ? "neutral" : "danger"}
          icon={noAnswer ? <CloudOff size={20} /> : <TriangleAlert size={20} />}
          title={
            notFound
              ? t`Moment not found`
              : noAnswer
                ? t`This moment isn’t saved on this device`
                : t`Moment could not be loaded`
          }
          description={
            notFound
              ? t`It may have been deleted, or the link may be out of date.`
              : noAnswer
                ? isOfflineReadingEnabled()
                  ? t`Opening it needs a connection to your Journiv server. Moments you opened in the last few days can be read without one.`
                  : t`Opening it needs a connection to your Journiv server.`
                : t`Try again in a moment.`
          }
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
  const isFavorite =
    entry.data?.is_favorite ?? data.entry?.is_favorite ?? false;
  const kind = momentKind(data);
  const title = momentTitle(data);
  const journal = journals.get(data.entry?.journal_id ?? journalId);
  const hasWriting = Boolean(data.entry);
  const content = entry.data?.content_delta ?? EMPTY_DELTA;
  const entryNoAnswer = entry.isPaused || isUnreachable(entry.error);
  const staleCopy =
    (moment.isError || (entry.isError && Boolean(entry.data))) &&
    !moment.isFetching &&
    !entry.isFetching;
  // Shared journals: viewers read only; others edit and delete what the
  // server allows (sharing plan §5.11, item 5). Every flag defaults to "yes",
  // which is what a server without sharing means.
  const perms = journalPermissions(journal);
  const momentEditable = data.can_edit ?? true;
  // Until the entry has loaded: a viewer can't change even their own.
  const mayWrite = momentEditable && perms.can_create_entry;
  const canEdit = hasWriting ? (entry.data?.can_edit ?? mayWrite) : mayWrite;
  const canDeleteEntry = entry.data?.can_delete ?? mayWrite;
  const shared = isSharedJournal(journal);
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
        ...(canDeleteEntry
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
                  setDeleteOpen(true);
                },
              },
            ] satisfies AppMenuAction[])
          : []),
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
  const galleryMediaOf = (kind: DeletableMediaKind) => {
    if (!inlineMediaKnown) return [];
    return (media.items ?? []).filter(
      (item) =>
        item.media_type === kind &&
        !inlinePaths?.has(mediaPath(item.signed_url ?? "")),
    );
  };
  // An item is numbered by its row among the gallery rows of its kind, so a
  // recording still processing above it counts even though it is not on offer.
  const deleteActions = (
    kind: DeletableMediaKind,
    items: MomentMediaResponse[],
    precedingActions: number,
    wording: (
      n: number | null,
      detail: string | null,
    ) => { label: string; dialogTitle: string },
  ): AppMenuAction[] => {
    // Only the author adds or removes a moment's media.
    if (!momentEditable) return [];
    const firstReadyRow = items.findIndex(
      (item) => !isUploadBusy(item.upload_status),
    );
    return items.flatMap((item, row) => {
      if (isUploadBusy(item.upload_status)) return [];
      let n: number | null = null;
      let detail: string | null = null;
      if (items.length > 1) {
        n = row + 1;
        detail = item.alt_text?.trim() || null;
        if (!detail && item.duration) detail = formatClock(item.duration);
      }
      const { label, dialogTitle } = wording(n, detail);
      return [
        {
          kind: "command",
          id: `delete-${kind}-${item.id}`,
          label,
          icon: Trash2,
          destructive: true,
          separatorBefore: row === firstReadyRow && precedingActions > 0,
          disabled: offline,
          onSelect: () => {
            if (offline) return;
            removeMedia.reset();
            setMediaToDelete({ id: item.id, kind, title: dialogTitle });
            setDeleteMediaOpen(true);
          },
        },
      ];
    });
  };
  const audioActions = deleteActions(
    "audio",
    galleryMediaOf("audio"),
    entryActions.length,
    (n, detail) => {
      if (n === null) {
        return {
          label: t`Delete audio clip…`,
          dialogTitle: t`Delete this audio clip?`,
        };
      }
      if (detail) {
        return {
          label: t`Delete audio clip ${n} (${detail})…`,
          dialogTitle: t`Delete audio clip ${n} (${detail})?`,
        };
      }
      return {
        label: t`Delete audio clip ${n}…`,
        dialogTitle: t`Delete audio clip ${n}?`,
      };
    },
  );
  const videoActions = deleteActions(
    "video",
    galleryMediaOf("video"),
    entryActions.length + audioActions.length,
    (n, detail) => {
      if (n === null) {
        return {
          label: t`Delete video…`,
          dialogTitle: t`Delete this video?`,
        };
      }
      if (detail) {
        return {
          label: t`Delete video ${n} (${detail})…`,
          dialogTitle: t`Delete video ${n} (${detail})?`,
        };
      }
      return {
        label: t`Delete video ${n}…`,
        dialogTitle: t`Delete video ${n}?`,
      };
    },
  );
  const momentActions = [...entryActions, ...audioActions, ...videoActions];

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
            {entryId && momentEditable && (
              <IconButton
                label={
                  offline
                    ? t`Favorites need a connection`
                    : isFavorite
                      ? t`Remove from favorites`
                      : t`Add to favorites`
                }
                aria-pressed={isFavorite}
                disabled={offline || toggleFavorite.isPending}
                onClick={() => {
                  if (offline) return;
                  toggleFavorite.mutate({ entryId, isFavorite: !isFavorite });
                }}
              >
                <Star
                  aria-hidden="true"
                  size={16}
                  fill={isFavorite ? "currentColor" : "none"}
                />
              </IconButton>
            )}
            {canEdit && (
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
            )}
            {momentActions.length > 0 && (
              <AppAdaptiveMenu
                label={t`Moment actions`}
                actions={momentActions}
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

      <DeleteAudioDialog
        open={deleteMediaOpen && mediaToDelete.kind === "audio"}
        title={mediaToDelete.title}
        onOpenChange={setDeleteMediaOpen}
        deleting={removeMedia.isPending}
        failed={removeMedia.isError}
        onConfirm={() => removeMedia.mutate(mediaToDelete.id)}
      />
      <DeleteVideoDialog
        open={deleteMediaOpen && mediaToDelete.kind === "video"}
        title={mediaToDelete.title}
        onOpenChange={setDeleteMediaOpen}
        deleting={removeMedia.isPending}
        failed={removeMedia.isError}
        onConfirm={() => removeMedia.mutate(mediaToDelete.id)}
      />

      {/* The offline bar already says this for the whole app. */}
      {staleCopy && !offline && (
        <div className="jv-stale-notice" role="status">
          <span>
            <Trans>Couldn’t refresh. Showing the copy on this device.</Trans>
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              void moment.refetch();
              if (entryId) void entry.refetch();
            }}
          >
            <Trans>Try again</Trans>
          </Button>
        </div>
      )}

      <div className="jv-reader__scroll">
        <div className="jv-reader__column">
          <EntryHeader
            loggedAtUtc={data.logged_at_utc}
            loggedTimezone={data.logged_timezone}
            moment={data}
            journal={journal}
            // The bar above names the journal at every width.
            showJournal={false}
            kindLabel={momentKindLabel(data, kind)}
            title={
              title ? <h1 className="jv-entry-title">{title}</h1> : undefined
            }
            byline={
              shared ? (
                <Byline
                  author={entry.data?.author ?? data.author}
                  lastEditedBy={entry.data?.last_edited_by}
                />
              ) : undefined
            }
          />

          {prompt.data && <PromptBanner text={prompt.data.text} readOnly />}

          {authorPhotos.missing && <AuthorPhotosNotice author={data.author} />}

          <MomentMediaGallery
            media={media}
            excludePaths={inlinePaths}
            onOpenItem={openViewer}
            origin={origin}
          />

          {hasWriting && entry.isLoading && <ReaderBodySkeleton />}
          {hasWriting && !entry.data && !entry.isLoading && (
            <StatusView
              role="alert"
              tone={entryNoAnswer ? "neutral" : "danger"}
              icon={
                entryNoAnswer ? (
                  <CloudOff size={20} />
                ) : (
                  <TriangleAlert size={20} />
                )
              }
              title={
                entryNoAnswer
                  ? t`The text of this entry isn’t saved on this device`
                  : t`Entry content could not be loaded`
              }
              description={
                entryNoAnswer
                  ? t`Opening it needs a connection to your Journiv server.`
                  : undefined
              }
              action={
                <Button variant="secondary" onClick={() => entry.refetch()}>
                  <Trans>Try again</Trans>
                </Button>
              }
            />
          )}
          {hasWriting && entry.data && (
            <QuillReader
              content={content}
              entryId={data.entry?.id ?? momentId}
              plainText={entry.data?.content_plain_text}
              // Inline sources are signed URLs inside the document, so a stale
              // signature is recovered by refetching the entry.
              onMediaError={(src) => {
                void entry.refetch();
                void authorPhotos.check(src);
              }}
              onImageActivate={openInlineImage}
              mediaOrigin={origin}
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
                description={
                  canEdit ? t`Add an entry whenever you are ready.` : undefined
                }
                action={
                  canEdit ? (
                    <Button variant="default" onClick={edit}>
                      <Trans>Write about this moment</Trans>
                    </Button>
                  ) : undefined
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
      <div className="jv-reader__scroll" {...scrollPane}>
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
