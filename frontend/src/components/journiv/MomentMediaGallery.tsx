import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  Check,
  Expand,
  ImageOff,
  Loader2,
  Paperclip,
  Play,
  TriangleAlert,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import type { MomentMediaResponse } from "../../api/generated/types.gen";
import { cx } from "../../lib/cx";
import { mediaPath, resolveMediaUrl } from "../../lib/mediaUrl";
import { isUploadBusy } from "../../lib/uploadStatus";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { describeMedia } from "./mediaDescription";
import { WaveformPlayer } from "./media/WaveformPlayer";
import "./momentMedia.css";
import type { MomentMediaState } from "./useMomentMedia";

/**
 * A Moment's media gallery.
 *
 * Two treatments, one data source:
 *
 * - `variant="content"` (default, the Reader): full-bleed, uncropped, one
 *   column — this media *is* the entry's content. Many photos become a grid of
 *   squares instead, each opening the whole photo. `alt_text` is alt text, never
 *   a caption. Media referenced inline by the prose is excluded so it does not
 *   appear twice.
 * - `variant="tray"` (the Editor): a labelled panel of small cropped
 *   thumbnails — media *attached to the Moment* that is not in the entry yet.
 *   `excludePaths` marks an item as already added rather than hiding it, so
 *   "Add to entry" has a visible before/after. See docs/features/editor.md.
 *
 * The component stays presentational and Quill-free; the Editor passes
 * `renderItemAction` for the per-item "Add to entry" control.
 */
type MomentMediaGalleryProps = {
  media: MomentMediaState;
  /**
   * Paths of media already rendered inline in the prose. Matched on path
   * because the signature query string differs between the copy hydrated into
   * the document and the copy returned by the media endpoint. In `content`
   * mode these items are hidden; in `tray` mode they are shown as "Added".
   */
  excludePaths?: ReadonlySet<string>;
  /** `"content"` (default) or `"tray"`. */
  variant?: "content" | "tray";
  /**
   * Optional per-item control. The Editor uses it for "Add to entry"; the
   * Reader passes nothing. Return a falsy value for an item the action does not
   * apply to (e.g. a `media_type` the editor cannot place inline) — that item
   * still renders as a plain attachment. Not called for items already added.
   */
  renderItemAction?: (item: MomentMediaResponse) => ReactNode;
  /**
   * Open a ready image or video full screen. `content` variant only. The image
   * becomes the button; a video keeps its native controls and gets a small
   * corner "expand" control instead, so play/seek/volume are untouched.
   */
  onOpenItem?: (id: string) => void;
  /** Where and when the moment was (`mediaOrigin`), for the descriptions of
   *  photos, videos and recordings that nobody described. */
  origin?: string;
};

/** What assistive tech calls each item, among the others of its kind. */
function descriptions(items: MomentMediaResponse[], origin?: string) {
  return new Map(
    items.map((item) => {
      const alike = items.filter(
        (other) => other.media_type === item.media_type,
      );
      const position = { index: alike.indexOf(item), count: alike.length };
      return [item.id, describeMedia(item, origin, position)];
    }),
  );
}

export function MomentMediaGallery(props: MomentMediaGalleryProps) {
  return props.variant === "tray" ? (
    <MediaTray {...props} />
  ) : (
    <ContentGallery {...props} />
  );
}

/** From this many photos and videos on, the Reader shows a grid: one column of
 *  whole photos would put several screens between the title and the text. */
const GRID_FROM = 4;

const isVisual = (item: MomentMediaResponse) =>
  item.media_type === "image" || item.media_type === "video";

/* -------------------------------------------------------------------------
 * Reader: media as entry content.
 * ---------------------------------------------------------------------- */

function ContentGallery({
  media,
  excludePaths,
  renderItemAction,
  onOpenItem,
  origin,
}: MomentMediaGalleryProps) {
  const { t } = useLingui();
  if (media.isLoading) {
    return (
      <div className="jv-media" role="status" aria-label={t`Loading media`}>
        <Skeleton className="jv-media__placeholder" />
      </div>
    );
  }

  // Known user content must not disappear without a word — but it must also not
  // block the writing, so this stays a quiet inline notice rather than a
  // pane-filling error.
  if (media.isError) {
    return (
      <div className="jv-media">
        <MediaError media={media} />
      </div>
    );
  }

  // An authoritative empty list beats a denormalised `media_count`: the count
  // lives on the Moment row and can drift. Nothing to retry, so stay silent.
  const items = (media.items ?? []).filter(
    (item) => !excludePaths?.has(mediaPath(item.signed_url ?? "")),
  );
  if (!items.length) return null;

  const labels = descriptions(items, origin);
  const visual = items.filter(isVisual);
  const asGrid = Boolean(onOpenItem) && visual.length >= GRID_FROM;

  return (
    <div className="jv-media">
      {asGrid && (
        <ul className="jv-media__grid">
          {visual.map((item) => (
            <GridTile
              key={item.id}
              item={item}
              label={labels.get(item.id) ?? ""}
              broken={Boolean(media.broken[item.id])}
              onLoadError={media.reportLoadFailure}
              onOpen={() => onOpenItem?.(item.id)}
            />
          ))}
        </ul>
      )}
      {(asGrid ? items.filter((item) => !isVisual(item)) : items).map(
        (item) => (
          <MediaItem
            key={item.id}
            item={item}
            label={labels.get(item.id) ?? ""}
            broken={Boolean(media.broken[item.id])}
            onLoadError={media.reportLoadFailure}
            action={renderItemAction?.(item)}
            onOpen={onOpenItem ? () => onOpenItem(item.id) : undefined}
          />
        ),
      )}
    </div>
  );
}

/** One of many: a square that opens the whole photo or video. */
function GridTile({
  item,
  label: description,
  broken,
  onLoadError,
  onOpen,
}: {
  item: MomentMediaResponse;
  label: string;
  broken: boolean;
  onLoadError: (id: string) => void;
  onOpen: () => void;
}) {
  const { t } = useLingui();
  const video = item.media_type === "video";

  if (isUploadBusy(item.upload_status)) {
    return (
      <li className="jv-media__tile" title={t`Processing`}>
        <Loader2 className="jv-spin" aria-label={t`Processing`} size={18} />
      </li>
    );
  }
  if (item.upload_status === "failed" || broken || !item.signed_url) {
    const label = video ? t`Media unavailable` : t`Photo unavailable`;
    return (
      <li className="jv-media__tile" title={label}>
        <ImageOff aria-label={label} size={18} />
      </li>
    );
  }

  const still = item.signed_thumbnail_url ?? (video ? null : item.signed_url);
  return (
    <li className="jv-media__tile">
      <button
        type="button"
        className="jv-media__open"
        onClick={onOpen}
        aria-label={description}
      >
        {still ? (
          <img
            src={resolveMediaUrl(still)}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => onLoadError(item.id)}
          />
        ) : (
          <video
            src={resolveMediaUrl(item.signed_url)}
            muted
            preload="metadata"
            onError={() => onLoadError(item.id)}
          />
        )}
        {video && (
          <span className="jv-media__tile-badge">
            <Play aria-hidden="true" size={12} />
          </span>
        )}
      </button>
    </li>
  );
}

function MediaItem({
  item,
  label,
  broken,
  onLoadError,
  action,
  onOpen,
}: {
  item: MomentMediaResponse;
  label: string;
  broken: boolean;
  onLoadError: (id: string) => void;
  action?: ReactNode;
  onOpen?: () => void;
}) {
  const { t } = useLingui();
  const status = item.upload_status ?? "completed";
  // The frame always reserves space. When the API reported dimensions it uses
  // the item's own ratio, so nothing is cropped and nothing shifts.
  const ratio =
    item.width && item.height ? `${item.width} / ${item.height}` : undefined;
  const frame = {
    className: "jv-media__frame",
    style: ratio ? { aspectRatio: ratio } : undefined,
  };
  const isPhoto = item.media_type === "image";

  // The action attaches to a ready item only — there is nothing to add to the
  // prose while an item is still processing or is unavailable.
  const withAction = (body: ReactNode) =>
    action ? (
      <div className="jv-media__item">
        {body}
        <div className="jv-media__item-action">{action}</div>
      </div>
    ) : (
      body
    );

  if (isUploadBusy(item.upload_status)) {
    return (
      <div {...frame} role="status">
        <span className="jv-media__note">
          <Loader2 className="jv-spin" aria-hidden="true" size={16} />
          <Trans>Processing</Trans>
        </span>
      </div>
    );
  }

  if (status === "failed" || broken || !item.signed_url) {
    return (
      <div {...frame}>
        <span className="jv-media__note">
          <ImageOff aria-hidden="true" size={16} />
          {isPhoto ? (
            <Trans>Photo unavailable</Trans>
          ) : (
            <Trans>Media unavailable</Trans>
          )}
        </span>
      </div>
    );
  }

  if (item.media_type === "video") {
    return withAction(
      <div {...frame}>
        {/* PROVISIONAL: verified against images only. See docs/known-gaps.md. */}
        {/* biome-ignore lint/a11y/useMediaCaption: Journiv has no caption or
            subtitle field on media, so there is nothing to attach a <track> to. */}
        <video
          className={cx("jv-media__element", "jv-media__element--contain")}
          src={resolveMediaUrl(item.signed_url)}
          poster={resolveMediaUrl(item.signed_thumbnail_url)}
          aria-label={label}
          controls
          preload="metadata"
          onError={() => onLoadError(item.id)}
        />
        {onOpen && (
          <button
            type="button"
            className="jv-media__expand"
            onClick={onOpen}
            aria-label={t`Open video full screen`}
          >
            <Expand aria-hidden="true" size={16} />
          </button>
        )}
      </div>,
    );
  }

  if (item.media_type === "audio") {
    return withAction(
      <div className="jv-media__audio">
        <WaveformPlayer
          src={item.signed_url}
          peaks={item.waveform_peaks}
          durationHint={item.duration}
          label={label}
          onLoadError={() => onLoadError(item.id)}
        />
      </div>,
    );
  }

  // A kind this build cannot preview (`media_type: "unknown"`). It stays a
  // visible Moment attachment — never dropped, never inserted — and the
  // consumer's action, if any, is expected to withhold itself for it.
  if (item.media_type !== "image") {
    return withAction(
      <div {...frame}>
        <span className="jv-media__note">
          <Paperclip aria-hidden="true" size={16} />
          <Trans>Attachment</Trans>
        </span>
      </div>,
    );
  }

  const picture = (
    <img
      className={cx("jv-media__element", "jv-media__element--contain")}
      src={resolveMediaUrl(item.signed_url)}
      alt={label}
      width={item.width ?? undefined}
      height={item.height ?? undefined}
      loading="lazy"
      decoding="async"
      onError={() => onLoadError(item.id)}
    />
  );

  return withAction(
    <div {...frame}>
      {onOpen ? (
        <button
          type="button"
          className="jv-media__open"
          onClick={onOpen}
          aria-label={label}
        >
          {picture}
        </button>
      ) : (
        picture
      )}
    </div>,
  );
}

/* -------------------------------------------------------------------------
 * Editor: media as an attachment tray, distinct from the writing.
 * ---------------------------------------------------------------------- */

function MediaTray({
  media,
  excludePaths,
  renderItemAction,
  origin,
}: MomentMediaGalleryProps) {
  const { t } = useLingui();
  const [expanded, setExpanded] = useState(false);

  const shell = (body: ReactNode, extraHint?: ReactNode) => (
    <section
      className="jv-media jv-media--tray"
      aria-label={t`Attached to this moment`}
    >
      <div className="jv-media__tray-head">
        <span className="jv-media__tray-label">
          <Trans>On this moment</Trans>
        </span>
        {extraHint ?? (
          <p className="jv-media__tray-hint">
            <Trans>
              These attachments appear with this moment. Add any you also want
              in the entry.
            </Trans>
          </p>
        )}
      </div>
      {body}
    </section>
  );

  if (media.isLoading) {
    return shell(
      <div
        className="jv-media__tray-grid"
        role="status"
        aria-label={t`Loading media`}
      >
        <Skeleton className="jv-media__tile" />
        <Skeleton className="jv-media__tile" />
        <Skeleton className="jv-media__tile" />
      </div>,
    );
  }
  if (media.isError) {
    return shell(<MediaError media={media} />);
  }

  const items = media.items ?? [];
  if (!items.length) return null;
  const labels = descriptions(items, origin);

  const isAdded = (item: MomentMediaResponse) =>
    Boolean(excludePaths?.has(mediaPath(item.signed_url ?? "")));
  const addable = items.filter(
    (item) => (item.upload_status ?? "completed") !== "failed",
  );
  const addedCount = addable.filter(isAdded).length;
  const allAdded = addable.length > 0 && addedCount === addable.length;
  const collapsed = allAdded && !expanded;

  const toggle = allAdded ? (
    <Button
      variant="ghost"
      size="sm"
      className="jv-media__tray-toggle"
      onClick={() => setExpanded((value) => !value)}
    >
      {collapsed ? t`Show` : t`Hide`}
    </Button>
  ) : null;

  if (collapsed) {
    return shell(
      null,
      <div className="jv-media__tray-summary">
        <p className="jv-media__tray-hint">
          <Check aria-hidden="true" size={14} />
          {plural(addedCount, {
            one: "# attachment added to your entry",
            other: "# attachments added to your entry",
          })}
        </p>
        {toggle}
      </div>,
    );
  }

  return shell(
    <>
      {toggle && <div className="jv-media__tray-summary">{toggle}</div>}
      <ul className="jv-media__tray-grid">
        {items.map((item) => {
          const added = isAdded(item);
          return (
            <TrayTile
              key={item.id}
              item={item}
              description={labels.get(item.id) ?? ""}
              added={added}
              broken={Boolean(media.broken[item.id])}
              onLoadError={media.reportLoadFailure}
              action={added ? null : renderItemAction?.(item)}
            />
          );
        })}
      </ul>
    </>,
  );
}

function TrayTile({
  item,
  description,
  added,
  broken,
  onLoadError,
  action,
}: {
  item: MomentMediaResponse;
  description: string;
  added: boolean;
  broken: boolean;
  onLoadError: (id: string) => void;
  action?: ReactNode;
}) {
  const { t } = useLingui();
  const status = item.upload_status ?? "completed";
  const unavailable = status === "failed" || broken || !item.signed_url;
  const busy = isUploadBusy(item.upload_status);
  const label = item.alt_text?.trim() || undefined;

  // A recording is playable, not a thumbnail: it takes a full-width row so its
  // waveform has room, in every state, so a recording that finishes processing
  // does not jump from a square tile into a row.
  if (item.media_type === "audio") {
    return (
      <li
        className={cx(
          "jv-media__tile",
          "jv-media__tile--audio",
          added && "jv-media__tile--added",
        )}
        title={label}
      >
        {busy ? (
          <span className="jv-media__tile-note" role="status">
            <Loader2 className="jv-spin" aria-hidden="true" size={16} />
            <Trans>Processing recording</Trans>
          </span>
        ) : unavailable ? (
          <span className="jv-media__tile-note">
            <ImageOff aria-hidden="true" size={16} />
            <Trans>Recording unavailable</Trans>
          </span>
        ) : (
          <WaveformPlayer
            src={item.signed_url ?? ""}
            peaks={item.waveform_peaks}
            durationHint={item.duration}
            label={description}
            onLoadError={() => onLoadError(item.id)}
          />
        )}
        {added ? (
          <span className="jv-media__tile-badge" title={t`Added to entry`}>
            <Check aria-hidden="true" size={14} />
          </span>
        ) : (
          action && <div className="jv-media__tile-action">{action}</div>
        )}
      </li>
    );
  }

  let body: ReactNode;
  if (busy) {
    body = (
      <span className="jv-media__tile-glyph" title={t`Processing`}>
        <Loader2 className="jv-spin" aria-hidden="true" size={18} />
      </span>
    );
  } else if (unavailable) {
    body = (
      <span className="jv-media__tile-glyph" title={t`Unavailable`}>
        <ImageOff aria-hidden="true" size={18} />
      </span>
    );
  } else if (item.media_type === "image") {
    body = (
      <img
        src={resolveMediaUrl(item.signed_url ?? "")}
        alt={description}
        loading="lazy"
        decoding="async"
        onError={() => onLoadError(item.id)}
      />
    );
  } else if (item.media_type === "video") {
    body = (
      <video
        src={resolveMediaUrl(item.signed_url ?? "")}
        poster={resolveMediaUrl(item.signed_thumbnail_url)}
        aria-label={description}
        muted
        preload="metadata"
        onError={() => onLoadError(item.id)}
      />
    );
  } else {
    body = (
      <span className="jv-media__tile-glyph" title={label ?? t`Attachment`}>
        <Paperclip aria-hidden="true" size={18} />
      </span>
    );
  }

  return (
    <li
      className={cx("jv-media__tile", added && "jv-media__tile--added")}
      title={label}
    >
      {body}
      {added ? (
        <span className="jv-media__tile-badge" title={t`Added to entry`}>
          <Check aria-hidden="true" size={14} />
        </span>
      ) : (
        action && <div className="jv-media__tile-action">{action}</div>
      )}
    </li>
  );
}

function MediaError({ media }: { media: MomentMediaState }) {
  const { t } = useLingui();
  return (
    <p className="jv-media__failure" role="status">
      <TriangleAlert aria-hidden="true" size={15} />
      <span>
        <Trans>Media couldn’t be loaded</Trans>
      </span>
      <Button
        variant="ghost"
        size="sm"
        onClick={media.retryAll}
        disabled={media.isFetching}
      >
        {media.isFetching ? t`Retrying…` : t`Retry`}
      </Button>
    </p>
  );
}
