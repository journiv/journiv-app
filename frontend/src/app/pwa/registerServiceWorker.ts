import { registerSW } from "virtual:pwa-register";

/**
 * Thin wrapper around vite-plugin-pwa's vanilla `virtual:pwa-register`,
 * called once from main.tsx after retireRootFlutterWorker() resolves and
 * after first render -- a registration racing the boot session restore
 * would slow down the launch the user sees.
 *
 * `usePwaUpdate.ts` (the update-bar UI) reads this module's state instead of
 * vite-plugin-pwa's React `useRegisterSW` hook, so there is exactly one
 * registration: calling both would register the worker twice.
 */

type UpdateListener = () => void;

const listeners = new Set<UpdateListener>();
let needRefresh = false;
let offlineReady = false;
let reloadAndActivate: ((reloadPage?: boolean) => Promise<void>) | undefined;
let registered = false;
let stopWatching: (() => void) | undefined;

/**
 * The browser only looks for a new worker when a page loads, so a tab or
 * installed app left open would keep running the old app against an
 * upgraded server. Check hourly while visible, and when the app comes back
 * into view. A found update still waits for the user (registerType: "prompt").
 */
export const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
/** Switching tabs back and forth shouldn't refetch the worker each time. */
export const MIN_UPDATE_CHECK_GAP_MS = 5 * 60 * 1000;

function watchForUpdates(registration: ServiceWorkerRegistration) {
  let lastCheck = Date.now();
  const check = () => {
    if (document.visibilityState !== "visible") return;
    if (needRefresh || registration.installing || !navigator.onLine) return;
    if (Date.now() - lastCheck < MIN_UPDATE_CHECK_GAP_MS) return;
    lastCheck = Date.now();
    // Offline or a server restart: try again at the next check.
    registration.update().catch(() => {});
  };
  const timer = setInterval(check, UPDATE_CHECK_INTERVAL_MS);
  document.addEventListener("visibilitychange", check);
  stopWatching = () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", check);
  };
}

function notify() {
  for (const listener of listeners) listener();
}

export function registerServiceWorker() {
  if (registered) return;
  registered = true;
  if (!("serviceWorker" in navigator)) return;

  reloadAndActivate = registerSW({
    immediate: true,
    onNeedRefresh() {
      needRefresh = true;
      notify();
    },
    onRegisteredSW(_swUrl, registration) {
      if (registration) watchForUpdates(registration);
    },
    onOfflineReady() {
      offlineReady = true;
      notify();
    },
  });
}

export function getUpdateState() {
  return { needRefresh, offlineReady };
}

export function subscribeToUpdateState(listener: UpdateListener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Never call this without explicit user confirmation -- see usePwaUpdate.ts. */
export async function activateWaitingServiceWorker(): Promise<void> {
  if (!reloadAndActivate) return;
  await reloadAndActivate(true);
}

export function resetServiceWorkerRegistrationForTests() {
  stopWatching?.();
  stopWatching = undefined;
  registered = false;
  needRefresh = false;
  offlineReady = false;
  reloadAndActivate = undefined;
  listeners.clear();
}
