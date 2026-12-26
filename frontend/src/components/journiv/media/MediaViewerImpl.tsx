import { Trans, useLingui } from "@lingui/react/macro";
import { Download, ImageOff, Share, Share2 } from "lucide-react";
import { useEffect, useId, useMemo, useRef } from "react";
import Lightbox, {
  type Callbacks,
  IconButton,
  type Render,
  type Slide,
} from "yet-another-react-lightbox";
import Counter from "yet-another-react-lightbox/plugins/counter";
import Fullscreen from "yet-another-react-lightbox/plugins/fullscreen";
import Video from "yet-another-react-lightbox/plugins/video";
import Zoom from "yet-another-react-lightbox/plugins/zoom";
import "yet-another-react-lightbox/styles.css";
import "yet-another-react-lightbox/plugins/counter.css";
import { usePrefersReducedMotion } from "../../../features/insights/usePrefersReducedMotion";
import { mediaPath, resolveMediaUrl } from "../../../lib/mediaUrl";
import { isNativeApp, nativePlatform } from "../../../platform/env";
import { Button } from "../../ui/button";
import { resolveFailedMediaUrl } from "./mediaViewerError";
import type { MediaViewerItem } from "./mediaViewerItem";
import { useShareMedia } from "./useShareMedia";
import "./mediaViewer.css";

export type MediaViewerProps = {
  /** Ordered, ready media. Build with the `*ToViewerItems` adapters. */
  items: MediaViewerItem[];
  /** Id of the open item, or `null` when the viewer is closed. */
  activeId: string | null;
  /** The active slide changed (prev / next / swipe). */
  onActiveIdChange: (id: string) => void;
  /** The viewer was dismissed (Escape, close button, backdrop). */
  onClose: () => void;
  /**
   * An image or video inside the viewer failed to load once. The caller
   * re-signs that media and updates `items`; the viewer stays on the same
   * `activeId` (a media id, never a URL) and reloads the slide in place.
   */
  onItemError?: (id: string) => void;
  /**
   * Ids whose media has failed twice and is treated as broken. Those slides
   * keep their position and show an in-place error with a retry, rather than
   * disappearing and shifting every following slide.
   */
  brokenIds?: ReadonlySet<string>;
  /** Retry every broken slide (re-sign and reload). */
  onRetry?: () => void;
};

/** Slide object carrying Journiv state back to the render callbacks. */
type JvSlide = Slide & { jvId: string; jvBroken: boolean };

function buildSlide(item: MediaViewerItem, broken: boolean): JvSlide {
  const shared = { jvId: item.id, jvBroken: broken } as const;
  // A broken slide is always image-typed so `render.slide` (below) can draw the
  // error in place. The Video plugin's own slide renderer never delegates to
  // `render.slide` for `type: "video"`, so a broken video kept as a video slide
  // would render blank instead. `src` is unused — `render.slide` intercepts.
  if (broken) {
    return { ...shared, type: "image", src: "" } as JvSlide;
  }
  if (item.kind === "video") {
    return {
      ...shared,
      type: "video",
      poster: resolveMediaUrl(item.thumbnailSrc),
      width: item.width,
      height: item.height,
      controls: true,
      preload: "metadata",
      playsInline: true,
      // Without the type the library asks for: Chromium refuses a MOV by its
      // type, but plays it.
      sources: [{ src: resolveMediaUrl(item.src) }],
    } as unknown as JvSlide;
  }
  return {
    ...shared,
    type: "image",
    src: resolveMediaUrl(item.src),
    alt: item.alt,
    width: item.width,
    height: item.height,
  } as JvSlide;
}

function ErrorSlide({ onRetry }: { onRetry?: () => void }) {
  return (
    <div className="jv-media-viewer__error" role="status">
      <ImageOff aria-hidden="true" size={28} />
      <p className="jv-media-viewer__error-text">
        <Trans>This media couldn’t be loaded.</Trans>
      </p>
      {onRetry && (
        <Button variant="secondary" size="sm" onClick={onRetry}>
          <Trans>Try again</Trans>
        </Button>
      )}
    </div>
  );
}

/** A video that may still say where it was taken. */
function PlaceQuestion({ onAnswer }: { onAnswer: (share: boolean) => void }) {
  const title = useId();
  const text = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const before = document.activeElement;
    cancel.current?.focus();
    return () => {
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);
  return (
    <div
      className="jv-media-viewer__question dark"
      role="alertdialog"
      aria-labelledby={title}
      aria-describedby={text}
      onKeyDown={(event) => {
        // The viewer has keys of its own, to close it or show the next one.
        event.stopPropagation();
        if (event.key === "Escape") onAnswer(false);
      }}
    >
      <p id={title} className="jv-media-viewer__question-title">
        <Trans>This video may say where it was taken</Trans>
      </p>
      <p id={text}>
        <Trans>
          Journiv couldn’t remove the place from this file. Anyone you send it
          to could see it.
        </Trans>
      </p>
      <div className="jv-media-viewer__question-actions">
        <Button ref={cancel} variant="ghost" onClick={() => onAnswer(false)}>
          <Trans>Cancel</Trans>
        </Button>
        <Button variant="secondary" onClick={() => onAnswer(true)}>
          <Trans>Share anyway</Trans>
        </Button>
      </div>
    </div>
  );
}

/**
 * Full-screen media viewer, backed by `yet-another-react-lightbox` (v3.32).
 *
 * The library is used *only* as a media viewer. It renders its own portal with
 * `role="dialog"` + `aria-modal="true"` unconditionally, names it from
 * `labels.Lightbox`, marks every sibling `inert` + `aria-hidden` while open,
 * moves focus into the dialog on open (`controller.focus`, default on) and
 * restores it to the trigger on close. `controller.aria` is a deprecated
 * internal no-op in this version and is intentionally not set. Because the
 * library manages focus, scroll lock and keyboard handling itself, it is never
 * wrapped in a Journiv `Dialog`.
 *
 * Loaded lazily through `MediaViewer` so the library and its plugins stay off
 * the route's initial bundle.
 */
export function MediaViewerImpl({
  items,
  activeId,
  onActiveIdChange,
  onClose,
  onItemError,
  brokenIds,
  onRetry,
}: MediaViewerProps) {
  const { t } = useLingui();
  const reduceMotion = usePrefersReducedMotion();

  const slides = useMemo(
    () =>
      items.map((item) => buildSlide(item, Boolean(brokenIds?.has(item.id)))),
    [items, brokenIds],
  );
  const single = items.length === 1;
  const index = Math.max(
    0,
    items.findIndex((item) => item.id === activeId),
  );
  const open = activeId != null && items.some((item) => item.id === activeId);

  const active = open ? items[index] : undefined;
  const sharing = useShareMedia(active);
  const ShareIcon = !sharing.shares
    ? Download
    : nativePlatform() === "ios"
      ? Share
      : Share2;

  // The strips beside the page (the status bar in the apps) take the colour of
  // the page, which the apps read again when an attribute of <html> changes.
  useEffect(() => {
    if (!open) return;
    const page = document.documentElement;
    page.setAttribute("data-media-viewer", "");
    return () => page.removeAttribute("data-media-viewer");
  }, [open]);

  // Media load errors do not bubble, so catch them in the capture phase on the
  // document — the lightbox renders into a portal outside this subtree, and the
  // Video plugin puts no `onError` on its <video>/<source> at all. Mirrors the
  // inline-media recovery in features/editor/QuillReader.tsx.
  useEffect(() => {
    if (!open || !onItemError) return;
    const handle = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element) || !target.closest(".jv-media-viewer")) {
        return;
      }
      const url = resolveFailedMediaUrl(target);
      if (!url) return;
      const path = mediaPath(url);
      const hit = items.find(
        (item) => item.src && mediaPath(item.src) === path,
      );
      if (hit) onItemError(hit.id);
    };
    document.addEventListener("error", handle, true);
    return () => document.removeEventListener("error", handle, true);
  }, [open, items, onItemError]);

  const handleView: Callbacks["view"] = ({ index: next }) => {
    const item = items[next];
    if (item && item.id !== activeId) onActiveIdChange(item.id);
  };

  const render: Render = {
    // A healthy slide returns `undefined` so the library's own renderer (and
    // the Zoom / Video plugins) handles it. Only a slide that broke at runtime
    // gets a Journiv-drawn in-place error.
    slide: ({ slide }) =>
      (slide as JvSlide).jvBroken ? (
        <ErrorSlide onRetry={onRetry} />
      ) : undefined,
    // Inside the viewer: everything outside it, messages too, is out of reach.
    controls: () =>
      sharing.answer ? (
        <PlaceQuestion onAnswer={sharing.answer} />
      ) : (
        <p className="jv-media-viewer__note" role="status">
          {sharing.message}
        </p>
      ),
    // Nowhere to go from a single item.
    ...(single && { buttonPrev: () => null, buttonNext: () => null }),
  };

  return (
    <Lightbox
      className="jv-media-viewer"
      open={open}
      close={onClose}
      index={index}
      slides={slides}
      plugins={[
        Zoom,
        Video,
        ...(single ? [] : [Counter]),
        // The app already fills the screen.
        ...(isNativeApp() ? [] : [Fullscreen]),
      ]}
      // A moment's media is a finite set; wrapping past the last item back to
      // the first is disorienting here.
      carousel={{ finite: true }}
      controller={{
        // iOS passes on the tap beside its share sheet that closes the sheet.
        closeOnBackdropClick: !sharing.busy,
        closeOnPullDown: true,
      }}
      video={{ controls: true, preload: "metadata", playsInline: true }}
      toolbar={{
        buttons: [
          active && !brokenIds?.has(active.id) && (
            <IconButton
              key="share"
              type="button"
              // Typed as the library's own labels; any other text is kept.
              label={sharing.label as "Close"}
              icon={ShareIcon}
              aria-disabled={sharing.busy}
              onClick={() => void sharing.share()}
            />
          ),
          "close",
        ],
      }}
      labels={{ Lightbox: t`Media viewer` }}
      on={{ view: handleView }}
      render={render}
      animation={
        reduceMotion ? { fade: 0, swipe: 0, navigation: 0 } : undefined
      }
    />
  );
}
