import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import Quill from "quill";
import { canonicalMediaUrl, resolveMediaUrl } from "../../lib/mediaUrl";

/**
 * Journiv media blots.
 *
 * Quill ships a `video` format that renders an <iframe> — it is built for
 * YouTube embeds, not for self-hosted files behind signed URLs. Journiv needs a
 * real <video> element, and Quill has no audio format at all.
 *
 * These blots deliberately keep the STANDARD Delta keys (`video`, `audio`), so
 * the persisted document stays byte-compatible with flutter_quill's
 * BlockEmbed.video / BlockEmbed.audio. Nothing here changes the wire format; it
 * only changes how the DOM is produced. See docs/features/reader.md.
 *
 * Registration happens once at module load. Import this module before any Quill
 * instance is constructed.
 */

// biome-ignore lint/suspicious/noExplicitAny: Quill's blot registry is untyped.
type AnyBlot = any;

const BlockEmbed: AnyBlot = Quill.import("blots/block/embed");
const Image: AnyBlot = Quill.import("formats/image");

/** Names it for screen readers. Not `alt`, which Quill would store in the entry;
 *  the reader replaces it with where and when it is from (QuillReader). */
function describe(node: HTMLElement, label: string) {
  node.setAttribute("aria-label", label);
  return node;
}

/** Shared setup so a media element can never behave like an editable control. */
function prepare(node: HTMLElement, source: string, className: string) {
  node.setAttribute("src", resolveMediaUrl(source));
  node.setAttribute("controls", "true");
  node.setAttribute("preload", "metadata");
  node.setAttribute("contenteditable", "false");
  node.classList.add(className);
  return node;
}

/**
 * Quill's own image, except that the DOM gets an address the browser can load
 * while the document keeps the root-relative one the API sent. The video and
 * audio blots do the same.
 */
class ImageBlot extends Image {
  static create(value: unknown): HTMLElement {
    // biome-ignore lint/complexity/noThisInStatic: Quill blot pattern; see VideoBlot.
    const node = super.create(
      typeof value === "string" ? resolveMediaUrl(value) : value,
    );
    return describe(node, i18n._(msg`Photo`));
  }

  static value(node: HTMLElement): string {
    return canonicalMediaUrl(node.getAttribute("src") ?? "");
  }
}

class VideoBlot extends BlockEmbed {
  static blotName = "video";
  static tagName = "video";

  static create(value: unknown): HTMLElement {
    // No autoplay, ever: a journal must not start making noise when opened.
    // biome-ignore lint/complexity/noThisInStatic: Quill's documented blot subclassing pattern — the base class builds the element.
    const node = super.create(value);
    prepare(node, String(value ?? ""), "jv-prose__video");
    return describe(node, i18n._(msg`Video`));
  }

  static value(node: HTMLElement): string {
    return canonicalMediaUrl(node.getAttribute("src") ?? "");
  }
}

class AudioBlot extends BlockEmbed {
  static blotName = "audio";
  static tagName = "audio";

  static create(value: unknown): HTMLElement {
    // biome-ignore lint/complexity/noThisInStatic: Quill blot pattern; see above.
    const node = super.create(value);
    prepare(node, String(value ?? ""), "jv-prose__audio");
    return describe(node, i18n._(msg`Recording`));
  }

  static value(node: HTMLElement): string {
    return canonicalMediaUrl(node.getAttribute("src") ?? "");
  }
}

let registered = false;

/** Idempotent: repeated imports (and test re-imports) must not re-register. */
export function registerJournivMediaBlots() {
  if (registered) return;
  registered = true;
  // `true` suppresses Quill's overwrite warning for the built-in formats.
  Quill.register(ImageBlot, true);
  Quill.register(VideoBlot, true);
  Quill.register(AudioBlot, true);
}

registerJournivMediaBlots();
