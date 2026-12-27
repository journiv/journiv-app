import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accessTokenFor } from "../../test/accessToken";
import { bootOffline } from "../../test/bootOffline";
import { resetSessionForTests, sessionStore } from "../../api/auth/session";
import {
  getBootMode,
  initBootMode,
  resetBootModeForTests,
  retryRestore,
} from "./offlineMode";

/**
 * The real offline-restricted precondition: a *previous* page load left the
 * hint in localStorage and this one has no access token yet. `adopt()` is not
 * a substitute -- it also sets the in-memory token, which is the one state
 * that proves the session is live and rules offline-restricted out.
 */
function hintFromAPreviousSession(userId = "user-1") {
  localStorage.setItem(
    "journiv.session-hint.v1",
    JSON.stringify({
      version: 1,
      userId,
      signedInAt: new Date().toISOString(),
    }),
  );
}

describe("offlineMode", () => {
  beforeEach(() => {
    localStorage.clear();
    resetSessionForTests();
    resetBootModeForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("restored -> normal", () => {
    initBootMode("restored");
    expect(getBootMode()).toBe("normal");
  });

  it("unauthenticated -> unauthenticated", () => {
    initBootMode("unauthenticated");
    expect(getBootMode()).toBe("unauthenticated");
  });

  it("offline with a hint -> offline-restricted", async () => {
    // A prior sign-in wrote the hint; a network failure while offline never
    // clears it (docs/features/pwa.md).
    await bootOffline();
    expect(getBootMode()).toBe("offline-restricted");
  });

  it("offline with no hint -> unauthenticated (LoginPage fails closed honestly)", () => {
    initBootMode("offline");
    expect(getBootMode()).toBe("unauthenticated");
  });

  it("asks again only about a session the start got no answer for", async () => {
    const refresh = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ access_token: accessTokenFor("user-1") }),
        ),
    );
    vi.stubGlobal("fetch", refresh);

    initBootMode("unauthenticated");
    expect(await retryRestore()).toBe(false);
    expect(refresh).not.toHaveBeenCalled();

    initBootMode("offline");
    expect(await retryRestore()).toBe(true);
    expect(getBootMode()).toBe("normal");

    // Signed out since: the cookie may now be another tab's.
    sessionStore.clear();
    refresh.mockClear();
    expect(await retryRestore()).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("a later restore success upgrades offline-restricted to normal in place", async () => {
    await bootOffline();
    expect(getBootMode()).toBe("offline-restricted");

    sessionStore.adopt({ accessToken: "b", userId: "user-1" });
    expect(getBootMode()).toBe("normal");
  });

  it("a refresh that landed before initBootMode wins over a stale 'offline'", () => {
    // The LAN case the owner called out: navigator.onLine is false, restore()
    // returns "offline" provisionally and leaves the refresh running, and the
    // server answers while main.tsx is still awaiting hydrateOfflineCache().
    // The token is set before anything has subscribed, so the notify() that
    // would have corrected the mode is already gone -- trusting the stale
    // result would strand an authenticated session behind OfflineBar.
    sessionStore.adopt({ accessToken: "live", userId: "user-1" });
    initBootMode("offline");
    expect(getBootMode()).toBe("normal");
  });

  it("another tab's sign-in never opens this tab's offline content", async () => {
    // As above, but the server answers with the other tab's account. That
    // signs this tab out before anything subscribed, and leaves their hint.
    hintFromAPreviousSession("user-a");
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        Response.json({ access_token: accessTokenFor("user-b") }),
      ),
    );
    const restoreResult = await sessionStore.restore();
    expect(restoreResult).toBe("offline");
    hintFromAPreviousSession("user-b");
    await vi.waitFor(() => expect(sessionStore.getUserId()).toBeUndefined());

    initBootMode(restoreResult);

    expect(sessionStore.readHint()?.userId).toBe("user-b");
    expect(getBootMode()).toBe("unauthenticated");
    expect(await retryRestore()).toBe(false);
    expect(getBootMode()).toBe("unauthenticated");
  });

  it("a start that was already told 'signed out' never asks again", async () => {
    // Someone else may sign in on another tab, which replaces the cookie.
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    const refresh = vi.fn(async () => new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", refresh);
    const restoreResult = await sessionStore.restore();
    expect(restoreResult).toBe("offline");
    await vi.waitFor(() => expect(sessionStore.wasSignedOut()).toBe(true));

    initBootMode(restoreResult);
    refresh.mockClear();
    window.dispatchEvent(new Event("online"));

    expect(await retryRestore()).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("a later definite 401 moves offline-restricted to unauthenticated", async () => {
    await bootOffline();
    expect(getBootMode()).toBe("offline-restricted");

    sessionStore.clear();
    expect(getBootMode()).toBe("unauthenticated");
  });

  it.each([
    ["an online event", () => window.dispatchEvent(new Event("online"))],
    [
      "coming back to the app",
      () => document.dispatchEvent(new Event("visibilitychange")),
    ],
  ])("%s retries only for a tab showing offline content", async (_, happen) => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetchMock);

    // A signed-out tab must not be signed in by the shared cookie.
    initBootMode("unauthenticated");
    happen();
    expect(fetchMock).not.toHaveBeenCalled();

    resetBootModeForTests();
    await bootOffline();
    happen();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  });

  describe("an online event with a sign-out still pending", () => {
    const PENDING = "journiv.logout-pending.v1";
    const stubServer = (logout: () => Response) => {
      const paths: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          paths.push(url.split("/").at(-1) ?? "");
          return url.endsWith("/logout")
            ? logout()
            : new Response(null, { status: 401 });
        }),
      );
      return paths;
    };

    it("finishes the sign-out and does not refresh a signed-out tab", async () => {
      localStorage.setItem(PENDING, "1");
      const paths = stubServer(() => Response.json({ message: "ok" }));
      initBootMode("unauthenticated");

      window.dispatchEvent(new Event("online"));

      await vi.waitFor(() => expect(localStorage.getItem(PENDING)).toBeNull());
      expect(paths).toEqual(["logout"]);
    });

    it("finishes it before a tab showing offline content refreshes", async () => {
      await bootOffline();
      localStorage.setItem(PENDING, "1");
      const paths = stubServer(() => Response.json({ message: "ok" }));

      window.dispatchEvent(new Event("online"));

      await vi.waitFor(() => expect(getBootMode()).toBe("unauthenticated"));
      expect(paths).toEqual(["logout", "refresh"]);
    });

    it("never refreshes while the sign-out keeps failing", async () => {
      await bootOffline();
      localStorage.setItem(PENDING, "1");
      const paths = stubServer(() => new Response(null, { status: 503 }));

      window.dispatchEvent(new Event("online"));
      await vi.waitFor(() => expect(paths).toEqual(["logout"]));
      await new Promise((resolve) => setTimeout(resolve));

      expect(paths).toEqual(["logout"]);
      expect(localStorage.getItem(PENDING)).not.toBeNull();
    });
  });
});
