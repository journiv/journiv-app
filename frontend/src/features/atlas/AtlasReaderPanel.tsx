import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Images,
  NotebookPen,
  SquareArrowOutUpRight,
  TriangleAlert,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { AtlasPoint } from "../../api/generated/types.gen";
import { entryQuery, momentQuery, promptQuery } from "../../api/query/options";
import { mediaOrigin } from "../../components/journiv/mediaDescription";
import { EntryHeader } from "../../components/journiv/EntryHeader";
import { JournalBadge } from "../../components/journiv/JournalBadge";
import { MomentChips } from "../../components/journiv/MomentChips";
import { MomentMediaGallery } from "../../components/journiv/MomentMediaGallery";
import {
  MediaViewer,
  momentMediaToViewerItems,
} from "../../components/journiv/media/MediaViewer";
import { StatusView } from "../../components/journiv/StatusView";
import { useMomentMedia } from "../../components/journiv/useMomentMedia";
import { Button, buttonVariants } from "../../components/ui/button";
import { IconButton } from "../../components/ui/icon-button";
import { Skeleton } from "../../components/ui/skeleton";
import { mediaPath } from "../../lib/mediaUrl";
import { momentKind, momentKindLabel, momentTitle } from "../../lib/moment";
import { useJournalLookup } from "../../lib/useJournalLookup";
import { cn } from "../../lib/utils";
import { EMPTY_DELTA } from "../editor/deltaProfile";
import { planReaderContent, QuillReader } from "../editor/QuillReader";
import { Byline } from "../sharing/Byline";
import { isSharedJournal } from "../sharing/permissions";
import {
  AuthorPhotosNotice,
  useAuthorPhotos,
} from "../sharing/useAuthorPhotos";
import { PromptBanner } from "../prompts/PromptBanner";
// The panel reuses the Reader's note / invitation / body-skeleton treatments.
import "../reader/reader.css";

/**
 * The Atlas reading panel — an entry read *without leaving the map*. On a wide
 * screen it docks beside the map (`.jv-atlas__panel`, a flex sibling that makes
 * the map narrower); at ≤860px it covers the map area with a Back control. It
 * composes the same display pieces as the timeline Reader
 * (`EntryHeader` / `QuillReader` / gallery / chips) but not its route
 * machinery: editing, deleting and URL-driven media state stay in
 * the full Reader, reached by "Open in timeline". See docs/features/atlas.md.
 */
export function AtlasReaderPanel({
  momentId,
  siblings,
  onBack,
  onSelectSibling,
}: {
  momentId: string;
  /** The moments in this spot's peek, for the ‹ › stepper. `[]` for a lone
   *  pin or a deep link (no reconstructable cluster context). */
  siblings: AtlasPoint[];
  /** Dismiss: back to the peek list when there is one, else back to the map. */
  onBack: () => void;
  onSelectSibling: (momentId: string) => void;
}) {
  const { t } = useLingui();
  const journals = useJournalLookup();
  const moment = useQuery(momentQuery(momentId));
  const entry = useQuery({
    ...entryQuery(moment.data?.entry?.id ?? ""),
    enabled: Boolean(moment.data?.entry?.id),
  });
  const prompt = useQuery({
    ...promptQuery(moment.data?.prompt_id ?? ""),
    enabled: Boolean(moment.data?.prompt_id),
  });
  const media = useMomentMedia(momentId, (moment.data?.media_count ?? 0) > 0);
  const authorPhotos = useAuthorPhotos(
    momentId,
    moment.data?.can_edit === false,
    media,
  );

  const [viewerId, setViewerId] = useState<string | null>(null);
  const origin = moment.data ? mediaOrigin(moment.data) : undefined;
  const viewerItems = useMemo(
    () => momentMediaToViewerItems(media.items, origin),
    [media.items, origin],
  );
  const brokenViewerIds = useMemo(
    () => new Set(Object.keys(media.broken)),
    [media.broken],
  );
  const activeViewerId =
    viewerId && viewerItems.some((item) => item.id === viewerId)
      ? viewerId
      : null;

  const index = siblings.findIndex((point) => point.moment_id === momentId);
  const hasSteps = siblings.length > 1 && index !== -1;
  const stepTo = (delta: number) => {
    const next = siblings[index + delta];
    if (next) onSelectSibling(next.moment_id);
  };

  const panelRef = useRef<HTMLElement>(null);
  // Move focus into the panel when it opens (it is not a modal on wide
  // screens, so nothing does this for us), and announce it to assistive tech.
  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  // Escape dismisses; arrows step through the spot's moments, unless focus is
  // on something that uses the arrow keys itself (the map, a filter, a player).
  // Capture phase: the media viewer closes on the same Escape, and this has to
  // run while it still counts as open.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Something is open above the panel: the media viewer, the navigation
      // drawer, a search. The key is for that.
      if (activeViewerId || document.querySelector('[role="dialog"]')) return;
      // Alt+Left is the browser's Back.
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === "Escape") {
        // In Safari the list is back before this event ends, and would close too.
        event.stopPropagation();
        onBack();
        return;
      }
      if (!hasSteps) return;
      const el = document.activeElement;
      const free =
        !el ||
        el === document.body ||
        (panelRef.current?.contains(el) &&
          !el.closest("audio, video, input, textarea, [role=slider]"));
      if (!free) return;
      const step =
        event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
      const next = step && siblings[index + step];
      if (next) onSelectSibling(next.moment_id);
    };
    document.addEventListener("keydown", onKey, { capture: true });
    return () =>
      document.removeEventListener("keydown", onKey, { capture: true });
  }, [activeViewerId, hasSteps, index, siblings, onBack, onSelectSibling]);

  const data = moment.data;
  const title = data ? momentTitle(data) : "";
  const journal = journals.get(data?.entry?.journal_id ?? undefined);

  let body: ReactNode;
  if (moment.isLoading) {
    body = (
      <div className="jv-atlas__panel-scroll">
        <div className="jv-atlas__panel-column" aria-hidden="true">
          <Skeleton height="0.8rem" width="12rem" />
          <Skeleton height="2rem" width="70%" />
          <Skeleton height="1rem" width="40%" />
          <Skeleton height="9rem" />
        </div>
      </div>
    );
  } else if (moment.isError || !data) {
    body = (
      <div className="jv-atlas__panel-scroll">
        <StatusView
          role="alert"
          tone="danger"
          icon={<TriangleAlert size={20} />}
          title={t`This moment could not be loaded`}
          description={t`It may have been deleted, or the link may be out of date.`}
          action={
            <Button variant="secondary" onClick={() => moment.refetch()}>
              <Trans>Try again</Trans>
            </Button>
          }
        />
      </div>
    );
  } else {
    const kind = momentKind(data);
    const hasWriting = Boolean(data.entry);
    const content = entry.data?.content_delta ?? EMPTY_DELTA;
    const inlinePaths = hasWriting
      ? planReaderContent(content).inlinePaths
      : undefined;
    body = (
      <>
        <div className="jv-atlas__panel-scroll">
          <div className="jv-atlas__panel-column">
            <EntryHeader
              loggedAtUtc={data.logged_at_utc}
              loggedTimezone={data.logged_timezone}
              moment={data}
              journal={journal}
              kindLabel={momentKindLabel(data, kind)}
              dateHeading="h2"
              title={
                title ? <h2 className="jv-entry-title">{title}</h2> : undefined
              }
              byline={
                isSharedJournal(journal) ? (
                  <Byline
                    author={entry.data?.author ?? data.author}
                    lastEditedBy={entry.data?.last_edited_by}
                  />
                ) : undefined
              }
            />

            {prompt.data && <PromptBanner text={prompt.data.text} readOnly />}

            {authorPhotos.missing && (
              <AuthorPhotosNotice author={data.author} />
            )}

            <MomentMediaGallery
              media={media}
              excludePaths={inlinePaths}
              onOpenItem={setViewerId}
              origin={origin}
            />

            {hasWriting && entry.isLoading && (
              <div className="jv-reader__body-skeleton" aria-hidden="true">
                <Skeleton height="1.05rem" width="100%" />
                <Skeleton height="1.05rem" width="96%" />
                <Skeleton height="1.05rem" width="88%" />
                <Skeleton height="1.05rem" width="44%" />
              </div>
            )}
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
                onMediaError={(src) => {
                  void entry.refetch();
                  void authorPhotos.check(src);
                }}
                mediaOrigin={origin}
                onImageActivate={(src) => {
                  const target = mediaPath(src);
                  const match = viewerItems.find(
                    (item) => mediaPath(item.src) === target,
                  );
                  if (match) setViewerId(match.id);
                }}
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
                  description={t`Open it in the timeline to add an entry.`}
                />
              </div>
            )}

            <MomentChips moment={data} scopeLinks={false} />
          </div>
        </div>

        <MediaViewer
          items={viewerItems}
          activeId={activeViewerId}
          onActiveIdChange={setViewerId}
          onClose={() => setViewerId(null)}
          onItemError={media.reportLoadFailure}
          brokenIds={brokenViewerIds}
          onRetry={media.retryAll}
        />
      </>
    );
  }

  return (
    <aside
      ref={panelRef}
      tabIndex={-1}
      className="jv-atlas__panel"
      aria-label={title ? t`Reading: ${title}` : t`Reading a moment`}
    >
      <header className="jv-atlas__panel-bar">
        <IconButton
          label={siblings.length > 1 ? t`Back to list` : t`Back to map`}
          onClick={onBack}
        >
          <ArrowLeft aria-hidden="true" size={18} />
        </IconButton>
        <JournalBadge journal={journal} />
        <div className="jv-atlas__panel-bar-end">
          {hasSteps && (
            <div className="jv-atlas__panel-steps">
              <IconButton
                label={t`Previous moment here`}
                size="sm"
                disabled={index <= 0}
                onClick={() => stepTo(-1)}
              >
                <ChevronLeft aria-hidden="true" size={16} />
              </IconButton>
              <span>
                {index + 1} / {siblings.length}
              </span>
              <IconButton
                label={t`Next moment here`}
                size="sm"
                disabled={index >= siblings.length - 1}
                onClick={() => stepTo(1)}
              >
                <ChevronRight aria-hidden="true" size={16} />
              </IconButton>
            </div>
          )}
          <Link
            to="/timeline/$momentId"
            params={{ momentId }}
            search={{ q: "" }}
            className={cn(
              buttonVariants({ variant: "ghost", size: "sm" }),
              "jv-atlas__panel-open",
            )}
          >
            <SquareArrowOutUpRight aria-hidden="true" size={15} />
            <Trans>Timeline</Trans>
          </Link>
        </div>
      </header>
      {body}
    </aside>
  );
}
