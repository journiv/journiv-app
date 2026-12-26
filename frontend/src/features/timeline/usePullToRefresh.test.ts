import { fireEvent, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { pulledBy, usePullToRefresh } from "./usePullToRefresh";

function setUp({ scrollTop = 0, enabled = true } = {}) {
  const list = document.createElement("div");
  const sign = document.createElement("div");
  list.scrollTop = scrollTop;
  const onRefresh = vi.fn(async () => {});
  renderHook(() =>
    usePullToRefresh({
      listRef: { current: list },
      signRef: { current: sign },
      enabled,
      onRefresh,
    }),
  );
  const at = (x: number, y: number) => ({
    touches: [{ clientX: x, clientY: y }],
  });
  /** Whether the page kept the movement for itself. */
  const drag = (...points: [number, number][]) => {
    fireEvent.touchStart(list, at(100, 100));
    const taken = points.map(([x, y]) => !fireEvent.touchMove(list, at(x, y)));
    fireEvent.touchEnd(list, { touches: [] });
    return taken.some(Boolean);
  };
  return { list, drag, onRefresh };
}

describe("usePullToRefresh", () => {
  it("refreshes after a long pull from the top", () => {
    const { drag, onRefresh } = setUp();
    expect(drag([100, 110], [100, 400])).toBe(true);
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it("springs back after a short one", () => {
    const { drag, list, onRefresh } = setUp();
    drag([100, 110], [100, 130]);
    expect(onRefresh).not.toHaveBeenCalled();
    expect(list.style.transform).toBe("");
  });

  it.each([
    ["a list that is scrolled", { scrollTop: 40 }, [100, 400]],
    ["a sideways movement", {}, [300, 140]],
    ["a browser", { enabled: false }, [100, 400]],
  ] as const)("leaves %s alone", (_, options, [x, y]) => {
    const { drag, onRefresh } = setUp(options);
    expect(drag([x, y], [100, 500])).toBe(false);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("does not start when a scroll up turns around", () => {
    const { drag, onRefresh } = setUp();
    expect(drag([100, 90], [100, 400])).toBe(false);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("follows the finger less the further it goes", () => {
    expect(pulledBy(-5)).toBe(0);
    expect(pulledBy(20)).toBeGreaterThan(8);
    expect(pulledBy(2000)).toBeLessThanOrEqual(88);
  });
});
