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
    const { sessions, failure } = await readSessionCopies();
    const theirs = sessions
      .filter((session) => session.userId === userId)
      .map(({ id }) => id);
    await removeSessions(new Set([...ids, ...theirs].map(hex)));
    if (failure) throw failure;
    // Without a readable session nothing says whose audio is. It isn't deleted,
    // as it may be someone else's: the next start cleans it up.
    const known = new Set(sessions.map(({ id }) => hex(id)));
    for (const { name } of await recordingCopies.list())
      if (!known.has(sessionPart(name)))
        throw new Error("A recording is left whose owner is unknown");
  });
}

async function removeSessions(parts: ReadonlySet<string>) {
  const names = (await recordingCopies.list())
    .map(({ name }) => name)
    .filter((name) => parts.has(sessionPart(name)));
  // The session last: it says whose the audio is, should this be cut short.
  const isSession = (name: string) => Number(name.endsWith(".json"));
  names.sort((a, b) => isSession(a) - isSession(b));
  for (const name of names) await recordingCopies.remove(name);
}

/** Every session copy that can be read, and why another couldn't. Call from a
 *  queued job. */
export async function readSessionCopies() {
  const sessions: RecordingSession[] = [];
  let failure: unknown;
  for (const { name } of await recordingCopies.list()) {
    if (!name.endsWith(".json")) continue;
    try {
      const session = (await recordingCopies.readJson(name)) as
        | RecordingSession
        | undefined;
      if (session?.userId && sessionFile(session.id) === name)
        sessions.push(session);
    } catch (error) {
      failure = error;
    }
  }
  return { sessions, failure };
}
