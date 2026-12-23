import type { Query, QueryClient } from "@tanstack/react-query";
import { sessionStore } from "../../api/auth/session";
import type { JournalResponse } from "../../api/generated/types.gen";
import { queryKeys } from "../../api/query/keys";
import { draftRepository } from "../editor/draftRepository";

/** Does this cached value (a Moment, an Entry, map points, a place's Moments, or pages of them) hold an entry
 *  from a journal that isn't in `ids`? */
function holdsLostEntry(value: unknown, ids: ReadonlySet<string>): boolean {
  if (Array.isArray(value)) return value.some((v) => holdsLostEntry(v, ids));
  if (!value || typeof value !== "object") return false;
  const { journal_id, entry, items, moments, pages, points } = value as Record<
    string,
    unknown
  >;
  if (typeof journal_id === "string" && !ids.has(journal_id)) return true;
  return [entry, items, moments, pages, points].some((v) =>
    holdsLostEntry(v, ids),
  );
}

/**
 * Forget cached entries from journals you can no longer see. Marking them
 * stale is not enough: opened entries and the timeline are kept on the device
 * for offline reading (docs/features/pwa.md), where nothing refetches them.
 * What is on screen is refetched instead, and answers 404.
 *
 * Runs on every fetched journal list, which includes archived journals, so it
 * needs no memory of the previous list and works after a restart too.
 */
export function dropLostContent(
  qc: QueryClient,
  journals: readonly JournalResponse[],
) {
  const ids = new Set(journals.map((journal) => journal.id));
  const lostMoments = new Set(
    qc
      .getQueryCache()
      .findAll({ queryKey: ["moment"] })
      .filter(({ state }) => holdsLostEntry(state.data, ids))
      .map(({ queryKey }) => queryKey[1]),
  );
  forget(qc, ({ queryKey: [kind, id], state }) => {
    if (kind === "journal-sharing") return !ids.has(String(id));
    // A Moment's media list doesn't name its journal, so go by the Moment.
    if (kind === "moment" && lostMoments.has(id)) return true;
    return (
      ["moment", "entry", "moments"].includes(String(kind)) &&
      holdsLostEntry(state.data, ids)
    );
  });
}

/** Remove these queries, or refetch the ones on screen. */
function forget(qc: QueryClient, lost: (query: Query) => boolean) {
  const queries = qc.getQueryCache().findAll({ predicate: lost });
  for (const query of queries) {
    if (query.isActive()) void query.invalidate();
    else qc.getQueryCache().remove(query);
  }
  // One that already failed has had its 404; asking again changes nothing.
  const active = queries.filter(
    (query) => query.isActive() && query.state.status !== "error",
  );
  if (active.length)
    void qc.refetchQueries({ predicate: (query) => active.includes(query) });
}

/** Caches that mix journals without saying which one an item came from. */
const MIXED: ReadonlySet<unknown> = new Set([
  queryKeys.allMomentCalendars[0],
  queryKeys.allMediaLibraries[0],
  queryKeys.drafts[0],
  queryKeys.insights[0],
]);

/**
 * Runs `dropLostContent` for every fetched journal list. When a journal from
 * the previous list is gone it also forgets the caches that mix journals, and
 * always the unsaved edits, kept on this device, of other people's entries in
 * journals you can't see.
 */
export function createLostContentCleaner(qc: QueryClient) {
  let known: ReadonlySet<string> = new Set();
  return (journals: readonly JournalResponse[]) => {
    dropLostContent(qc, journals);
    const ids = new Set(journals.map((journal) => journal.id));
    const lostOne = [...known].some((id) => !ids.has(id));
    known = ids;
    if (lostOne)
      forget(
        qc,
        ({ queryKey }) =>
          MIXED.has(queryKey[0]) ||
          // The map's list of places counts Moments without naming journals.
          (queryKey[0] === queryKeys.allAtlas[0] &&
            queryKey[1] === queryKeys.allAtlas[1]) ||
          // ["tags"] is your own list; longer keys are a tag's Moments.
          (queryKey[0] === queryKeys.tags[0] && queryKey.length > 1),
      );
    const userId = sessionStore.readHint()?.userId;
    if (!userId) return;
    void draftRepository
      .deleteOthersInLostJournals(userId, ids)
      .then((removed) => {
        if (removed)
          void qc.invalidateQueries({
            queryKey: queryKeys.localDrafts(userId),
          });
      })
      // No local storage here; the next journal list tries again.
      .catch(() => {});
  };
}
