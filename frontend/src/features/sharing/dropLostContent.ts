import type { QueryClient } from "@tanstack/react-query";
import type { JournalResponse } from "../../api/generated/types.gen";

/** Does this cached value (a Moment, an Entry, or pages of them) hold an entry
 *  from a journal that isn't in `ids`? */
function holdsLostEntry(value: unknown, ids: ReadonlySet<string>): boolean {
  if (Array.isArray(value)) return value.some((v) => holdsLostEntry(v, ids));
  if (!value || typeof value !== "object") return false;
  const { journal_id, entry, items, pages } = value as Record<string, unknown>;
  if (typeof journal_id === "string" && !ids.has(journal_id)) return true;
  return [entry, items, pages].some((v) => holdsLostEntry(v, ids));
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
  const lost = qc.getQueryCache().findAll({
    predicate: ({ queryKey, state }) =>
      ["moment", "entry", "moments"].includes(String(queryKey[0])) &&
      holdsLostEntry(state.data, ids),
  });
  for (const query of lost) {
    if (query.isActive()) void query.invalidate();
    else qc.getQueryCache().remove(query);
  }
  const active = lost.filter((query) => query.isActive());
  if (active.length)
    void qc.refetchQueries({ predicate: (query) => active.includes(query) });
}
