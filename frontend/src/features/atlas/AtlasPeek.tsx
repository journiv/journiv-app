import { plural } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { MapPin } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { AtlasPoint } from "../../api/generated/types.gen";
import { formatNumber } from "../../app/i18n/i18n";
import { AppAdaptiveDialog } from "../../components/journiv/AppAdaptiveDialog";
import { Button } from "../../components/ui/button";
import { formatDayMedium, formatTimeOfDay } from "../../lib/datetime";
import { AtlasThumb } from "./AtlasThumb";

/** A home can hold years of moments; show them a page at a time. */
const PAGE = 50;

/**
 * The cluster peek: the located Moments at one spot, as a short list, opened
 * when a cluster cannot expand further (coincident points). Picking a row opens
 * the reading panel (`AtlasReaderPanel`) in place — the list stays the ‹ ›
 * context, so the user can read one and step to the next without leaving the
 * map. A lone pin skips this list. Presented by the adaptive-overlay primitive:
 * a bottom sheet on compact, a centred card on regular (DESIGN.md).
 */
export function AtlasPeek({
  open,
  onOpenChange,
  points,
  title,
  getThumb,
  onVisibleMedia,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  points: AtlasPoint[];
  /** Place label for the header when the whole cluster shares one. */
  title?: string;
  getThumb: (id: string | null | undefined) => string | undefined;
  /** Media ids of the rows shown, so only those get signed. */
  onVisibleMedia: (ids: Array<string | null | undefined>) => void;
  onSelect: (momentId: string) => void;
}) {
  const count = points.length;
  const [shown, setShown] = useState(PAGE);
  const rows = useMemo(() => points.slice(0, shown), [points, shown]);

  // A different spot starts from its first page; the same list keeps its place
  // when the reader closes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `points` is the trigger, not an input.
  useEffect(() => setShown(PAGE), [points]);

  useEffect(() => {
    if (open) onVisibleMedia(rows.map((row) => row.representative_media_id));
  }, [open, rows, onVisibleMedia]);

  const heading =
    title?.trim() ||
    plural(count, {
      one: "This location",
      other: `${formatNumber(count)} moments here`,
    });

  return (
    <AppAdaptiveDialog
      open={open}
      onOpenChange={onOpenChange}
      title={heading}
      description={plural(count, {
        one: `${formatNumber(count)} moment`,
        other: `${formatNumber(count)} moments`,
      })}
      size="sm"
    >
      <ul className="jv-atlas-peek__list">
        {rows.map((point) => (
          <li key={point.moment_id}>
            <button
              type="button"
              className="jv-atlas-peek__row"
              onClick={() => onSelect(point.moment_id)}
            >
              {point.media_item_count > 0 && (
                <AtlasThumb
                  url={getThumb(point.representative_media_id)}
                  label={point.label}
                  size="sm"
                  className="jv-atlas-peek__thumb"
                />
              )}
              <span className="jv-atlas-peek__body">
                <span className="jv-atlas-peek__when jv-meta">
                  {formatDayMedium(point.logged_at_utc, point.logged_timezone)}
                  {" · "}
                  {formatTimeOfDay(point.logged_at_utc, point.logged_timezone)}
                </span>
                {point.label ? (
                  <span className="jv-atlas-peek__label jv-truncate">
                    <MapPin aria-hidden="true" size={13} />
                    {point.label}
                  </span>
                ) : null}
                {point.media_item_count > 0 && (
                  <span className="jv-atlas-peek__media jv-caption">
                    {plural(point.media_item_count, {
                      one: `${formatNumber(point.media_item_count)} media item`,
                      other: `${formatNumber(point.media_item_count)} media items`,
                    })}
                  </span>
                )}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {shown < count && (
        <Button
          variant="secondary"
          className="jv-atlas-peek__more"
          onClick={() => setShown((value) => value + PAGE)}
        >
          <Trans>Show more</Trans>
        </Button>
      )}
    </AppAdaptiveDialog>
  );
}
