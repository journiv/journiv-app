import { draftRepository } from "./draftRepository";
import { recordingRepository } from "./recordingRepository";

/** How many drafts and recordings one account has only on this device. Zero
 *  when the browser won't say. */
export async function countUnsavedWriting(userId: string): Promise<number> {
  const [drafts, recordings] = await Promise.allSettled([
    draftRepository.listForUser(userId),
    recordingRepository.listUnfinished(userId),
  ]);
  return (
    (drafts.status === "fulfilled" ? drafts.value.length : 0) +
    (recordings.status === "fulfilled" ? recordings.value.length : 0)
  );
}

/** Permanently removes them. Rejects if anything may be left. */
export async function deleteUnsavedWriting(userId: string): Promise<void> {
  await draftRepository.deleteForUser(userId);
  for (const { id } of await recordingRepository.listUnfinished(userId))
    await recordingRepository.deleteSession(id);
}
