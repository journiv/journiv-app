/** Does this cached value (a Moment, an Entry, map points, a place's Moments, or pages of them) hold an entry
 *  from a journal that isn't in `ids`? */
export function holdsLostEntry(
  value: unknown,
  ids: ReadonlySet<string>,
): boolean {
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
