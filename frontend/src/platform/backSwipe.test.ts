import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { followBackSwipe } from "./backSwipe";

const told: boolean[] = [];
let canGoBack = false;
let pageChanged = () => {};

beforeEach(() => {
  told.length = 0;
  canGoBack = false;
  vi.stubGlobal("webkit", {
    messageHandlers: {
      journivBackSwipe: {
        postMessage: (allowed: boolean) => told.push(allowed),
      },
    },
  });
  followBackSwipe({
    canGoBack: () => canGoBack,
    onPageChange: (listener) => {
      pageChanged = listener;
    },
  });
});

afterEach(() => {
  document.body.replaceChildren();
  delete document.documentElement.dataset.unsaved;
  vi.unstubAllGlobals();
});

it("follows the page, and only reports a change", () => {
  pageChanged();
  canGoBack = true;
  pageChanged();
  pageChanged();
  expect(told).toEqual([false, true]);
});

it("is off under a dialog and on a page with unsaved changes", async () => {
  canGoBack = true;
  pageChanged();
  document.body.innerHTML = `<div role="dialog"></div>`;
  await vi.waitFor(() => expect(told.at(-1)).toBe(false));
  document.body.innerHTML = `<div role="dialog" class="jv-settings-popup"></div>`;
  await vi.waitFor(() => expect(told.at(-1)).toBe(true));
  document.documentElement.dataset.unsaved = "true";
  await vi.waitFor(() => expect(told.at(-1)).toBe(false));
});
