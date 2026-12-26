/**
 * A request from outside the page (Siri, the Action button) to start a voice
 * note in the next new entry. Kept here and not in the address: a link must
 * never be able to turn on the microphone.
 */

/** Longer than opening the editor takes. After that, a recording that starts by
 *  itself would be a surprise. */
const VALID_MS = 30_000;

let requestedAt: number | null = null;
let listener: (() => void) | null = null;

function deliver() {
  if (!listener || requestedAt === null) return;
  const age = Date.now() - requestedAt;
  requestedAt = null;
  if (age <= VALID_MS) listener();
}

/** `askedAt` is when the person asked, not when the page got to it. */
export function requestVoiceNote(askedAt: number) {
  requestedAt = askedAt;
  deliver();
}

/** The entry it was meant for was left, perhaps before it could record. */
export function forgetVoiceNoteRequest() {
  requestedAt = null;
}

/** For the editor of a new entry, once it can record. Returns the way out. */
export function onVoiceNoteRequest(start: () => void): () => void {
  listener = start;
  deliver();
  return () => {
    if (listener === start) listener = null;
  };
}
