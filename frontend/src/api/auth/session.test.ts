import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  attemptRefresh,
  registerOfflineCachePurge,
  registerOfflineCacheSubscribe,
  resetSessionForTests,
  sessionStore,
  signOut,
} from "./session";

function stubOnline(online: boolean) {
  vi.stubGlobal("navigator", { ...navigator, onLine: online });
}

describe("sessionStore", () => {
  beforeEach(() => {
    localStorage.clear();
    resetSessionForTests();
    vi.stubEnv("VITE_API_BASE_URL", "https://journiv.test");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("adopt() sets the in-memory token and a credential-free hint", () => {
    sessionStore.adopt({ accessToken: "access-1", userId: "user-1" });
    expect(sessionStore.getAccessToken()).toBe("access-1");
    const hint = sessionStore.readHint();
    expect(hint?.userId).toBe("user-1");
    expect(hint?.version).toBe(1);
    // No credential anywhere in storage.
    expect(localStorage.getItem("journiv.session-hint.v1")).not.toContain(
      "access-1",
    );
  });

  it("never writes a token to localStorage or sessionStorage", () => {
    sessionStore.adopt({ accessToken: "super-secret-token", userId: "u1" });
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      expect(localStorage.getItem(key ?? "")).not.toContain(
        "super-secret-token",
      );
    }
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const key = sessionStorage.key(i);
      expect(sessionStorage.getItem(key ?? "")).not.toContain(
        "super-secret-token",
      );
    }
  });

  it("clear() drops the token and the hint", () => {
    sessionStore.adopt({ accessToken: "access-1", userId: "user-1" });
    sessionStore.clear();
    expect(sessionStore.getAccessToken()).toBeNull();
    expect(sessionStore.readHint()).toBeNull();
  });

  it("clear() tears down and purges the signed-in user's offline cache", () => {
    const purge = vi.fn();
    registerOfflineCachePurge(purge);
    sessionStore.adopt({ accessToken: "access-1", userId: "user-1" });

    sessionStore.clear();

    expect(purge).toHaveBeenCalledWith("user-1");
  });

  it("clear() purges the adopted user when writing the hint failed", () => {
    const purge = vi.fn();
    registerOfflineCachePurge(purge);
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("Storage unavailable", "QuotaExceededError");
    });

    sessionStore.adopt({ accessToken: "access-1", userId: "user-1" });
    expect(sessionStore.readHint()).toBeNull();
    sessionStore.clear();

    expect(purge).toHaveBeenCalledWith("user-1");
  });

  it("restore() succeeds against a reachable server", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ access_token: "new-access" })),
    );
    stubOnline(true);

    const result = await sessionStore.restore();

    expect(result).toBe("restored");
    expect(sessionStore.getAccessToken()).toBe("new-access");
  });

  it("restore() clears the hint on a definite 401", async () => {
    sessionStore.adopt({ accessToken: "stale", userId: "user-1" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 401 })),
    );
    stubOnline(true);

    const result = await sessionStore.restore();

    expect(result).toBe("unauthenticated");
    expect(sessionStore.getAccessToken()).toBeNull();
    expect(sessionStore.readHint()).toBeNull();
  });

  it("restore() preserves the hint and reports offline on a network failure", async () => {
    sessionStore.adopt({ accessToken: "stale", userId: "user-1" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    stubOnline(true);

    const result = await sessionStore.restore();

    expect(result).toBe("offline");
    expect(sessionStore.readHint()).not.toBeNull();
  });

  it("restore() with navigator.onLine false resolves offline immediately but still issues the request, upgrading in place on success", async () => {
    sessionStore.adopt({ accessToken: "stale", userId: "user-1" });
    let resolveFetch: (value: Response) => void = () => {};
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    stubOnline(false);

    const resultPromise = sessionStore.restore();
    // Resolves without waiting for the network at all.
    expect(
      await Promise.race([resultPromise, Promise.resolve("pending")]),
    ).toBe("offline");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveFetch(Response.json({ access_token: "renewed" }));
    await vi.waitFor(() => {
      expect(sessionStore.getAccessToken()).toBe("renewed");
    });
  });

  it("restore() returns unauthenticated with no network request while the logout tombstone exists", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) =>
      Response.json({}),
    );
    vi.stubGlobal("fetch", fetchMock);
    localStorage.setItem("journiv.logout-pending.v1", "1");

    const result = await sessionStore.restore();

    expect(result).toBe("unauthenticated");
    // The one fetch that does happen is the best-effort logout retry, not a
    // refresh attempt.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain("/auth/logout");
  });

  it("attemptRefresh() is single-flight: concurrent callers issue one request", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        await Promise.resolve();
        return Response.json({ access_token: "shared-refresh" });
      }),
    );

    const [a, b] = await Promise.all([attemptRefresh(), attemptRefresh()]);

    expect(calls).toBe(1);
    expect(a).toBe("restored");
    expect(b).toBe("restored");
  });

  it("does not restore a session when logout completes during refresh", async () => {
    sessionStore.adopt({ accessToken: "old-access", userId: "old-user" });
    let resolveRefresh: (response: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn((request: RequestInfo | URL) => {
        const url = request.toString();
        if (url.endsWith("/api/v1/auth/refresh")) {
          return new Promise<Response>((resolve) => {
            resolveRefresh = resolve;
          });
        }
        return Promise.resolve(Response.json({ message: "ok" }));
      }),
    );

    const refresh = attemptRefresh();
    await signOut();
    resolveRefresh(Response.json({ access_token: "stale-access" }));

    expect(await refresh).toBe("superseded");
    expect(sessionStore.getAccessToken()).toBeNull();
  });

  it("does not clear a newly adopted account when an older refresh is rejected", async () => {
    sessionStore.adopt({ accessToken: "old-access", userId: "old-user" });
    let resolveRefresh: (response: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveRefresh = resolve;
          }),
      ),
    );

    const refresh = attemptRefresh();
    sessionStore.adopt({ accessToken: "new-access", userId: "new-user" });
    resolveRefresh(new Response(null, { status: 401 }));

    expect(await refresh).toBe("superseded");
    expect(sessionStore.getAccessToken()).toBe("new-access");
    expect(sessionStore.readHint()?.userId).toBe("new-user");
  });

  it("beginReplacement() adopts the new session when nothing changed", () => {
    sessionStore.adopt({ accessToken: "old", userId: "user-1" });
    const replace = sessionStore.beginReplacement();

    expect(replace({ accessToken: "new", userId: "user-1" })).toBe(true);
    expect(sessionStore.getAccessToken()).toBe("new");
  });

  it("beginReplacement() does not undo a sign-out, and deletes the late cookie", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL) =>
      Response.json({ message: "ok" }),
    );
    vi.stubGlobal("fetch", fetchMock);
    sessionStore.adopt({ accessToken: "old", userId: "user-1" });
    const replace = sessionStore.beginReplacement();
    await signOut();
    fetchMock.mockClear();

    expect(replace({ accessToken: "new", userId: "user-1" })).toBe(false);

    expect(sessionStore.getAccessToken()).toBeNull();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://journiv.test/api/v1/auth/logout",
    );
    await vi.waitFor(() =>
      expect(localStorage.getItem("journiv.logout-pending.v1")).toBeNull(),
    );
  });

  it("beginReplacement() keeps an account that signed in meanwhile", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    sessionStore.adopt({ accessToken: "a", userId: "user-a" });
    const replace = sessionStore.beginReplacement();
    sessionStore.adopt({ accessToken: "b", userId: "user-b" });

    expect(replace({ accessToken: "a2", userId: "user-a" })).toBe(false);

    expect(sessionStore.getAccessToken()).toBe("b");
    expect(sessionStore.readHint()?.userId).toBe("user-b");
    // Until the cookie is deleted, the next launch must not restore user-a.
    expect(localStorage.getItem("journiv.logout-pending.v1")).not.toBeNull();
  });

  it("beginReplacement() adopts after a refresh was rejected meanwhile", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 401 })),
    );
    sessionStore.adopt({ accessToken: "old", userId: "user-1" });
    const replace = sessionStore.beginReplacement();
    // The password change revoked the old cookie before its response arrived.
    expect(await attemptRefresh()).toBe("unauthenticated");

    expect(replace({ accessToken: "new", userId: "user-1" })).toBe(true);
    expect(sessionStore.getAccessToken()).toBe("new");
  });

  it("beginReplacement() respects a sign-out that follows a rejected refresh", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 401 })),
    );
    sessionStore.adopt({ accessToken: "old", userId: "user-1" });
    const replace = sessionStore.beginReplacement();
    await attemptRefresh();
    await signOut();

    expect(replace({ accessToken: "new", userId: "user-1" })).toBe(false);
    expect(sessionStore.getAccessToken()).toBeNull();
  });

  it("beginReplacement() respects another tab's sign-out before a rejected refresh", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 401 })),
    );
    sessionStore.adopt({ accessToken: "old", userId: "user-1" });
    const replace = sessionStore.beginReplacement();
    // What the other tab's signOut() leaves in the shared storage.
    localStorage.removeItem("journiv.session-hint.v1");
    localStorage.setItem("journiv.last-account.v1", "");
    await attemptRefresh();

    expect(replace({ accessToken: "new", userId: "user-1" })).toBe(false);
    expect(sessionStore.getAccessToken()).toBeNull();
  });

  it("beginReplacement() adopts after another tab's same-user sign-in and a rejected refresh", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 401 })),
    );
    sessionStore.adopt({ accessToken: "old", userId: "user-1" });
    const replace = sessionStore.beginReplacement();
    // The other tab signed out, then in again as the same user.
    localStorage.setItem("journiv.last-account.v1", "");
    localStorage.setItem("journiv.last-account.v1", "user-1");
    await attemptRefresh();

    expect(replace({ accessToken: "new", userId: "user-1" })).toBe(true);
    expect(sessionStore.getAccessToken()).toBe("new");
  });

  it("beginReplacement() works for a session restored from before accounts were recorded", () => {
    sessionStore.adopt({ accessToken: "old", userId: "user-1" });
    const hint = localStorage.getItem("journiv.session-hint.v1") ?? "";
    resetSessionForTests();
    localStorage.clear();
    localStorage.setItem("journiv.session-hint.v1", hint);

    const replace = sessionStore.beginReplacement();

    expect(replace({ accessToken: "new", userId: "user-1" })).toBe(true);
  });

  it("beginReplacement() ignores an old sign-out when storage was full at sign-in", () => {
    localStorage.setItem("journiv.last-account.v1", "");
    const storage = localStorage;
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.getItem(key),
      removeItem: (key: string) => storage.removeItem(key),
      setItem: () => {
        throw new DOMException("full", "QuotaExceededError");
      },
    });
    sessionStore.adopt({ accessToken: "old", userId: "user-1" });
    expect(sessionStore.readHint()).toBeNull();

    const replace = sessionStore.beginReplacement();

    expect(replace({ accessToken: "new", userId: "user-1" })).toBe(true);
    expect(sessionStore.getAccessToken()).toBe("new");
  });

  it("beginReplacement() never adopts another account's session", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ message: "ok" })),
    );
    sessionStore.adopt({ accessToken: "a", userId: "user-a" });
    const replace = sessionStore.beginReplacement();

    expect(replace({ accessToken: "b", userId: "user-b" })).toBe(false);
    expect(sessionStore.getAccessToken()).toBe("a");
  });

  it("beginReplacement() notices a sign-out in another tab", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ message: "ok" })),
    );
    sessionStore.adopt({ accessToken: "old", userId: "user-1" });
    const replace = sessionStore.beginReplacement();
    localStorage.removeItem("journiv.session-hint.v1");
    localStorage.setItem("journiv.last-account.v1", "");

    expect(replace({ accessToken: "new", userId: "user-1" })).toBe(false);
    expect(sessionStore.getAccessToken()).toBe("old");
  });

  it("signOut() writes the tombstone before the network call and removes it on success", async () => {
    sessionStore.adopt({ accessToken: "access-1", userId: "user-1" });
    let tombstonePresentDuringCall = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        tombstonePresentDuringCall =
          localStorage.getItem("journiv.logout-pending.v1") !== null;
        return Response.json({ message: "ok" });
      }),
    );

    await signOut();

    expect(tombstonePresentDuringCall).toBe(true);
    expect(localStorage.getItem("journiv.logout-pending.v1")).toBeNull();
    expect(sessionStore.getAccessToken()).toBeNull();
  });

  it("signOut() leaves the tombstone in place when the network call fails", async () => {
    sessionStore.adopt({ accessToken: "access-1", userId: "user-1" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );

    await signOut();

    expect(localStorage.getItem("journiv.logout-pending.v1")).not.toBeNull();
    expect(sessionStore.getAccessToken()).toBeNull();
  });

  it("adopt() removes a tombstone left by a prior failed sign-out", async () => {
    localStorage.setItem("journiv.logout-pending.v1", "1");
    sessionStore.adopt({ accessToken: "access-1", userId: "user-1" });
    expect(localStorage.getItem("journiv.logout-pending.v1")).toBeNull();
  });

  it("adopt() (re)subscribes the offline cache with the now-known userId", () => {
    // A fresh sign-in (login/signup/OIDC) has no session hint yet at boot,
    // so main.tsx's boot-time subscription never learns the userId on its
    // own -- without this callback nothing would ever get persisted for a
    // session that started with a fresh login rather than a restore.
    const subscribe = vi.fn();
    registerOfflineCacheSubscribe(subscribe);

    sessionStore.adopt({ accessToken: "access-1", userId: "user-42" });

    expect(subscribe).toHaveBeenCalledWith("user-42");
  });
});
