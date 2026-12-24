import { hex } from "../../platform/secondCopies";
import { isNativeApp } from "../../platform/env";
import {
  chunkFile,
  readSessionCopies,
  recordingCopies,
  sessionPart,
  writeSessionCopy,
} from "./recordingCopies";
import { recordingRepository } from "./recordingRepository";

/**
 * Run when the app starts: `restoreDrafts` for unfinished recordings, with the
 * same rules. It doesn't create the database for someone who never recorded.
 */
export async function restoreRecordings(): Promise<void> {
  if (!isNativeApp()) return;
  try {
    await recordingCopies.enqueue(async () => {
      const exists = await recordingRepository.exists();
      const hasCopies = (await recordingCopies.list()).length > 0;
      if (exists || hasCopies) {
        if (!exists || !recordingCopies.isInStep()) {
          // First, so that a restore cut short is not taken for a finished one.
          recordingCopies.setInStep(false);
          await restoreMissing();
        }
        await replaceCopies();
      }
      recordingCopies.setInStep(true);
    });
  } catch (error) {
    console.error(
      "Recordings could not be checked against their copies",
      error,
    );
  }
}

async function restoreMissing() {
  const files = await recordingCopies.list();
  for (const session of await readSessionCopies()) {
    const prefix = `${hex(session.id)}.`;
    const chunks = new Map<number, ArrayBuffer>();
    for (const { name } of files) {
      const index = Number(name.slice(prefix.length));
      if (name.startsWith(prefix) && Number.isInteger(index))
        chunks.set(index, await recordingCopies.readBytes(name));
    }
    await recordingRepository.addMissing(session, chunks);
  }
}

/** Makes the copies match the database, writing only audio that isn't there. */
async function replaceCopies() {
  const sessions = await recordingRepository.listAll();
  const kept = new Set(sessions.map(({ id }) => hex(id)));
  const sizes = new Map<string, number>();
  for (const { name, size } of await recordingCopies.list()) {
    if (kept.has(sessionPart(name))) sizes.set(name, size);
    else await recordingCopies.remove(name);
  }
  for (const session of sessions) {
    await writeSessionCopy(session);
    for (const index of await recordingRepository.chunkIndexes(session.id)) {
      const data = await recordingRepository.readChunk(session.id, index);
      const name = chunkFile(session.id, index);
      if (data && sizes.get(name) !== data.byteLength)
        await recordingCopies.writeBytes(name, data);
    }
  }
}
