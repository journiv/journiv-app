import { api } from "../../api/client/api";
import { isConflict, isNotFound } from "../../api/client/errors";
import {
  DraftStorageError,
  draftKeyFor,
  draftRepository,
} from "../editor/draftRepository";
import {
  RecordingStorageError,
  recordingRepository,
} from "../editor/recordingRepository";
import type { DraftItem } from "./draftList";

/** The draft was published somewhere else after this list was loaded. */
export class DraftPublishedError extends Error {}

/** One or more drafts in a bulk delete were skipped or could not be removed. */
export class DeleteAllDraftsError extends Error {
  readonly deleted: number;
  readonly published: number;
  readonly failed: number;
  readonly storageError: boolean;
  /** Drafts that failed to delete and can be retried (excludes 409-published drafts). */
  readonly failedItems: DraftItem[];

  constructor(stats: {
    deleted: number;
    published: number;
    failed: number;
    storageError: boolean;
    failedItems: DraftItem[];
  }) {
    super("Not all drafts could be deleted");
    this.deleted = stats.deleted;
    this.published = stats.published;
    this.failed = stats.failed;
    this.storageError = stats.storageError;
    this.failedItems = stats.failedItems;
  }
}

/**
 * Deletes a draft everywhere it is stored. Safe to repeat after a failure.
 *
 * Only the Entry is deleted, never its Moment: like the reader's delete and the
 * editor's Cancel, photos and logged details survive, and the backend removes a
 * Moment that has nothing left on it.
 *
 * `resolvedEntries` remembers, by item id, an Entry found through its Moment.
 * Keep it between attempts: once the Entry is deleted the Moment no longer
 * names it, and a retry would miss the voice notes filed under it.
 */
export async function deleteDraft(
  item: DraftItem,
  userId: string,
  resolvedEntries: Map<string, string>,
) {
  let entryId = item.server?.entryId ?? resolvedEntries.get(item.id);
  if (!entryId && item.momentId) {
    entryId = await entryOfMoment(item.momentId);
    if (entryId) resolvedEntries.set(item.id, entryId);
  }
  // Read before anything is deleted: if this fails there may be voice notes
  // left behind, and the draft has to stay listed for the delete to be retried.
  const recordings = await recordingsOf(item, userId, entryId);
  if (entryId) {
    try {
      // The list can be minutes old. The server refuses if the entry has been
      // published since, in the same step as deleting it, so a journal entry
      // finished on another device is never lost.
      await api.deleteDraftEntry(entryId);
    } catch (error) {
      if (isConflict(error)) throw new DraftPublishedError();
      if (!isNotFound(error)) throw error;
    }
  }

  for (const key of item.localKeys) await draftRepository.delete(key);
  for (const session of recordings)
    await recordingRepository.deleteSession(session.id);
}

/**
 * Deletes every draft in `items` sequentially using `deleteDraft`.
 *
 * Continues past per-item failures so a draft that was published elsewhere
 * (409) or failed to delete does not block removing the rest. Throws
 * `DeleteAllDraftsError` if any draft was skipped or failed.
 */
export async function deleteAllDrafts(
  items: readonly DraftItem[],
  userId: string,
  resolvedEntries: Map<string, string>,
) {
  let deleted = 0;
  let published = 0;
  let failed = 0;
  let storageError = false;
  const failedItems: DraftItem[] = [];

  for (const item of items) {
    try {
      await deleteDraft(item, userId, resolvedEntries);
      deleted += 1;
    } catch (error) {
      if (error instanceof DraftPublishedError) {
        published += 1;
      } else {
        failed += 1;
        failedItems.push(item);
        if (
          error instanceof DraftStorageError ||
          error instanceof RecordingStorageError
        ) {
          storageError = true;
        }
      }
    }
  }

  if (published > 0 || failed > 0) {
    throw new DeleteAllDraftsError({
      deleted,
      published,
      failed,
      storageError,
      failedItems,
    });
  }
}

async function recordingsOf(item: DraftItem, userId: string, entryId?: string) {
  // A browser without IndexedDB cannot have staged a recording.
  if (typeof indexedDB === "undefined") return [];
  // Unfinished voice notes are filed under the draft's key, which is never
  // opened again, so nothing could recover them. Cancel on a reopened draft
  // keeps them but removes the writing, so the Entry's own key counts even
  // when no local copy is left.
  const keys = new Set<string | null>(item.localKeys);
  if (entryId) keys.add(draftKeyFor({ userId, entryId }));
  const sessions = await recordingRepository.listUnfinished(userId);
  return sessions.filter((session) => keys.has(session.draftKey));
}

/** A failure other than "it is gone" stops the delete before anything goes. */
async function entryOfMoment(momentId: string) {
  try {
    return (await api.moment(momentId)).entry?.id;
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}
