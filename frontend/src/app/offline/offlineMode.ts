import { useEffect, useState } from "react";
import type { RestoreResult } from "../../api/auth/session";
import {
  attemptRefresh,
  finishPendingLogout,
  sessionStore,
} from "../../api/auth/session";

/**
 * The app's boot-resolved mode (docs/features/pwa.md). Derived once from
 * `sessionStore.restore()`'s result and the session hint, then kept in sync
 * as the session resolves further -- never re-derived from
 * `navigator.onLine`.
 *
 * | restore() | mode |
 * | --- | --- |
 * | "restored" | normal |
 * | "unauthenticated" | unauthenticated |
 * | "offline" + a user | offline-restricted |
 * | "offline", no user | unauthenticated (LoginPage already fails closed
 * |                      honestly when instanceConfig can't load offline) |
 */
export type BootMode = "normal" | "unauthenticated" | "offline-restricted";

let currentMode: BootMode = "unauthenticated";
const listeners = new Set<(mode: BootMode) => void>();

function setBootMode(mode: BootMode) {
  if (mode === currentMode) return;
  currentMode = mode;
  for (const listener of listeners) listener(mode);
}

export function getBootMode(): BootMode {
  return currentMode;
}

export function subscribeBootMode(listener: (mode: BootMode) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function deriveInitialBootMode(
  restoreResult: RestoreResult,
  hasUser: boolean,
): BootMode {
  if (restoreResult === "restored") return "normal";
  if (restoreResult === "unauthenticated") return "unauthenticated";
  return hasUser ? "offline-restricted" : "unauthenticated";
}

let syncStarted = false;
let stopOnlineRetry: (() => void) | undefined;

/**
 * Call once from main.tsx after the first `restore()` settles. Sets the
 * initial mode and then keeps it current as the session resolves further:
 * a background `attemptRefresh()` succeeding upgrades an offline-restricted
 * boot to normal in place, no reload (docs/features/pwa.md); a definite
 * 401/403, or an explicit sign-out, moves to unauthenticated the same way.
 */
export function initBootMode(restoreResult: RestoreResult) {
  // A live access token outranks restoreResult. When navigator.onLine is
  // false, restore() returns "offline" *provisionally* and leaves the refresh
  // running; on a LAN-reachable server that request can land while main.tsx
  // is still awaiting hydrateOfflineCache(). The token is then already set by
  // the time this runs, and trusting the stale "offline" would strand a fully
  // authenticated session behind OfflineBar for the rest of its life -- the
  // notify() that would have corrected it fired before anything subscribed.
  setBootMode(
    sessionStore.getAccessToken()
      ? "normal"
      : // The tab's own user, not the hint: a refresh that landed meanwhile may
        // have signed this tab out, and the hint can be another tab's.
        deriveInitialBootMode(
          restoreResult,
          sessionStore.getUserId() !== undefined,
        ),
  );
  if (syncStarted) return;
  syncStarted = true;
  sessionStore.subscribe((accessToken) => {
    setBootMode(accessToken ? "normal" : "unauthenticated");
  });
  // The retry an `online` event triggers (docs/features/pwa.md,
  // useOnlineStatus.ts) -- opportunistic only. attemptRefresh() is
  // single-flight, so this can never race the boot attempt or a runtime 401
  // retry already in progress. A signed-out tab never retries: the shared
  // cookie could belong to an account that another tab signed in. A sign-out
  // made offline is finished first, so a refresh can never undo it.
  if (typeof window !== "undefined") {
    const onOnline = async () => {
      if (!(await finishPendingLogout())) return;
      if (currentMode === "offline-restricted") void attemptRefresh();
    };
    // Coming back to the app or tab: the server may be reachable again without
    // an `online` event, for example after turning on a VPN.
    const onReturn = () => {
      if (document.visibilityState === "visible") void onOnline();
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onReturn);
    stopOnlineRetry = () => {
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }
}

export function useBootMode(): BootMode {
  const [mode, setMode] = useState(getBootMode);
  useEffect(() => subscribeBootMode(setMode), []);
  return mode;
}

export function resetBootModeForTests() {
  currentMode = "unauthenticated";
  syncStarted = false;
  stopOnlineRetry?.();
  stopOnlineRetry = undefined;
  listeners.clear();
}
