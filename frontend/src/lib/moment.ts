import { i18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import type { MomentResponse } from "../api/generated/types.gen";

/**
 * A Moment is a container. An Entry is optional, and so is everything else.
 * Journiv must never fabricate a title for a Moment that does not have one:
 * see DESIGN.md "Moment rendering semantics".
 */
export type MomentKind =
  | "titled-entry"
  | "untitled-entry"
  | "note-only"
  | "media-only"
  | "marker-only";

export function momentKind(moment: MomentResponse): MomentKind {
  if (moment.entry) {
    return moment.entry.title?.trim() ? "titled-entry" : "untitled-entry";
  }
  if (moment.note?.trim()) return "note-only";
  if ((moment.media_count ?? 0) > 0) return "media-only";
  return "marker-only";
}

/**
 * The Moment's own title, or null. Callers must handle null by falling back to
 * the date as the heading — never by inventing placeholder text.
 */
export function momentTitle(moment: MomentResponse): string | null {
  return moment.entry?.title?.trim() || null;
}

/**
 * The text a list row should show as its body. For a titled entry this is a
 * supporting excerpt; for the other kinds it is the Moment's actual content and
 * is therefore the row's primary content.
 */
export function momentLeadText(moment: MomentResponse): string | null {
  const kind = momentKind(moment);
  if (kind === "note-only") return moment.note?.trim() || null;
  return moment.entry?.content_plain_text?.trim() || null;
}

/**
 * Counts are type-aware: not every attachment is a photo. When the Moment
 * carries more than one kind — or when the thumbnail list is unavailable so the
 * kinds are unknown — fall back to the neutral "item" wording rather than
 * guessing.
 */
export function mediaCountLabel(moment: MomentResponse): string | null {
  const count = moment.media_count ?? 0;
  if (count === 0) return null;
  const kinds = new Set((moment.media ?? []).map((item) => item.media_type));
  const only = kinds.size === 1 ? [...kinds][0] : null;
  // Whole messages per kind, so each language picks its own plural forms.
  switch (only) {
    case "image":
      return plural(count, { one: "# photo", other: "# photos" });
    case "video":
      return plural(count, { one: "# video", other: "# videos" });
    case "audio":
      return plural(count, { one: "# audio clip", other: "# audio clips" });
    default:
      return plural(count, { one: "# item", other: "# items" });
  }
}

export type MomentLeadMedia =
  | {
      kind: "image";
      src: string;
      /** The picture's own type, for the placeholder if `src` fails to load. */
      media: "image" | "video" | "audio" | "unknown";
      hasAudio: boolean;
    }
  | { kind: "placeholder"; media: "audio" | "video" | "image" | "unknown" };

/**
 * The tile a list row shows for a Moment's attachments. A picture wins because
 * it says the most. When no attachment has a thumbnail — audio never does, and a
 * video or photo may not have one yet or at all — the row still gets a
 * placeholder tile, so an attachment is never invisible: audio if any is
 * attached, otherwise the newest attachment's own type. `hasAudio` lets a
 * picture tile still say that a voice note or clip is attached too. The list's
 * `media` is newest first.
 */
export function momentLeadMedia(
  moment: MomentResponse,
): MomentLeadMedia | null {
  const items = moment.media ?? [];
  const hasAudio = items.some((item) => item.media_type === "audio");
  const picture = items.find((item) => item.signed_thumbnail_url);
  if (picture?.signed_thumbnail_url) {
    return {
      kind: "image",
      src: picture.signed_thumbnail_url,
      media: picture.media_type,
      hasAudio,
    };
  }
  if (hasAudio) return { kind: "placeholder", media: "audio" };
  const newest = items[0];
  if (!newest) return null;
  return { kind: "placeholder", media: newest.media_type };
}

/** Short human label for Moments that are not a written entry. */
export function momentKindLabel(
  moment: MomentResponse,
  kind = momentKind(moment),
): string | null {
  if (kind === "note-only") return i18n._(msg`Note`);
  if (kind === "media-only") return mediaCountLabel(moment);
  if (kind === "marker-only") return i18n._(msg`No writing yet`);
  return null;
}

export function truncate(value: string, max = 220) {
  if (max <= 0) return "";
  const text = value.trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}
