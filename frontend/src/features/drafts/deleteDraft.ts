import { api } from "../../api/client/api";
import { isNotFound } from "../../api/client/errors";
import { draftRepository } from "../editor/draftRepository";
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
  if (item.server) {
    const { entryId } = item.server;
    try {
      // The list can be minutes old. Deleting on its word alone would destroy
      // a real journal entry finished on another device in the meantime.
      const entry = await api.entry(entryId);
      if (!entry.is_draft) throw new DraftPublishedError();
      await api.deleteEntry(entryId);
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }

  if (!item.localKeys.length) return;
  for (const key of item.localKeys) await draftRepository.delete(key);
  // Unfinished voice notes are filed under the draft's key, which is never
  // opened again, so nothing could recover them.
  const sessions = await recordingRepository.listUnfinished(userId);
  await Promise.all(
    sessions
      .filter((session) => item.localKeys.includes(session.draftKey))
      .map((session) => recordingRepository.deleteSession(session.id)),
  );
}
