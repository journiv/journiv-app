import { describe, expect, it } from "vitest";
import type { MomentResponse } from "../../api/generated/types.gen";
import { drawnRows, rowsOf } from "./listLayout";

const group = (key: string, ids: string[]) => ({
  key,
  label: key,
  moments: ids.map((id) => ({ id }) as MomentResponse),
});
// day:mon, a, b, c, day:tue, d, e
const rows = rowsOf([group("mon", ["a", "b", "c"]), group("tue", ["d", "e"])]);
const edges = [0, 10, 30, 50, 70, 80, 100, 120];

/** The height a drawn list takes up, whatever is missing from it. */
function total({ days, after }: ReturnType<typeof drawnRows>) {
  const size = (index: number) => edges[index + 1] - edges[index];
  return days.reduce(
    (sum, day) =>
      sum +
      ("kind" in day
        ? day.height
        : size(day.index) +
          day.children.reduce(
            (inner, child) =>
              inner +
              (child.kind === "space" ? child.height : size(child.index)),
            0,
          )),
    after,
  );
}

describe("drawnRows", () => {
  it.each([
    ["everything", [0, 1, 2, 3, 4, 5, 6]],
    ["the middle", [2, 3, 4]],
    ["the end", [5, 6]],
    ["two separate places", [1, 6]],
    ["nothing", []],
  ])("keeps the full height when it draws %s", (_name, wanted) => {
    expect(total(drawnRows(rows, wanted, edges))).toBe(120);
  });

  it("gives a drawn row its day's heading, in order", () => {
    const { days } = drawnRows(rows, [5, 2], edges);
    expect(days).toMatchObject([
      {
        index: 0,
        children: [
          { kind: "space", height: 20 },
          { kind: "row", index: 2 },
          { kind: "space", height: 20 },
        ],
      },
      { index: 4, children: [{ kind: "row", index: 5 }, { height: 20 }] },
    ]);
  });

  it("stands in for whole days that are away from the screen", () => {
    const { days, after } = drawnRows(rows, [6], edges);
    expect(days[0]).toMatchObject({ kind: "space", height: 70 });
    expect(after).toBe(0);
  });

  it("keeps the same day apart when it is in the list twice", () => {
    const keys = rowsOf([group("mon", ["a"]), group("mon", ["b"])]).map(
      (row) => row.key,
    );
    expect(new Set(keys).size).toBe(keys.length);
  });
});
