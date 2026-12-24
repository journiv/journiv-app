import { isNativeApp } from "../../platform/env";
import { hex, secondCopies } from "../../platform/secondCopies";
import type { RecordingSession } from "./recordingRepository";

/**
 * The mobile app's second copy of each unfinished recording: `<id>.json` for
 * the session and `<id>.<index>` for each piece of audio, copied as it arrives.
 *
 * `recordingRepository` stays the only source of truth and keeps these in step.
 * They are read only by `restoreRecordings`. Everything here does nothing in a
 * browser.
 */
export const recordingCopies = secondCopies("recordings");

export const sessionFile = (id: string) => `${hex(id)}.json`;
export const chunkFile = (id: string, index: number) => `${hex(id)}.${index}`;
/** The part of a file name that says which session it belongs to. */
export const sessionPart = (name: string) => name.split(".")[0];

export const writeSessionCopy = (session: RecordingSession) =>
  recordingCopies.writeText(sessionFile(session.id), JSON.stringify(session));

/** Not awaited by the recorder, like `saveDraftCopy`. */
export function saveSessionCopy(session: RecordingSession): void {
  if (!isNativeApp()) return;
  void recordingCopies
    .enqueue(() => writeSessionCopy(session))
    .catch(recordingCopies.report);
}

export function saveChunkCopy(
  sessionId: string,
  index: number,
  data: ArrayBuffer,
): void {
  if (!isNativeApp()) return;
  void recordingCopies
    .enqueue(() =>
      recordingCopies.writeBytes(chunkFile(sessionId, index), data),
    )
    .catch(recordingCopies.report);
}

export function deleteSessionCopy(id: string): void {
  if (!isNativeApp()) return;
  void recordingCopies
    .enqueue(() => removeSessions(new Set([hex(id)])))
    .catch(recordingCopies.report);
}

/** `ids` are those just deleted. Copies that nothing else knows of go too.
 *  Rejects if any may be left: people are told their recordings are gone. */
export async function deleteSessionCopiesOfUser(
  userId: string,
  ids: readonly string[],
) {
  if (!isNativeApp()) return;
  await recordingCopies.enqueue(async () => {
    const theirs = (await readSessionCopies())
      .filter((session) => session.userId === userId)
      .map(({ id }) => id);
    await removeSessions(new Set([...ids, ...theirs].map(hex)));
  });
}

async function removeSessions(parts: ReadonlySet<string>) {
  for (const { name } of await recordingCopies.list())
    if (parts.has(sessionPart(name))) await recordingCopies.remove(name);
}

/** Every session copy that can be read. Call from a queued job. */
export async function readSessionCopies(): Promise<RecordingSession[]> {
  const sessions: RecordingSession[] = [];
  for (const { name } of await recordingCopies.list()) {
    if (!name.endsWith(".json")) continue;
    const text = await recordingCopies.readText(name);
    try {
      const session = JSON.parse(text) as RecordingSession;
      if (session.userId && sessionFile(session.id) === name)
        sessions.push(session);
    } catch {
      // The app was closed while writing it.
    }
  }
  return sessions;
}
