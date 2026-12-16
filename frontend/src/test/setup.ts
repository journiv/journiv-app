import "fake-indexeddb/auto";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { cleanup, configure } from "@testing-library/react";
import { createElement, type ComponentType, type ReactNode } from "react";
import { afterEach, vi } from "vitest";
import { closeDraftDb } from "../features/editor/draftRepository";
import { closeRecordingDb } from "../features/editor/recordingRepository";
import { installMatchMediaStub, resetTestViewportWidth } from "./viewport";

/**
 * jsdom ships no IndexedDB, and the editor keeps local drafts in one. Without
 * this every test would exercise only the "this browser will not store
 * anything" path, and the real behaviour would go unverified.
 */
const realSetTimeout = globalThis.setTimeout;

// Translated components need an I18nProvider, as in main.tsx. English with an
// empty catalog renders each message's own English text, so tests assert on
// the same words people see. Every Testing Library render and renderHook gets
// the provider, around any wrapper the test passes itself.
i18n.loadAndActivate({ locale: "en", messages: {} });
vi.mock("@testing-library/react", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@testing-library/react")>();
  type Options = { wrapper?: ComponentType<{ children: ReactNode }> };
  const withI18n = (options?: Options) => {
    const Inner = options?.wrapper;
    return {
      ...options,
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(
          I18nProvider,
          { i18n },
          Inner ? createElement(Inner, null, children) : children,
        ),
    };
  };
  return {
    ...actual,
    render: ((ui: Parameters<typeof actual.render>[0], options?: Options) =>
      actual.render(ui, withI18n(options))) as typeof actual.render,
    renderHook: ((callback: () => unknown, options?: Options) =>
      actual.renderHook(
        callback,
        withI18n(options),
      )) as typeof actual.renderHook,
  };
});

// Lazy route and widget chunks can take longer than Testing Library's
// one-second default to transform when the full suite runs in parallel on CI.
// Keep async UI assertions below Vitest's five-second per-test timeout while
// allowing normal Suspense boundaries enough time to resolve under load.
configure({ asyncUtilTimeout: 3000 });

afterEach(async () => {
  // An adaptive-overlay test that narrows the viewport must not leak that
  // width into the next test.
  resetTestViewportWidth();
  // Unmount first: leaving the editor flushes a draft, so a component still
  // mounted would write a record after the database was cleared.
  cleanup();
  await new Promise<void>((resolve) => {
    realSetTimeout(resolve, 0);
  });
  // Close first: an open connection blocks `deleteDatabase`, which would then
  // leave every record in place for the next test to trip over.
  await closeDraftDb();
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase("journiv");
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
  // Staged dictation lives in its own database (recordingRepository.ts).
  await closeRecordingDb();
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase("journiv-recordings");
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
});

const localValues = new Map<string, string>();
const memoryLocalStorage: Storage = {
  get length() {
    return localValues.size;
  },
  clear: () => localValues.clear(),
  getItem: (key) => localValues.get(key) ?? null,
  key: (index) => [...localValues.keys()][index] ?? null,
  removeItem: (key) => localValues.delete(key),
  setItem: (key, value) => localValues.set(key, value),
};
Object.defineProperty(window, "localStorage", {
  configurable: true,
  value: memoryLocalStorage,
});
Object.defineProperty(window, "scrollTo", {
  configurable: true,
  value: () => undefined,
});

if (!Range.prototype.getBoundingClientRect) {
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => new DOMRect(),
  });
}
if (!Range.prototype.getClientRects) {
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => Object.assign([], { item: () => null }),
  });
}

/* Width-aware `matchMedia` (see src/test/viewport.ts). Installed
 * unconditionally, so behaviour does not depend on the jsdom version. */
installMatchMediaStub();

// jsdom ships neither observer. The virtualized media/asset grid measures its
// container with ResizeObserver and could use IntersectionObserver for its
// load-more sentinel; without these, importing that code throws before a single
// assertion runs. The stubs are inert — layout-driven behaviour is verified by
// unit-testing the pure helpers and by Playwright, per e2e/README.md.
if (typeof globalThis.ResizeObserver !== "function") {
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
}
if (typeof globalThis.IntersectionObserver !== "function") {
  Object.defineProperty(globalThis, "IntersectionObserver", {
    configurable: true,
    value: class {
      readonly root = null;
      readonly rootMargin = "";
      readonly thresholds = [];
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
  });
}
if (!Element.prototype.scrollIntoView) {
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: () => undefined,
  });
}
