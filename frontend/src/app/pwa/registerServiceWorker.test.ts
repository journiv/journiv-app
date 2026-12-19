import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const registerSW = vi.fn();
vi.mock("virtual:pwa-register", () => ({
  registerSW: (...args: unknown[]) => registerSW(...args),
}));

import {
  MIN_UPDATE_CHECK_GAP_MS,
  UPDATE_CHECK_INTERVAL_MS,
  activateWaitingServiceWorker,
  getUpdateState,
  registerServiceWorker,
  resetServiceWorkerRegistrationForTests,
  subscribeToUpdateState,
} from "./registerServiceWorker";

describe("registerServiceWorker", () => {
  beforeEach(() => {
    registerSW.mockReset();
    resetServiceWorkerRegistrationForTests();
    // jsdom has no Service Worker API; registerServiceWorker() checks for
    // its presence before calling virtual:pwa-register's registerSW.
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {},
    });
  });

  it("registers exactly once even if called twice", () => {
    registerSW.mockReturnValue(vi.fn());
    registerServiceWorker();
    registerServiceWorker();
    expect(registerSW).toHaveBeenCalledOnce();
  });

  it("notifies subscribers and flips needRefresh when a new worker is waiting", () => {
    let onNeedRefresh: (() => void) | undefined;
    registerSW.mockImplementation((options: { onNeedRefresh?: () => void }) => {
      onNeedRefresh = options.onNeedRefresh;
      return vi.fn();
    });
    registerServiceWorker();
    const listener = vi.fn();
    subscribeToUpdateState(listener);

    expect(getUpdateState().needRefresh).toBe(false);
    onNeedRefresh?.();

    expect(getUpdateState().needRefresh).toBe(true);
    expect(listener).toHaveBeenCalledOnce();
  });

  it("activateWaitingServiceWorker calls the reload callback with reloadPage=true", async () => {
    const reloadAndActivate = vi.fn(async () => {});
    registerSW.mockReturnValue(reloadAndActivate);
    registerServiceWorker();

    await activateWaitingServiceWorker();

    expect(reloadAndActivate).toHaveBeenCalledWith(true);
  });

  it("activateWaitingServiceWorker is a no-op before registration", async () => {
    await expect(activateWaitingServiceWorker()).resolves.toBeUndefined();
  });

  describe("checks for a new version while the app stays open", () => {
    let update: ReturnType<typeof vi.fn>;
    let registration: { update: typeof update; installing: unknown };
    let visibility: DocumentVisibilityState;
    let online: boolean;
    let onNeedRefresh: (() => void) | undefined;

    const comeBack = () => {
      visibility = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    };

    beforeEach(() => {
      vi.useFakeTimers();
      update = vi.fn(async () => {});
      registration = { update, installing: null };
      visibility = "visible";
      online = true;
      vi.spyOn(document, "visibilityState", "get").mockImplementation(
        () => visibility,
      );
      vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
      registerSW.mockImplementation(
        (options: {
          onRegisteredSW?: (url: string, reg: unknown) => void;
          onNeedRefresh?: () => void;
        }) => {
          onNeedRefresh = options.onNeedRefresh;
          options.onRegisteredSW?.("/service-worker.js", registration);
          return vi.fn();
        },
      );
      registerServiceWorker();
    });

    afterEach(() => {
      resetServiceWorkerRegistrationForTests();
      vi.restoreAllMocks();
      vi.useRealTimers();
    });

    it("checks when the app comes back into view", () => {
      vi.advanceTimersByTime(MIN_UPDATE_CHECK_GAP_MS);
      comeBack();
      expect(update).toHaveBeenCalledOnce();
    });

    it("doesn't check again within a few minutes of the last check", () => {
      comeBack();
      vi.advanceTimersByTime(MIN_UPDATE_CHECK_GAP_MS - 1000);
      comeBack();
      expect(update).not.toHaveBeenCalled();
    });

    it("checks every hour while visible, but not while hidden", () => {
      vi.advanceTimersByTime(UPDATE_CHECK_INTERVAL_MS);
      expect(update).toHaveBeenCalledOnce();
      visibility = "hidden";
      vi.advanceTimersByTime(UPDATE_CHECK_INTERVAL_MS);
      expect(update).toHaveBeenCalledOnce();
    });

    it("skips the check offline or when an update is already waiting", () => {
      vi.advanceTimersByTime(MIN_UPDATE_CHECK_GAP_MS);
      online = false;
      comeBack();
      expect(update).not.toHaveBeenCalled();
      online = true;
      onNeedRefresh?.();
      comeBack();
      expect(update).not.toHaveBeenCalled();
    });

    it("ignores a failed check", async () => {
      update.mockRejectedValueOnce(new Error("offline"));
      vi.advanceTimersByTime(MIN_UPDATE_CHECK_GAP_MS);
      comeBack();
      await Promise.resolve();
      expect(update).toHaveBeenCalledOnce();
    });
  });
});
