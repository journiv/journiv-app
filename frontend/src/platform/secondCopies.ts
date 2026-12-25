import { STORAGE_TIMEOUT_MS, withTimeout } from "../lib/withTimeout";
import { isNativeApp } from "./env";
import { toBase64 } from "./saveFile";

/**
 * A folder for second copies of unsent writing, outside the web view's storage.
 * iOS may clear that storage when the phone is almost full; this folder it
 * neither clears nor backs up (docs/features/mobile-app.md). Mobile app only.
 */
export function secondCopies(folder: string) {
  const inStepKey = `journiv.${folder}-copies.v1`;
  let queue: Promise<unknown> = Promise.resolve();
  let broughtBack: Promise<void> = Promise.resolve();

  async function shell() {
    const { Directory, Encoding, Filesystem } = await import("./nativePlugins");
    const directory = Directory.LibraryNoCloud;
    return {
      Filesystem,
      utf8: Encoding.UTF8,
      directory,
      at: (name: string) => ({ path: `${folder}/${name}`, directory }),
    };
  }

  return {
    /** One job at a time, so a slow write can't bring back what was deleted. */
    enqueue<T>(job: () => Promise<T>): Promise<T> {
      const result = queue.then(job);
      queue = result.catch(() => {});
      return result;
    },

    async list(): Promise<{ name: string; size: number }[]> {
      const { Filesystem, directory } = await shell();
      const path = folder;
      // Rejects when the folder is there already.
      const folderReady = Filesystem.mkdir({
        path,
        directory,
        recursive: true,
      });
      await withTimeout(folderReady, STORAGE_TIMEOUT_MS).catch(() => {});
      const listing = Filesystem.readdir({ path, directory });
      return (await withTimeout(listing, STORAGE_TIMEOUT_MS)).files;
    },

    /** Run once, when the app starts. `bringBack` fills the database from the
     *  copies; `putInStep` then makes the copies match it. */
    restore(
      bringBack: () => Promise<void>,
      putInStep: () => Promise<void>,
    ): Promise<void> {
      // At once, not when the job starts: someone may ask before that.
      let finished = () => {};
      broughtBack = new Promise((resolve) => {
        finished = resolve;
      });
      return this.enqueue(async () => {
        await bringBack().finally(finished);
        await putInStep();
      });
    },

    /** Resolves once the database holds everything a restore can bring back, so
     *  what is read or deleted next is really there or really gone. Without a
     *  limit of its own: `list` and `readBytes`, which could hang, have one. */
    restored: (): Promise<void> => broughtBack,

    /** Resolves once everything asked for so far, such as a restore, is done. */
    async settled(): Promise<void> {
      if (isNativeApp()) await queue;
    },

    /** Undefined when the app was closed while writing the file. Decoded here
     *  because the shell refuses text that was cut off inside a character. */
    async readJson(name: string): Promise<unknown> {
      const text = new TextDecoder().decode(await this.readBytes(name));
      try {
        return JSON.parse(text);
      } catch {
        return undefined;
      }
    },

    async writeText(name: string, data: string): Promise<void> {
      const { Filesystem, at, utf8 } = await shell();
      await Filesystem.writeFile({
        ...at(name),
        data,
        encoding: utf8,
        recursive: true,
      });
    },

    async readBytes(name: string): Promise<ArrayBuffer> {
      const { Filesystem, at } = await shell();
      const reading = Filesystem.readFile(at(name));
      const { data } = await withTimeout(reading, STORAGE_TIMEOUT_MS);
      return Uint8Array.from(atob(String(data)), (c) => c.charCodeAt(0)).buffer;
    },

    /** The bytes cross to the shell as text, so only for small pieces. */
    async writeBytes(name: string, bytes: ArrayBuffer): Promise<void> {
      const { Filesystem, at } = await shell();
      const data = await toBase64(new Blob([bytes]));
      await Filesystem.writeFile({ ...at(name), data, recursive: true });
    },

    async remove(name: string): Promise<void> {
      const { Filesystem, at } = await shell();
      await Filesystem.deleteFile(at(name));
    },

    /** Whether the copies are known to match the database. The note is kept in
     *  the page's storage, so it is cleared together with the database. */
    isInStep: () => localStorage.getItem(inStepKey) !== null,
    setInStep(inStep: boolean) {
      try {
        if (inStep) localStorage.setItem(inStepKey, "1");
        else localStorage.removeItem(inStepKey);
      } catch {
        // No storage at all, so there is nothing to keep in step either.
      }
    },

    report: (error: unknown) =>
      console.error(`The second copies in ${folder} are out of step`, error),
  };
}

/** Text that is safe in a file name whatever it holds. Two texts that start the
 *  same way have names that do too. */
export const hex = (text: string) =>
  Array.from(new TextEncoder().encode(text), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
