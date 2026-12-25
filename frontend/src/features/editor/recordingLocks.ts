/**
 * Tells other tabs that a recording is still being made, so they don't offer to
 * recover or delete it under the recorder. The browser lets go of these locks
 * by itself when a tab closes or crashes. Without the Locks API every staged
 * recording counts as abandoned.
 */
const held = new Map<string, () => void>();

const lockName = (id: string) => `journiv.recording.${id}`;

export function holdRecording(id: string): void {
  if (!("locks" in navigator) || held.has(id)) return;
  const released = new Promise<void>((resolve) => held.set(id, resolve));
  void navigator.locks
    .request(lockName(id), () => released)
    .catch(() => undefined);
}

export function releaseRecording(id: string): void {
  held.get(id)?.();
  held.delete(id);
}

/** Resolves to a test for recordings that another tab is making right now. */
export async function recordedElsewhere(): Promise<(id: string) => boolean> {
  if (!("locks" in navigator)) return () => false;
  const locks = await navigator.locks.query().catch(() => undefined);
  const names = new Set(locks?.held?.map(({ name }) => name));
  return (id) => !held.has(id) && names.has(lockName(id));
}
