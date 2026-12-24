import { isNativeApp } from "../../platform/env";
import type { EditorDraftV1 } from "./draftRepository";

/**
 * The mobile app's second copy of each unsent draft, as a file outside the web
 * view's storage. iOS may clear that storage when the phone is almost full and
 * refuses `navigator.storage.persist()` (docs/features/mobile-app.md).
 *
 * `draftRepository` stays the only source of truth and keeps these in step.
 * They are read only by `restoreDrafts`. Everything here does nothing in a
 * browser.
 */

const FOLDER = "drafts";

/** Says the copies match the database. It is cleared together with it, and
 *  when the database is created, so without it the copies are the better ones. */
const IN_STEP_KEY = "journiv.draft-copies.v1";

/** One job at a time, so a slow write can't bring back a deleted draft. */
let queue: Promise<unknown> = Promise.resolve();

export function queueDraftCopyJob<T>(job: () => Promise<T>): Promise<T> {
  const result = queue.then(job);
  queue = result.catch(() => {});
  return result;
}

/** A key can hold anything the address bar did, so it is spelled in hex. Two
 *  keys that start the same way have names that do too. */
const hex = (text: string) =>
  Array.from(new TextEncoder().encode(text), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
const fileName = (key: string) => `${hex(key)}.json`;

async function folder() {
  const { Directory, Encoding, Filesystem } = await import(
    "../../platform/nativePlugins"
  );
  const directory = Directory.LibraryNoCloud;
  const at = (name: string) => ({ path: `${FOLDER}/${name}`, directory });
  return {
    async names() {
      // Rejects when the folder is there already.
      await Filesystem.mkdir({
        path: FOLDER,
        directory,
        recursive: true,
      }).catch(() => {});
      const { files } = await Filesystem.readdir({ path: FOLDER, directory });
      return files.map((file) => file.name);
    },
    read: async (name: string) =>
      String(
        (await Filesystem.readFile({ ...at(name), encoding: Encoding.UTF8 }))
          .data,
      ),
    write: (name: string, data: string) =>
      Filesystem.writeFile({
        ...at(name),
        data,
        encoding: Encoding.UTF8,
        recursive: true,
      }),
    remove: (name: string) => Filesystem.deleteFile(at(name)),
  };
}

const report = (error: unknown) =>
  console.error("A draft's second copy is out of step", error);

/** Not awaited by the editor: the draft itself is already saved, and
 *  `restoreDrafts` repairs what failed here the next time the app starts. */
export function saveDraftCopy(record: EditorDraftV1): void {
  if (!isNativeApp()) return;
  void queueDraftCopyJob(async () => {
    await (await folder()).write(fileName(record.key), JSON.stringify(record));
  }).catch(report);
}

export function deleteDraftCopies(keys: readonly string[]): void {
  if (!isNativeApp() || keys.length === 0) return;
  const unwanted = new Set(keys.map(fileName));
  void deleteWhere((name) => unwanted.has(name)).catch(report);
}

/** Rejects if any may be left: people are told their writing is gone. */
export async function deleteDraftCopiesOfUser(userId: string): Promise<void> {
  if (!isNativeApp()) return;
  const prefix = hex(`${userId}:`);
  await deleteWhere((name) => name.startsWith(prefix));
}

function deleteWhere(unwanted: (name: string) => boolean): Promise<void> {
  return queueDraftCopyJob(async () => {
    const files = await folder();
    for (const name of await files.names())
      if (unwanted(name)) await files.remove(name);
  });
}

/** Every copy that can be read. Call from a queued job. */
export async function readDraftCopies(): Promise<EditorDraftV1[]> {
  const files = await folder();
  const records: EditorDraftV1[] = [];
  for (const name of await files.names()) {
    const text = await files.read(name);
    try {
      const record = JSON.parse(text) as EditorDraftV1;
      if (record.userId && fileName(record.key) === name) records.push(record);
    } catch {
      // The app was closed while writing it.
    }
  }
  return records;
}

/** Makes the copies match `records` exactly. Call from a queued job. */
export async function replaceDraftCopies(records: readonly EditorDraftV1[]) {
  const files = await folder();
  const wanted = new Set(records.map(({ key }) => fileName(key)));
  for (const name of await files.names())
    if (!wanted.has(name)) await files.remove(name);
  for (const record of records)
    await files.write(fileName(record.key), JSON.stringify(record));
}

export function areDraftCopiesInStep(): boolean {
  return localStorage.getItem(IN_STEP_KEY) !== null;
}

export function setDraftCopiesInStep(inStep: boolean): void {
  try {
    if (inStep) localStorage.setItem(IN_STEP_KEY, "1");
    else localStorage.removeItem(IN_STEP_KEY);
  } catch {
    // No storage at all, so there are no drafts to keep in step either.
  }
}
