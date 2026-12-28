import { sessionStore } from "../../api/auth/session";
import type { EditorDraftV1 } from "../editor/draftRepository";
import { draftRepository } from "../editor/draftRepository";
import { isRefused, newSend, sendEntry } from "../editor/sendEntry";

/** Finished entries on this device that still have to reach the server. */
export const isWaiting = (record: EditorDraftV1) =>
  Boolean(record.send?.waiting);

/** Entries the server refused. They are drafts again, for another journal. */
export const wasRefused = (record: EditorDraftV1) =>
  Boolean(record.send?.refused);

export type SendResult = { sent: number; refused: number };

let running: Promise<SendResult> | undefined;

/**
 * Sends what is waiting, one entry after the other, and says what became of it.
 * One run at a time. It stops at the first entry that gets no answer: the rest
 * would not either, and all of them stay for the next run.
 */
export function sendWaiting(
  userId: string,
  isOpen: (localDraftId?: string) => boolean,
): Promise<SendResult> {
  running ??= run(userId, isOpen).finally(() => {
    running = undefined;
  });
  return running;
}

async function run(
  userId: string,
  isOpen: (localDraftId?: string) => boolean,
): Promise<SendResult> {
  const result = { sent: 0, refused: 0 };
  const waiting = (await draftRepository.listForUser(userId))
    .filter(isWaiting)
    .sort((a, b) => a.modifiedAt.localeCompare(b.modifiedAt));
  for (const record of waiting) {
    const { send } = record;
    // The same account must still be signed in, before every single entry.
    if (sessionStore.getUserId() !== userId || !sessionStore.getAccessToken())
      break;
    // Being read or changed in the editor, whose Done sends it.
    if (!send?.body || isOpen(record.localDraftId)) continue;
    // Deleted or changed while the ones before it were sent.
    if (!(await isUnchanged(record))) continue;
    try {
      await sendEntry({ ...send, body: send.body }, () => isUnchanged(record));
    } catch (error) {
      if (!isRefused(error)) break;
      // Another journal needs another key: the old one may belong to an entry
      // that this person can no longer see.
      if (await isUnchanged(record))
        await draftRepository.write({
          ...record,
          send: { ...newSend(), refused: true },
        });
      result.refused += 1;
      continue;
    }
    // Opened and changed while it was on its way: that version is kept, and
    // replaces this one when it is sent.
    if (await isUnchanged(record)) await draftRepository.delete(record.key);
    result.sent += 1;
  }
  return result;
}

async function isUnchanged(record: EditorDraftV1) {
  const now = await draftRepository.read(record.key);
  return now?.modifiedAt === record.modifiedAt;
}
