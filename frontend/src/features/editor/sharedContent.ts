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
/** Where the shell keeps each file, until it is on the server or given up. */
const kept = new WeakMap<File, string>();
let lastTake: Promise<unknown> = Promise.resolve();
/** Goes up when what was shared until then must not reach an entry any more. */
let forgotten = 0;

async function readShares(): Promise<SharedContent> {
  const before = forgotten;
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
      const file = new File([await response.blob()], name, { type });
      kept.set(file, path);
      content.files.push(file);
    } catch (error) {
      console.warn("A shared file couldn't be read", error);
      content.incomplete = true;
      await clear(path);
    }
  }
  return before === forgotten
    ? content
    : { ops: [], files: [], incomplete: false };
}

async function clear(path: string) {
  try {
    const { JournivShell } = await import("../../platform/nativePlugins");
    await JournivShell.clearSharedContent({ paths: [path] });
  } catch (error) {
    console.warn("A shared file couldn't be deleted", error);
  }
}

/** The file is on the server, or the writer gave it up. Until then the next
 *  start offers it again. Does nothing for a file that wasn't shared. */
export function releaseSharedFile(file: File) {
  const path = kept.get(file);
  if (!path) return;
  kept.delete(file);
  void clear(path);
}

/** Takes everything that was shared. The shell hands it over only once. One at a
 *  time, so that files stay in the order they were shared. */
export function takeSharedContent(): Promise<SharedContent> {
  const take = lastTake.then(readShares);
  // Not the result: that would keep the files in memory.
  const settled = () => {};
  lastTake = take.then(settled, settled);
  return take;
}

/** Deletes what no entry has yet, also what is being read: it was shared for the
 *  account that was signed in, and the next one may be someone else's. */
export async function forgetSharedContent(): Promise<void> {
  forgotten += 1;
  waiting = false;
  returned = null;
  const discard = async () => {
    const { JournivShell } = await import("../../platform/nativePlugins");
    await JournivShell.discardSharedContent();
  };
  const discarded = discard().catch((error) =>
    console.warn("What was shared couldn't be deleted", error),
  );
  lastTake = Promise.all([lastTake, discarded]);
  await discarded;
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
