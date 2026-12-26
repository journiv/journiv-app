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
  /** Puts the file at `path` in the cache, or at the same place by `uri`. */
  write: (target: { path: string; uri: string }) => Promise<unknown>,
): Promise<void> {
  const { Directory, Filesystem, Share } = await import("./nativePlugins");
  const directory = Directory.Cache;
  // Its own folder, so two files with one name can be saved at the same time.
  const folder = `${FOLDER}/${uuid()}`;
  const path = `${folder}/${safeName(filename)}`;
  try {
    await Filesystem.mkdir({ path: folder, directory, recursive: true });
    const { uri } = await Filesystem.getUri({ path, directory });
    await write({ path, uri });
    await Share.share({ files: [uri] }).catch((error) => {
      // Closing the share sheet is a choice, not a failure.
      if (!/cancell?ed/i.test(String(error?.message))) throw error;
    });
  } catch (caught) {
    await Filesystem.rmdir({ path: folder, directory, recursive: true }).catch(
      () => {},
    );
    throw caught;
  }
  // Not removed here: on Android the other app may still be reading it.
}

/** Downloads `url` straight to a file, so its size doesn't matter. The address
 *  must carry its own permission: no headers are sent. With `change`, the file
 *  is read and changed before it is shared, so then its size does matter. */
export function saveUrlInApp(
  url: string,
  filename: string,
  change?: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>,
): Promise<void> {
  return shareFile(filename, async ({ path, uri }) => {
    const { Directory, FileTransfer, Filesystem } = await import(
      "./nativePlugins"
    );
    await FileTransfer.downloadFile({ url, path: uri });
    if (!change) return;
    const file = { path, directory: Directory.Cache };
    const { data } = await Filesystem.readFile(file);
    const before = fromBase64(String(data));
    const after = change(before);
    if (after === before) return;
    await Filesystem.writeFile({
      ...file,
      data: await toBase64(new Blob([after])),
    });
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
