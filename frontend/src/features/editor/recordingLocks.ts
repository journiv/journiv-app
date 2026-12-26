/**
 * Tells other tabs that an editor is still recording or uploading a voice note,
 * so they don't offer to recover or delete it meanwhile. Held until the note is
 * uploaded or deleted, or the editor closes. The browser lets go by itself when
 * a tab closes or crashes. Without the Locks API every staged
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

/** For an editor that closes: what it leaves behind is anyone's to recover. */
export function releaseRecordings(): void {
  for (const id of [...held.keys()]) releaseRecording(id);
}

/** Resolves to a test for recordings that another tab's editor still has. */
export async function recordedElsewhere(): Promise<(id: string) => boolean> {
  if (!("locks" in navigator)) return () => false;
  const locks = await navigator.locks.query().catch(() => undefined);
  const names = new Set(
    [...(locks?.held ?? []), ...(locks?.pending ?? [])].map(({ name }) => name),
  );
  return (id) => !held.has(id) && names.has(lockName(id));
}
