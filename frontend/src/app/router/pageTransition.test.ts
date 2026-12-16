import { afterEach, describe, expect, it, vi } from "vitest";
import { crossFadePageChanges, isPageChange } from "./pageTransition";

const at = (pathname: string, search: Record<string, unknown> = {}) => ({
  pathname,
  search,
});

describe("isPageChange", () => {
  it("is a page change when the path changes", () => {
    expect(isPageChange(at("/timeline"), at("/drafts"))).toBe(true);
    expect(isPageChange(at("/atlas"), at("/atlas/places/p1_abc"))).toBe(true);
  });

  it("is a page change when the list mode or the Atlas tab changes", () => {
    expect(
      isPageChange(at("/timeline"), at("/timeline", { view: "calendar" })),
    ).toBe(true);
    expect(
      isPageChange(
        at("/atlas", { tab: "map" }),
        at("/atlas", { tab: "places" }),
      ),
    ).toBe(true);
  });

  it("is not a page change when the same screen is refined", () => {
    expect(
      isPageChange(
        at("/atlas", { tab: "map", c: "1,2,3" }),
        at("/atlas", { tab: "map", c: "1,2,4", sel: "m1" }),
      ),
    ).toBe(false);
    expect(
      isPageChange(
        at("/timeline", { view: "media", q: "" }),
        at("/timeline", { view: "media", q: "sea" }),
      ),
    ).toBe(false);
  });

  it("is not a page change on the first load", () => {
    expect(isPageChange(undefined, at("/timeline"))).toBe(false);
  });
});

describe("crossFadePageChanges", () => {
  const original = document.startViewTransition;
  afterEach(() => {
    document.startViewTransition = original;
    vi.restoreAllMocks();
  });

  function fakeRouter(from: string, to: string) {
    return {
      state: { resolvedLocation: at(from) },
      latestLocation: at(to),
      startViewTransition: undefined as unknown,
    };
  }

  function install(router: ReturnType<typeof fakeRouter>) {
    crossFadePageChanges(router as never);
    return router.startViewTransition as (
      update: () => Promise<void>,
    ) => Promise<void>;
  }

  it("cross-fades a page change", async () => {
    const start = vi.fn((update: () => Promise<void>) => ({
      updateCallbackDone: update(),
    }));
    document.startViewTransition = start as never;
    const update = vi.fn(async () => undefined);
    await install(fakeRouter("/timeline", "/drafts"))(update);
    expect(start).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("updates in place when the screen stays the same", async () => {
    const start = vi.fn();
    document.startViewTransition = start as never;
    const update = vi.fn(async () => undefined);
    await install(fakeRouter("/drafts", "/drafts"))(update);
    expect(start).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("updates in place where view transitions are missing", async () => {
    document.startViewTransition = undefined as never;
    const update = vi.fn(async () => undefined);
    await install(fakeRouter("/timeline", "/drafts"))(update);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("updates in place under reduced motion", async () => {
    const start = vi.fn();
    document.startViewTransition = start as never;
    vi.spyOn(window, "matchMedia").mockReturnValue({
      matches: true,
    } as MediaQueryList);
    const update = vi.fn(async () => undefined);
    await install(fakeRouter("/timeline", "/drafts"))(update);
    expect(start).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
  });
});
