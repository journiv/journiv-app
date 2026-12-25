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

/** Accounts deleted on the server whose writing may still be on this device. */
const ERASING_KEY = "journiv.erasing-accounts.v1";

function readErasing(): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(ERASING_KEY) ?? "[]");
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
}

function writeErasing(userIds: readonly string[]) {
  try {
    if (userIds.length > 0)
      localStorage.setItem(ERASING_KEY, JSON.stringify(userIds));
    else localStorage.removeItem(ERASING_KEY);
  } catch {
    // Best-effort: the deletion itself is still tried now.
  }
}

/** `deleteUnsavedWriting` for a deleted account. Nobody can sign in to try
 *  again, so what fails or is cut short is finished by `finishErasing`. */
export async function eraseUnsavedWriting(userId: string): Promise<void> {
  writeErasing([...new Set([...readErasing(), userId])]);
  await deleteUnsavedWriting(userId);
  writeErasing(readErasing().filter((id) => id !== userId));
}

/** Run when the app starts. Never rejects: the next start tries again. */
export async function finishErasing(): Promise<void> {
  for (const userId of readErasing())
    await eraseUnsavedWriting(userId).catch((error) =>
      console.error("A deleted account's writing is still here", error),
    );
}
