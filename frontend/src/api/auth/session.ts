import {
  clearSessionInApp,
  type RefreshAnswer,
  refreshInApp,
} from "../../platform/authBridge";
import { isNativeApp } from "../../platform/env";
import { appVersionHeaders, requestCredentials } from "../../platform/request";
import { apiBaseUrl } from "../client/baseUrl";

/**
 * The durable session model (docs/features/authentication.md):
 *
 * - The access token (15 min) lives only in a module-level variable. It is
 *   never written to any storage, so it dies with the page.
 * - The refresh token (7 days) lives only in the `journiv_refresh` HttpOnly
 *   cookie the backend sets; this page can never read it.
 * - `hint` is a non-credential breadcrumb in localStorage that lets the app
 *   boot into the shell (or offline-restricted mode) without flashing
 *   /login while the cookie-based restore is in flight.
 *
 * In the mobile app the refresh token (90 days) is in the phone's secure
 * storage instead of a cookie, equally out of this page's reach
 * (docs/features/mobile-app.md). The rest is the same.
 */
export type SessionHint = { version: 1; userId: string; signedInAt: string };

export type RestoreResult =
  | "restored"
  | "unauthenticated"
  | "offline"
  | "superseded";

type SessionListener = (accessToken: string | null) => void;

const HINT_KEY = "journiv.session-hint.v1";
const TOMBSTONE_KEY = "journiv.logout-pending.v1";
/** The account that last signed in, in any tab, or "" after a sign-out. A
 *  rejected refresh leaves it alone, so beginReplacement() can tell the two
 *  apart. */
const LAST_ACCOUNT_KEY = "journiv.last-account.v1";
/** Superseded by the in-memory token + HttpOnly cookie model; dropped on
 *  first load so a tab left open from before this change can't keep a
 *  stale refresh token sitting in sessionStorage. */
const LEGACY_SESSION_KEY = "journiv.session.v1";
const RESTORE_TIMEOUT_MS = 5000;

let accessToken: string | null = null;
/** Whose session this tab shows. The refresh cookie and the hint are shared by
 *  every tab, so another tab's sign-in can change them; this never follows. */
let tabUserId: string | undefined;
let sessionGeneration = 0;
/** The server ended this session; the user didn't sign out. */
let endedByServer = false;
/** This tab was signed out since the page loaded, whatever the reason. */
let signedOut = false;
const listeners = new Set<SessionListener>();

function notify() {
  for (const listener of listeners) listener(accessToken);
}

try {
  sessionStorage.removeItem(LEGACY_SESSION_KEY);
} catch {
  // Private browsing / storage disabled — nothing to clean up.
}

function readHint(): SessionHint | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(HINT_KEY) ?? "null");
    if (!value || typeof value !== "object") return null;
    const hint = value as SessionHint;
    return hint.version === 1 &&
      typeof hint.userId === "string" &&
      hint.userId.length > 0 &&
      typeof hint.signedInAt === "string"
      ? hint
      : null;
  } catch {
    return null;
  }
}

function writeHint(hint: SessionHint) {
  try {
    localStorage.setItem(HINT_KEY, JSON.stringify(hint));
  } catch {
    // Best-effort: losing the hint only costs a flash of /login on next boot.
  }
}

function clearHint() {
  try {
    localStorage.removeItem(HINT_KEY);
  } catch {
    // Best-effort.
  }
}

function hasTombstone(): boolean {
  try {
    return localStorage.getItem(TOMBSTONE_KEY) !== null;
  } catch {
    return false;
  }
}

function writeTombstone() {
  try {
    localStorage.setItem(TOMBSTONE_KEY, "1");
  } catch {
    // Best-effort: worst case a later offline logout can't be retried.
  }
}

function clearTombstone() {
  try {
    localStorage.removeItem(TOMBSTONE_KEY);
  } catch {
    // Best-effort.
  }
}

/** Whose token this is, or undefined if it can't be read. Only the server
 *  verifies tokens; this just tells accounts apart. */
function readTokenUserId(token: string): string | undefined {
  try {
    const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(atob(payload)) as { sub?: unknown } | null;
    return typeof claims?.sub === "string" && claims.sub
      ? claims.sub
      : undefined;
  } catch {
    return undefined;
  }
}

/** Without storage, only this tab's own sign-ins and sign-outs are seen. */
let localLastAccount: string | undefined;

function readStoredLastAccount(): string | undefined {
  try {
    return localStorage.getItem(LAST_ACCOUNT_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function readLastAccount(): string | undefined {
  return readStoredLastAccount() ?? localLastAccount;
}

function writeLastAccount(userId: string) {
  localLastAccount = userId;
  try {
    // Removed first: if storage is full, the write fails but would keep the
    // old value, such as an earlier sign-out.
    localStorage.removeItem(LAST_ACCOUNT_KEY);
    localStorage.setItem(LAST_ACCOUNT_KEY, userId);
  } catch {
    // Best-effort, see localLastAccount.
  }
}

let logoutsInFlight: Promise<unknown> = Promise.resolve();
let logoutAbort = new AbortController();

/** The endpoint tolerates no credentials at all (1-B6), so this costs nothing
 *  to attempt and nothing to lose if it fails. */
function sendLogout(headers: Record<string, string> = {}): Promise<void> {
  const send = async () => {
    try {
      if (isNativeApp()) {
        await clearSessionInApp();
        clearTombstone();
        return;
      }
      const response = await fetch(`${apiBaseUrl()}/api/v1/auth/logout`, {
        method: "POST",
        credentials: requestCredentials(),
        headers: { ...appVersionHeaders(), ...headers },
        signal: logoutAbort.signal,
      });
      if (response.ok) clearTombstone();
    } catch {
      // Leave the tombstone for the next launch or `online` event to retry.
    }
  };
  const request = send();
  logoutsInFlight = Promise.all([logoutsInFlight, request]);
  return request;
}

/** Wait for this before signing in: the answer to a logout deletes the shared
 *  cookie, so one that arrives late would delete the new session's. A logout
 *  that takes too long is dropped, as signing in replaces the cookie anyway. */
export async function settleLogouts(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    logoutsInFlight,
    new Promise((resolve) => {
      timer = setTimeout(resolve, RESTORE_TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer);
  logoutAbort.abort();
  logoutAbort = new AbortController();
}

/** Finishes a sign-out that could not reach the server. False if it is still
 *  pending: the cookie still works then, so it must not be used to refresh. */
export async function finishPendingLogout(): Promise<boolean> {
  if (hasTombstone()) await sendLogout();
  return !hasTombstone();
}

type OfflineCachePurge = (userId: string | undefined) => void | Promise<void>;
let offlineCachePurge: OfflineCachePurge | undefined;
let purgeInFlight: void | Promise<void>;
/** Long enough for any phone; a storage that never answers must not keep
 *  someone from signing out. */
const PURGE_TIMEOUT_MS = 2000;
/** main.tsx registers the offline query-cache purge here so session.ts does
 *  not need to depend on the offline cache module (src/app/offline/). */
export function registerOfflineCachePurge(purge: OfflineCachePurge) {
  offlineCachePurge = purge;
}

let offlineCacheSubscribe: ((userId: string) => void) | undefined;
/** main.tsx registers the offline query-cache (re)subscription here, called
 *  from adopt(). Boot only knows the hint's userId, if any; a fresh sign-in
 *  (login/signup/OIDC) happens with no hint yet, so without this the
 *  subscription main.tsx started at boot never learns the userId and no
 *  query is ever persisted for that session. */
export function registerOfflineCacheSubscribe(
  subscribe: (userId: string) => void,
) {
  offlineCacheSubscribe = subscribe;
}

let refreshInFlight: Promise<RestoreResult> | undefined;

/**
 * Single-flight refresh: a background boot attempt, an `online` retry, and
 * a runtime 401 retry all resolve to the same in-flight request instead of
 * racing each other against `/auth/refresh`.
 */
export function attemptRefresh(): Promise<RestoreResult> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = performRefresh().finally(() => {
    refreshInFlight = undefined;
  });
  return refreshInFlight;
}

async function refreshWithCookie(): Promise<RefreshAnswer> {
  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl()}/api/v1/auth/refresh`, {
      method: "POST",
      credentials: requestCredentials(),
      headers: appVersionHeaders(),
      signal: AbortSignal.timeout(RESTORE_TIMEOUT_MS),
    });
  } catch {
    // Network error or timeout: the server's reachability is unknown, not
    // "no" — never clear the hint here (docs/architecture/frontend.md,
    // src/api/client/errors.ts).
    return "offline";
  }

  if (response.status === 401 || response.status === 403)
    return "unauthenticated";
  if (!response.ok) return "offline";

  try {
    const body = (await response.json()) as { access_token?: string };
    return body.access_token ? { accessToken: body.access_token } : "offline";
  } catch {
    return "offline";
  }
}

async function performRefresh(): Promise<RestoreResult> {
  const generation = sessionGeneration;
  const answer = isNativeApp()
    ? await refreshInApp(RESTORE_TIMEOUT_MS)
    : await refreshWithCookie();
  if (generation !== sessionGeneration) return "superseded";
  if (answer === "unauthenticated") {
    endedByServer = tabUserId !== undefined;
    clear();
    return "unauthenticated";
  }
  if (answer === "offline") return "offline";
  const userId = readTokenUserId(answer.accessToken);
  if (!userId) return "offline";

  // Another tab signed in as someone else, which replaced the shared cookie.
  // This tab still shows its own user's content, so it is signed out.
  if (tabUserId !== undefined && tabUserId !== userId) {
    clear();
    if (isNativeApp()) {
      // The app has no tabs: an abandoned sign-in finished last and replaced
      // the stored session. The next launch must not restore it.
      writeTombstone();
      void sendLogout();
    }
    return "unauthenticated";
  }

  accessToken = answer.accessToken;
  if (tabUserId === undefined) {
    // The session outlived the hint, which a browser or phone may clear with the
    // rest of the page's storage. Without it, the next start without a
    // connection would ask for a sign-in, and nothing would be kept to read.
    tabUserId = userId;
    writeHint({ version: 1, userId, signedInAt: new Date().toISOString() });
    offlineCacheSubscribe?.(userId);
  }
  notify();
  return "restored";
}

async function restore(): Promise<RestoreResult> {
  if (hasTombstone()) {
    void sendLogout();
    return "unauthenticated";
  }
  // The app shows this user's cached content before the refresh answers.
  tabUserId ??= readHint()?.userId;
  if (navigator.onLine) return attemptRefresh();
  // Kick off the request but do not block first render on it; a later
  // resolution still runs (single-flight) and upgrades the session in
  // place via the listener notification in performRefresh().
  void attemptRefresh();
  return "offline";
}

function adopt({
  accessToken: token,
  userId,
}: {
  accessToken: string;
  userId: string;
}) {
  sessionGeneration += 1;
  endedByServer = false;
  signedOut = false;
  accessToken = token;
  tabUserId = userId;
  writeHint({ version: 1, userId, signedInAt: new Date().toISOString() });
  clearTombstone();
  writeLastAccount(userId);
  offlineCacheSubscribe?.(userId);
  notify();
}

/**
 * For a request that returns a new session for the signed-in user (a password
 * change). Call it before sending; pass the response to the returned function.
 * If the user signed out or another account signed in meanwhile, in this tab
 * or another, the new session is not adopted. The browser has already stored
 * its refresh cookie by then, so that is deleted too: the next launch must
 * never restore an account that is no longer signed in.
 *
 * A refresh rejected meanwhile is not a sign-out: the password change itself
 * revoked the old cookie, and the new session replaces it.
 */
function beginReplacement() {
  const startedBy = tabUserId ?? readHint()?.userId ?? readLastAccount();
  const wasRecorded = readStoredLastAccount() !== undefined;
  return (next: { accessToken: string; userId: string }): boolean => {
    // Unknown for a session restored from before this was recorded
    const lastAccount = readLastAccount() ?? next.userId;
    // Another tab's sign-in or sign-out that found storage full
    const recordLost = wasRecorded && readStoredLastAccount() === undefined;
    if (
      !recordLost &&
      lastAccount === next.userId &&
      (startedBy ?? next.userId) === next.userId
    ) {
      adopt(next);
      return true;
    }
    writeTombstone();
    void sendLogout();
    return false;
  };
}

function clear() {
  const userId = tabUserId;
  signedOut = true;
  sessionGeneration += 1;
  accessToken = null;
  // A hint for someone else belongs to the tab that signed them in
  if (readHint()?.userId === userId) clearHint();
  purgeInFlight = offlineCachePurge?.(userId);
  tabUserId = undefined;
  notify();
}

/** Test-only: session.ts holds module-level singletons (the in-memory token,
 *  the single-flight refresh, subscribers) that must not leak between tests. */
export function resetSessionForTests() {
  sessionGeneration += 1;
  accessToken = null;
  tabUserId = undefined;
  endedByServer = false;
  signedOut = false;
  localLastAccount = undefined;
  refreshInFlight = undefined;
  logoutsInFlight = Promise.resolve();
  offlineCachePurge = undefined;
  purgeInFlight = undefined;
  offlineCacheSubscribe = undefined;
  listeners.clear();
}

/** `LoginResponse.user` is typed as a loose dict server-side (shared with the
 *  /legacy/ Flutter client), so callers narrow `id` here rather than casting
 *  at every call site. */
export function userIdFromAuthResponse(user: {
  [key: string]: unknown;
}): string {
  const id = user.id;
  if (typeof id !== "string" || !id) {
    throw new Error("Auth response is missing a user id");
  }
  return id;
}

export const sessionStore = {
  getAccessToken: (): string | null => accessToken,
  getUserId: (): string | undefined => tabUserId,
  /** Who used this device last, also after a restart. Nobody once they signed
   *  out themselves. */
  getLastAccount: (): string | undefined => readLastAccount() || undefined,
  /** True on the sign-in page when the session expired or was revoked. */
  wasEndedByServer: (): boolean => endedByServer,
  wasSignedOut: (): boolean => signedOut,
  readHint,
  adopt,
  beginReplacement,
  restore,
  clear,
  subscribe: (listener: SessionListener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

/**
 * Logs out through the API, tombstone first (docs/features/authentication.md,
 * "Logging out when the cookie cannot be deleted"). Every sign-out path in
 * the app must go through this so the tombstone and cache purge can never be
 * forgotten by a call site that just did `sessionStore.clear()`.
 *
 * Resolves once the offline cache is deleted: callers load another page next,
 * and a page that goes away drops the deletes it had not finished.
 */
export async function signOut(): Promise<void> {
  const token = accessToken;
  endedByServer = false;
  writeTombstone();
  writeLastAccount("");
  clear();
  // Signing out deletes the shared cookie, so no one stays signed in
  clearHint();
  await Promise.all([
    sendLogout(token ? { Authorization: `Bearer ${token}` } : {}),
    Promise.race([
      purgeInFlight,
      new Promise((resolve) => setTimeout(resolve, PURGE_TIMEOUT_MS)),
    ]),
  ]);
}

/**
 * Removes what this device remembers about who was signed in, before the app
 * connects to another server: account ids from one server mean nothing on
 * another. Unsaved drafts stay, stored under the account they belong to.
 */
export async function forgetAccounts(): Promise<void> {
  try {
    // Out of reach once the app talks to the other server.
    await clearSessionInApp();
  } catch {
    // Stored under its own server's address, so never sent to another one.
  }
  clear();
  clearHint();
  // The next start deletes any session left on this phone for the server it
  // then uses: one whose sign-out failed earlier must not be restored.
  writeTombstone();
  localLastAccount = undefined;
  try {
    localStorage.removeItem(LAST_ACCOUNT_KEY);
  } catch {
    // Best-effort.
  }
}
