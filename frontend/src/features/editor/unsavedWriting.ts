import { draftRepository } from "./draftRepository";
import { recordingRepository } from "./recordingRepository";

/** How many drafts and recordings one account has only on this device, or
 *  undefined when the browser won't say. */
export async function countUnsavedWriting(
  userId: string,
): Promise<number | undefined> {
  const [drafts, recordings] = await Promise.allSettled([
    draftRepository.listForUser(userId),
    recordingRepository.listUnfinished(userId),
  ]);
  if (drafts.status === "rejected" || recordings.status === "rejected")
    return undefined;
  return drafts.value.length + recordings.value.length;
}

/** Permanently removes them, or as much as it can. Rejects if anything may be
 *  left. */
export async function deleteUnsavedWriting(userId: string): Promise<void> {
  const results = await Promise.allSettled([
    draftRepository.deleteForUser(userId),
    recordingRepository.deleteForUser(userId),
  ]);
  for (const result of results)
    if (result.status === "rejected") throw result.reason;
}
