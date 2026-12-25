import { sessionStore } from "../../api/auth/session";
import { isNativeApp } from "../../platform/env";
import { draftCopies } from "./draftCopies";
import { draftRepository } from "./draftRepository";
import { recordingCopies } from "./recordingCopies";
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
export async function deleteUnsavedWriting(
  userId: string,
  mayDelete?: () => boolean,
): Promise<void> {
  const results = await Promise.allSettled([
    draftRepository.deleteForUser(userId, mayDelete),
    recordingRepository.deleteForUser(userId, mayDelete),
  ]);
  for (const result of results)
    if (result.status === "rejected") throw result.reason;
}

/**
 * Notes which accounts were deleted on the server while their writing may still
 * be on this device, one key each. The app keeps them outside the page's
 * storage: iOS clears that but not the second copies, which then come back.
 */
const erasing = {
  key: (userId: string) => `journiv.erasing-account.${userId}`,

  async add(userId: string) {
    const key = this.key(userId);
    if (isNativeApp())
      await (await plugins()).Preferences.set({ key, value: "1" });
    else localStorage.setItem(key, "1");
  },

  async remove(userId: string) {
    const key = this.key(userId);
    if (isNativeApp()) await (await plugins()).Preferences.remove({ key });
    else localStorage.removeItem(key);
  },

  async list(): Promise<string[]> {
    const keys = isNativeApp()
      ? (await (await plugins()).Preferences.keys()).keys
      : Array.from(localStorage, (_, i) => localStorage.key(i) ?? "");
    const prefix = this.key("");
    return keys
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length));
  },
};

const plugins = () => import("../../platform/nativePlugins");

/** `deleteUnsavedWriting` for a deleted account. Nobody can sign in to try
 *  again, so what fails or is cut short is finished by `finishErasing`. */
export async function eraseUnsavedWriting(userId: string): Promise<void> {
  // Best-effort: the deletion itself is still tried now.
  await erasing.add(userId).catch(reportErasing);
  await deleteUnsavedWriting(userId);
  await erasing.remove(userId);
}

/** An account signed in here exists, for example because its server was restored
 *  from a backup, so its writing stays. */
async function finishErasingOne(userId: string): Promise<void> {
  const signedIn = () =>
    sessionStore.getUserId() === userId &&
    sessionStore.getAccessToken() !== null;
  if (signedIn()) return erasing.remove(userId);
  // Offline: the server hasn't said yet whether it still exists.
  if (sessionStore.readHint()?.userId === userId) return;
  // Asked again before each step: signing in works while this goes on.
  await deleteUnsavedWriting(userId, () => !signedIn());
  await erasing.remove(userId);
}

/** Run when the app starts, once the session is restored. Never rejects: the
 *  next start tries again. */
export async function finishErasing(): Promise<void> {
  const userIds = await erasing.list().catch((error) => {
    reportErasing(error);
    return [];
  });
  if (userIds.length === 0) return;
  // The deletions wait for this too. Here first, because someone may sign in
  // meanwhile, and that has to be known before anything is deleted.
  await Promise.all([draftCopies.settled(), recordingCopies.settled()]);
  // Side by side: one that never ends must not hold up the others.
  await Promise.all(
    userIds.map((userId) => finishErasingOne(userId).catch(reportErasing)),
  );
}

const reportErasing = (error: unknown) =>
  console.error("A deleted account's writing may still be here", error);
