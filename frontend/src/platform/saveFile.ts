import type { Change } from "../lib/placeInVideo";
import { uuid } from "../lib/uuid";

/**
 * Saving a file from the mobile app. A WebView has no downloads, so the shell
 * puts the file in the app's cache and opens the phone's share sheet, where
 * people save it or send it on.
 */

const FOLDER = "downloads";

/** Safe as a file name on both platforms, keeping the extension. */
export function safeName(filename: string): string {
  const name = filename
    // biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point.
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*#%]+/g, "-")
    .replace(/^[\s.]+/, "")
    .trimEnd();
  const extension = name.match(/\.[a-z0-9]{1,8}$/i)?.[0] ?? "";
  const stem = extension ? name.slice(0, -extension.length) : name;
  // File systems count bytes, and most characters outside Latin take three.
  return `${[...stem].slice(0, 60).join("") || "journiv"}${extension}`;
}

async function shareFile(
  filename: string,
  /** Puts the file at `path` in the cache, or at the same place by `uri`.
   *  False if it isn't to be shared after all. */
  write: (target: { path: string; uri: string }) => Promise<boolean>,
): Promise<void> {
  const { Directory, Filesystem, Share } = await import("./nativePlugins");
  const directory = Directory.Cache;
  // Its own folder, so two files with one name can be saved at the same time.
  const folder = `${FOLDER}/${uuid()}`;
  const path = `${folder}/${safeName(filename)}`;
  const remove = () =>
    Filesystem.rmdir({ path: folder, directory, recursive: true }).catch(
      () => {},
    );
  try {
    await Filesystem.mkdir({ path: folder, directory, recursive: true });
    const { uri } = await Filesystem.getUri({ path, directory });
    if (!(await write({ path, uri }))) return await remove();
    await Share.share({ files: [uri] }).catch((error) => {
      // Closing the share sheet is a choice, not a failure.
      if (!/cancell?ed/i.test(String(error?.message))) throw error;
    });
  } catch (caught) {
    await remove();
    throw caught;
  }
  // Not removed here: on Android the other app may still be reading it.
}

/** The downloaded copy, before it is shared. Only what is read is in memory. */
export type SavedCopy = {
  size(): Promise<number>;
  /** All of it, or a part. */
  read(at?: number, length?: number): Promise<Uint8Array<ArrayBuffer>>;
  write(bytes: Uint8Array<ArrayBuffer>): Promise<void>;
  /** Its size stays the same. */
  overwrite(changes: Change[]): Promise<void>;
};

async function savedCopy(path: string): Promise<SavedCopy> {
  const { Directory, Filesystem, JournivShell } = await import(
    "./nativePlugins"
  );
  const file = { path, directory: Directory.Cache };
  return {
    size: async () => (await Filesystem.stat(file)).size,
    read: async (offset, length) => {
      const { data } = await Filesystem.readFile({ ...file, offset, length });
      return fromBase64(String(data));
    },
    write: async (bytes) => {
      const data = await toBase64(new Blob([bytes]));
      await Filesystem.writeFile({ ...file, data });
    },
    overwrite: async (changes) =>
      JournivShell.overwriteSavedFile({
        path,
        changes: await Promise.all(
          changes.map(async (change) =>
            "data" in change
              ? { at: change.at, data: await toBase64(new Blob([change.data])) }
              : change,
          ),
        ),
      }),
  };
}

/** Downloads `url` straight to a file, so its size doesn't matter. The address
 *  must carry its own permission: no headers are sent. `prepare` can change the
 *  copy first; if it answers false, the copy is deleted and not shared. */
export function saveUrlInApp(
  url: string,
  filename: string,
  prepare?: (copy: SavedCopy) => Promise<boolean>,
): Promise<void> {
  return shareFile(filename, async ({ path, uri }) => {
    const { FileTransfer } = await import("./nativePlugins");
    await FileTransfer.downloadFile({ url, path: uri });
    return !prepare || prepare(await savedCopy(path));
  });
}

function fromBase64(data: string): Uint8Array<ArrayBuffer> {
  const text = atob(data);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

export function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** For a file already in memory. It crosses to the shell as text, so use
 *  `saveUrlInApp` for anything that can be large. */
export function saveBlobInApp(blob: Blob, filename: string): Promise<void> {
  return shareFile(filename, async ({ path }) => {
    const { Directory, Filesystem } = await import("./nativePlugins");
    const data = await toBase64(blob);
    await Filesystem.writeFile({ path, directory: Directory.Cache, data });
    return true;
  });
}

/** Removes what earlier saves left in the cache: they hold journal content. */
export async function clearSavedFiles(): Promise<void> {
  const { Directory, Filesystem } = await import("./nativePlugins");
  await Filesystem.rmdir({
    path: FOLDER,
    directory: Directory.Cache,
    recursive: true,
  }).catch(() => {}); // Nothing was saved.
}
