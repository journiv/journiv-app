import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { MomentResponse } from "../../api/generated/types.gen";
import { formatIsoDate } from "../../lib/datetime";
import { locationLabel } from "./MomentMeta";

/** Where and when a moment's photos are from, for people who can't see them:
 *  "Vienna, August 17, 2026". The day is the one it was where it happened. */
export function mediaOrigin(
  moment: Pick<MomentResponse, "logged_date_tz"> & {
    location_json?: MomentResponse["location_json"];
  },
): string {
  const date = formatIsoDate(moment.logged_date_tz);
  const place = locationLabel(moment);
  return place ? `${place}, ${date}` : date;
}

/**
 * What a screen reader says for a photo, video or recording: the description
 * someone gave it, else what it is and where it is from. `position` tells
 * several of one moment apart.
 */
export function describeMedia(
  media: { media_type: string; alt_text?: string | null },
  origin?: string,
  position?: { index: number; count: number },
): string {
  const alt = media.alt_text?.trim();
  if (alt) return alt;
  const kind =
    media.media_type === "image"
      ? i18n._(msg`Photo`)
      : media.media_type === "video"
        ? i18n._(msg`Video`)
        : media.media_type === "audio"
          ? i18n._(msg`Recording`)
          : i18n._(msg`Attachment`);
  const { index = 0, count = 1 } = position ?? {};
  const number = index + 1;
  const what = count > 1 ? i18n._(msg`${kind} ${number} of ${count}`) : kind;
  return origin ? i18n._(msg`${what} from ${origin}`) : what;
}
