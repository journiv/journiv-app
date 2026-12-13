import { api } from "../../api/client/api";
import { isConflict, isNotFound } from "../../api/client/errors";
import { draftKeyFor, draftRepository } from "../editor/draftRepository";
import { recordingRepository } from "../editor/recordingRepository";
import type { DraftItem } from "./draftList";

/** The draft was published somewhere else after this list was loaded. */
export class DraftPublishedError extends Error {}

/**
 * Deletes a draft everywhere it is stored. Safe to repeat after a failure.
 *
 * Only the Entry is deleted, never its Moment: like the reader's delete and the
 * editor's Cancel, photos and logged details survive, and the backend removes a
 * Moment that has nothing left on it.
 */
export async function deleteDraft(item: DraftItem, userId: string) {
  const entryId =
    item.server?.entryId ??
    (item.momentId ? await entryOfMoment(item.momentId) : undefined);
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
  // Unfinished voice notes are filed under the draft's key, which is never
  // opened again, so nothing could recover them. Cancel on a reopened draft
  // keeps them but removes the writing, so the Entry's own key counts even
  // when no local copy is left.
  const keys = new Set<string | null>(item.localKeys);
  if (entryId) keys.add(draftKeyFor({ userId, entryId }));
  const sessions = await recordingRepository
    .listUnfinished(userId)
    .catch((error: unknown) => {
      // With no local copy there may be no usable storage at all, and the
      // server draft is already gone: don't report that as a failed delete.
      if (item.localKeys.length) throw error;
      return [];
    });
  await Promise.all(
    sessions
      .filter((session) => keys.has(session.draftKey))
      .map((session) => recordingRepository.deleteSession(session.id)),
  );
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
