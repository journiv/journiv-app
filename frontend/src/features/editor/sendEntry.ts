import { api } from "../../api/client/api";
import { ApiError } from "../../api/client/errors";
import type {
  MomentCreate,
  MomentResponse,
  MomentUpdate,
} from "../../api/generated/types.gen";
import { uuid } from "../../lib/uuid";

/**
 * Sending a new entry so that it arrives once, however often it is tried
 * (docs/features/editor.md, "Writing without a connection").
 *
 * An answer can get lost after the server saved the entry. Every try therefore
 * carries the same key, and the server answers a repeat with the entry it
 * already has. That entry holds the text of the first try, so text that changed
 * since is sent once more on top.
 */
export type EntrySend = {
  key: string;
  /** The last request tried, as JSON. */
  body?: string;
  /** An earlier try held something else, and may be what the server has. */
  changed?: true;
};

export const newSend = (): EntrySend => ({ key: uuid() });

/** `send` with `request` as its next try. */
export function nextTry(
  send: EntrySend,
  request: MomentCreate,
): EntrySend & { body: string } {
  const body = JSON.stringify(request);
  const changed =
    send.changed || (send.body !== undefined && send.body !== body);
  return { key: send.key, body, ...(changed ? { changed: true } : {}) };
}

/** `isCurrent` is asked before newer text goes on top: in the meantime, the
 *  person may have saved something newer still. */
export async function sendEntry(
  send: EntrySend & { body: string },
  isCurrent: () => Promise<boolean> = async () => true,
): Promise<MomentResponse> {
  const { entry, ...details } = JSON.parse(send.body) as MomentCreate;
  const saved = await api.createMoment({ ...details, entry }, send.key);
  if (!send.changed || !entry || !(await isCurrent())) return saved;
  const body: MomentUpdate = saved.entry
    ? { ...details, entry_update: entry }
    : { ...details, entry_create: entry };
  return api.updateMoment(saved.id, body);
}

/**
 * The server decided against the entry: its journal is gone or closed to this
 * person, for example. Trying again changes nothing. Not a lost session, a
 * timeout or too many requests, which say nothing about the entry.
 */
export function isRefused(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.status === undefined) return false;
  const { status } = error;
  return status >= 400 && status < 500 && ![401, 408, 429].includes(status);
}
