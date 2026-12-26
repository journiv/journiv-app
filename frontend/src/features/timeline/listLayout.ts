import type { MomentResponse } from "../../api/generated/types.gen";
import type { DayGroup } from "./dateGroups";

/** One thing in the list that has a height of its own: a day's heading, or a
 *  Moment. */
export type ListRow =
  | { kind: "day"; key: string; day: DayGroup }
  | { kind: "moment"; key: string; moment: MomentResponse };

export function rowsOf(groups: DayGroup[]): ListRow[] {
  return groups.flatMap((group, index): ListRow[] => [
    // A pinned Moment can put the same day in the list twice.
    { kind: "day", key: `day:${group.key}:${index}`, day: group },
    ...group.moments.map(
      (moment): ListRow => ({ kind: "moment", key: moment.id, moment }),
    ),
  ]);
}

/** Free space standing in for rows that are not drawn. */
type Space = { kind: "space"; key: string; height: number };
export type DrawnDay = {
  key: string;
  /** Index of the heading among the rows. */
  index: number;
  children: Array<Space | { kind: "row"; index: number }>;
};
export type DrawnList = { days: Array<Space | DrawnDay>; after: number };

/**
 * What to draw of a long list. Rows keep their natural place in the document,
 * with a gap where rows are missing, so that a day's heading can stick to the
 * top for as long as its day is on screen. A day with a drawn row always has
 * its heading.
 *
 * `edges[i]` is where row `i` starts; one more says where the last one ends.
 */
export function drawnRows(
  rows: ListRow[],
  wanted: Iterable<number>,
  edges: number[],
): DrawnList {
  const drawn = new Set(wanted);
  const days: DrawnList["days"] = [];
  let end = edges[0] ?? 0;
  for (let index = 0; index < rows.length; ) {
    let next = index + 1;
    while (next < rows.length && rows[next].kind === "moment") next += 1;
    let hasRow = drawn.has(index);
    for (let at = index + 1; at < next && !hasRow; at += 1)
      hasRow = drawn.has(at);
    if (hasRow) {
      const key = rows[index].key;
      if (edges[index] > end)
        days.push({
          kind: "space",
          key: `${key}:before`,
          height: edges[index] - end,
        });
      const children: DrawnDay["children"] = [];
      end = edges[index + 1];
      for (let at = index + 1; at < next; at += 1) {
        if (!drawn.has(at)) continue;
        if (edges[at] > end)
          children.push({
            kind: "space",
            key: `${rows[at].key}:before`,
            height: edges[at] - end,
          });
        children.push({ kind: "row", index: at });
        end = edges[at + 1];
      }
      if (edges[next] > end)
        children.push({
          kind: "space",
          key: `${key}:after`,
          height: edges[next] - end,
        });
      end = edges[next];
      days.push({ key, index, children });
    }
    index = next;
  }
  return { days, after: (edges.at(-1) ?? 0) - end };
}
