import type { QuillOp } from "../../api/generated/types.gen";
import type { SharedItem } from "../../platform/nativePlugins";
import { validateLinkUrl } from "./linkPolicy";

/**
 * What the share sheet of another app handed to this one, for the next new
 * entry (docs/features/mobile-app.md). It stays with the shell until an editor
 * takes it, however long signing in or finishing another entry takes.
 */

let waiting = false;
let listener: (() => void) | null = null;

function deliver() {
  if (!waiting || !listener) return;
  waiting = false;
  listener();
}

export function offerSharedContent() {
  waiting = true;
  deliver();
}

/** For the editor of a new entry. Returns the way out. */
export function onSharedContent(add: () => void): () => void {
  listener = add;
  deliver();
  return () => {
    if (listener === add) listener = null;
  };
}

/** Longer text is not the title of the page it came with. */
const LONGEST_TITLE = 200;

/** One share as lines of an entry: a link shows the page's title. */
export function sharedOps({ text, url }: SharedItem): QuillOp[] {
  const words = text?.trim() ?? "";
  const link = url ? validateLinkUrl(url) : null;
  if (!link) return words ? [{ insert: `${words}\n` }] : [];
  const isTitle =
    words !== "" &&
    words.length <= LONGEST_TITLE &&
    !/[\n]|https?:\/\//.test(words);
  const linkOps: QuillOp[] = [
    { insert: isTitle ? words : link, attributes: { link } },
    { insert: "\n" },
  ];
  return isTitle || !words || words === link
    ? linkOps
    : [{ insert: `${words}\n` }, ...linkOps];
}

export interface SharedContent {
  ops: QuillOp[];
  files: File[];
  /** Something in it couldn't be read. */
  incomplete: boolean;
}

/** Taken from the shell by an editor that was left before it could use it. */
let returned: SharedContent | null = null;
let lastTake: Promise<unknown> = Promise.resolve();

async function readShares(): Promise<SharedContent> {
  const { Capacitor, JournivShell } = await import(
    "../../platform/nativePlugins"
  );
  const { shares } = await JournivShell.takeSharedContent();
  const content: SharedContent = {
    ops: [...(returned?.ops ?? []), ...shares.flatMap(sharedOps)],
    files: [...(returned?.files ?? [])],
    incomplete: returned?.incomplete ?? false,
  };
  returned = null;
  for (const { path, name, type } of shares.flatMap((share) => share.files)) {
    try {
      const response = await fetch(Capacitor.convertFileSrc(path));
      content.files.push(new File([await response.blob()], name, { type }));
    } catch (error) {
      console.warn("A shared file couldn't be read", error);
      content.incomplete = true;
    }
  }
  await JournivShell.clearSharedContent().catch(() => {});
  return content;
}

/** Takes everything that was shared. The shell hands it over only once. One at a
 *  time, because `clearSharedContent` deletes the files of every take. */
export function takeSharedContent(): Promise<SharedContent> {
  const take = lastTake.then(readShares);
  // Not the result: that would keep the files in memory.
  const settled = () => {};
  lastTake = take.then(settled, settled);
  return take;
}

/** For an editor that was left meanwhile: the next one gets it. */
export function returnSharedContent(content: SharedContent) {
  returned = {
    ops: [...(returned?.ops ?? []), ...content.ops],
    files: [...(returned?.files ?? []), ...content.files],
    incomplete: content.incomplete || (returned?.incomplete ?? false),
  };
  offerSharedContent();
}
