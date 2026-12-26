import type { QueryClient } from "@tanstack/react-query";
import { isWithdrawn } from "../../api/client/errors";
import type { JournalResponse } from "../../api/generated/types.gen";
import { queryKeys } from "../../api/query/keys";
import { holdsLostEntry } from "../../features/sharing/holdsLostEntry";

/** A persisted query older than this is dropped rather than shown as if
 *  current. */
export const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** `shouldDehydrateQuery` is per-query and cannot enforce a global cap --
 *  offlineCache.ts's custom `serialize` is the only place that can. An opened
 *  entry takes two, its Moment and its text. */
export const MAX_PERSISTED_QUERIES = 240;

/**
 * Allowlist, never denylist (docs/features/pwa.md): a query persists only
 * when its key is explicitly named here. Everything else -- `["export", …]`
 * (signed download URLs), `["import", …]`, `["admin", …]`,
 * `["integrations", …]` (provider connection state), `["prompts","library",…]`
 * (unbounded filter permutations), any filtered `["moments", {...}]` -- is
 * excluded by construction, not by an exception rule.
 */
const STATIC_ALLOWLIST = new Set(
  [
    queryKeys.me,
    queryKeys.userSettings,
    queryKeys.instanceConfig,
    queryKeys.journals,
    queryKeys.tags,
    queryKeys.people,
    queryKeys.moods,
    queryKeys.activities,
    queryKeys.activityGroups,
    queryKeys.goals,
    // The unfiltered timeline only -- the landing surface.
    queryKeys.moments({}),
  ].map((key) => JSON.stringify(key)),
);

/** "On this day", which is a different list every day. */
function isOnThisDayKey(queryKey: readonly unknown[]): boolean {
  const [, , date] = queryKey;
  return (
    typeof date === "string" &&
    JSON.stringify(queryKey) === JSON.stringify(queryKeys.onThisDay(date))
  );
}

export function isAllowlistedKey(queryKey: readonly unknown[]): boolean {
  if (STATIC_ALLOWLIST.has(JSON.stringify(queryKey))) return true;
  if (isOnThisDayKey(queryKey)) return true;
  // ["moment", id] and ["entry", id] -- entries the user actually opened, and
  // their text. Exactly two elements, both required: ["moment", id, "media"] (momentMedia) is
  // deliberately NOT allowlisted. Its only offline content would be a list
  // of already-expired signed URLs -- long-lived storage of a short-lived
  // capability, bought for nothing.
  return (
    queryKey.length === 2 &&
    (queryKey[0] === "moment" || queryKey[0] === "entry") &&
    typeof queryKey[1] === "string"
  );
}

/** Minimal shape this needs from a TanStack Query `Query` -- avoids pulling
 *  in its full generic signature for a four-field check. */
export type PersistableQuery = {
  queryKey: readonly unknown[];
  state: {
    status: string;
    data: unknown;
    dataUpdatedAt: number;
    error?: unknown;
  };
};

export function shouldPersistQuery(query: PersistableQuery): boolean {
  // Whatever still has data is worth keeping, including when its last refresh
  // failed: losing the connection is exactly when the copy is needed. Only an
  // answer that the content is gone ends it.
  if (query.state.data === undefined) return false;
  if (isWithdrawn(query.state.error)) return false;
  if (!isAllowlistedKey(query.queryKey)) return false;
  if (Date.now() - query.state.dataUpdatedAt > MAX_AGE_MS) return false;
  return true;
}

/** Keys whose data names the journal it came from. */
const JOURNAL_CONTENT = new Set<unknown>(["moment", "entry", "moments"]);

/**
 * `shouldPersistQuery` for everything in `queryClient`, and never an entry from
 * a journal this person can no longer see. `dropLostContent` forgets those too,
 * but it leaves what is on screen to its own refetch, and without a connection
 * that never answers.
 */
export function persistablePredicate(queryClient: QueryClient) {
  const journals = queryClient.getQueryData<JournalResponse[]>(
    queryKeys.journals,
  );
  const ids = journals && new Set(journals.map((journal) => journal.id));
  return (query: PersistableQuery): boolean =>
    shouldPersistQuery(query) &&
    !(
      ids &&
      JOURNAL_CONTENT.has(query.queryKey[0]) &&
      holdsLostEntry(query.state.data, ids)
    );
}
