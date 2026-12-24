import { isNativeApp } from "../../platform/env";
import { hex, secondCopies } from "../../platform/secondCopies";
import type { EditorDraftV1 } from "./draftRepository";

/**
 * The mobile app's second copy of each unsent draft, one file each.
 *
 * `draftRepository` stays the only source of truth and keeps these in step.
 * They are read only by `restoreDrafts`. Everything here does nothing in a
 * browser.
 */
export const draftCopies = secondCopies("drafts");

/** A key can hold anything the address bar did. */
const fileName = (key: string) => `${hex(key)}.json`;

/** Not awaited by the editor: the draft itself is already saved, and
 *  `restoreDrafts` repairs what failed here the next time the app starts. */
export function saveDraftCopy(record: EditorDraftV1): void {
  if (!isNativeApp()) return;
  void draftCopies.enqueue(() => write(record)).catch(draftCopies.report);
}

const write = (record: EditorDraftV1) =>
  draftCopies.writeText(fileName(record.key), JSON.stringify(record));

export function deleteDraftCopies(keys: readonly string[]): void {
  if (!isNativeApp() || keys.length === 0) return;
  const unwanted = new Set(keys.map(fileName));
  void draftCopies
    .enqueue(() => removeWhere((name) => unwanted.has(name)))
    .catch(draftCopies.report);
}

/** Rejects if any may be left: people are told their writing is gone. */
export async function deleteDraftCopiesOfUser(userId: string): Promise<void> {
  if (!isNativeApp()) return;
  const prefix = hex(`${userId}:`);
  await draftCopies.enqueue(() =>
    removeWhere((name) => name.startsWith(prefix)),
  );
}

async function removeWhere(unwanted: (name: string) => boolean) {
  for (const { name } of await draftCopies.list())
    if (unwanted(name)) await draftCopies.remove(name);
}

/** Every copy that can be read, and why another couldn't. Call from a queued
 *  job. */
export async function readDraftCopies() {
  const records: EditorDraftV1[] = [];
  let failure: unknown;
  for (const { name } of await draftCopies.list()) {
    try {
      const record = (await draftCopies.readJson(name)) as
        | EditorDraftV1
        | undefined;
      if (record?.userId && fileName(record.key) === name) records.push(record);
    } catch (error) {
      failure = error;
    }
  }
  return { records, failure };
}

/** Makes the copies match `records` exactly. Call from a queued job. */
export async function replaceDraftCopies(records: readonly EditorDraftV1[]) {
  const wanted = new Set(records.map(({ key }) => fileName(key)));
  await removeWhere((name) => !wanted.has(name));
  for (const record of records) await write(record);
}
