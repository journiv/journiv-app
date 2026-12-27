import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  followTextSize,
  LARGEST_TEXT,
  rootFontSize,
  SMALLEST_TEXT,
} from "./textSize";

describe("rootFontSize", () => {
  it.each([
    ["the default", 17, ""],
    ["larger text", 23, "135.29%"],
    ["smaller text", 15, "88.24%"],
    ["the largest size, up to the limit", 53, `${LARGEST_TEXT * 100}%`],
    ["less than iOS offers", 5, `${Number((SMALLEST_TEXT * 100).toFixed(2))}%`],
    ["an unknown size", Number.NaN, ""],
  ])("handles %s", (_name, bodySize, expected) => {
    expect(rootFontSize(bodySize)).toBe(expected);
  });
});

describe("followTextSize", () => {
  let bodySize = "17px";
  let changed: () => void = () => {};

  function openIn(platform: "ios" | "android" | undefined) {
    if (platform)
      vi.stubGlobal("Capacitor", {
        isNativePlatform: () => true,
        getPlatform: () => platform,
      });
    followTextSize();
  }

  beforeEach(() => {
    bodySize = "17px";
    document.head.innerHTML =
      '<meta name="viewport" content="width=device-width" />';
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          changed = callback;
        }
        observe() {}
      },
    );
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      () => ({ fontSize: bodySize }) as CSSStyleDeclaration,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    document.documentElement.removeAttribute("style");
  });

  it("applies the phone's size at the start, and when it changes", () => {
    bodySize = "19px";
    openIn("ios");
    expect(document.documentElement.style.fontSize).toBe("111.76%");

    bodySize = "17px";
    changed();
    expect(document.documentElement.style.fontSize).toBe("");
  });

  it.each(["android", undefined] as const)(
    "leaves the page alone on %s",
    (platform) => {
      bodySize = "30px";
      openIn(platform);
      expect(document.documentElement.style.fontSize).toBe("");
      expect(document.body.childElementCount).toBe(0);
      expect(
        document.querySelector<HTMLMetaElement>("meta")?.content,
      ).not.toContain("maximum-scale");
    },
  );
});
