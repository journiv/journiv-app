import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  attemptRefresh,
  finishPendingLogout,
  forgetAccounts,
  resetSessionForTests,
  sessionStore,
  signOut,
} from "../api/auth/session";
import { api } from "../api/client/api";
import { ApiError } from "../api/client/errors";
import { accessTokenFor } from "../test/accessToken";
import { SignInCancelledError, signInWithSsoInApp } from "./authBridge";
import { resetServerUrlForTests } from "./serverUrl";

const JournivAuth = vi.hoisted(() => ({
  login: vi.fn(),
  startOidc: vi.fn(),
  refresh: vi.fn(),
  changePassword: vi.fn(),
  clearSession: vi.fn(),
  // biome-ignore lint/suspicious/noThenProperty: Capacitor's plugins answer to any name, so awaiting one never finishes.
  then: () => {},
}));
vi.mock("./nativePlugins", () => ({ JournivAuth }));

const serverUrl = "https://journal.example.com";
const TOMBSTONE = "journiv.logout-pending.v1";
const user = { id: "user-1" };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("Capacitor", {
    isNativePlatform: () => true,
    getPlatform: () => "ios",
  });
  // Every sign-in request must go through the shell, never from the page.
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("no fetch")));
  resetServerUrlForTests(serverUrl);
  JournivAuth.clearSession.mockResolvedValue(undefined);
});

afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetServerUrlForTests();
  resetSessionForTests();
  localStorage.clear();
});

function signedIn() {
  sessionStore.adopt({
    accessToken: accessTokenFor("user-1", "old"),
    userId: "user-1",
  });
}

describe("signing in", () => {
  it("returns only what the page needs, whatever the shell sends", async () => {
    JournivAuth.login.mockResolvedValue({
      accessToken: "access",
      user,
      refreshToken: "must-not-pass",
    });
    const tokens = await api.login("a@example.com", "secret");
    expect(tokens).toEqual({
      access_token: "access",
      token_type: "bearer",
      user,
    });
    expect(JournivAuth.login).toHaveBeenCalledWith({
      serverUrl,
      email: "a@example.com",
      password: "secret",
    });
  });

  it("reports a refusal with its status, and no answer without one", async () => {
    JournivAuth.login.mockResolvedValueOnce({
      status: 401,
      body: '{"detail":"Incorrect email or password"}',
    });
    await expect(api.login("a@example.com", "x")).rejects.toMatchObject({
      status: 401,
      message: "Incorrect email or password",
    });
    JournivAuth.login.mockResolvedValueOnce({ errorKind: "timeout" });
    const error = await api.login("a@example.com", "x").catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBeUndefined();

    vi.spyOn(console, "error").mockImplementation(() => {});
    JournivAuth.login.mockRejectedValueOnce(new Error("shell"));
    const broken = await api.login("a@example.com", "x").catch((e) => e);
    expect(broken).toBeInstanceOf(ApiError);
    expect(broken.status).toBeUndefined();
  });

  it("starts single sign-on at the address the provider returns to", async () => {
    JournivAuth.startOidc.mockResolvedValue({ accessToken: "a", user });
    await signInWithSsoInApp("https://sso-return.example.com");
    await signInWithSsoInApp(null);
    expect(JournivAuth.startOidc.mock.calls.map(([o]) => o.oidcOrigin)).toEqual(
      ["https://sso-return.example.com", serverUrl],
    );
  });

  it("tells a closed sign-on window from a failure", async () => {
    JournivAuth.startOidc.mockResolvedValue({ errorKind: "cancelled" });
    await expect(signInWithSsoInApp()).rejects.toBeInstanceOf(
      SignInCancelledError,
    );
  });
});

describe("staying signed in", () => {
  it("restores the session the phone stored", async () => {
    signedIn();
    const accessToken = accessTokenFor("user-1", "new");
    JournivAuth.refresh.mockResolvedValue({ status: "restored", accessToken });
    await expect(sessionStore.restore()).resolves.toBe("restored");
    expect(JournivAuth.refresh).toHaveBeenCalledWith({ serverUrl });
    expect(sessionStore.getAccessToken()).toBe(accessToken);
  });

  it("signs out and says why when the server refuses", async () => {
    signedIn();
    JournivAuth.refresh.mockResolvedValue({ status: "unauthenticated" });
    await expect(attemptRefresh()).resolves.toBe("unauthenticated");
    expect(sessionStore.getUserId()).toBeUndefined();
    expect(sessionStore.wasEndedByServer()).toBe(true);
  });

  it("deletes another account's session that an abandoned sign-in stored", async () => {
    signedIn();
    JournivAuth.refresh.mockResolvedValue({
      status: "restored",
      accessToken: accessTokenFor("user-2"),
    });
    await expect(attemptRefresh()).resolves.toBe("unauthenticated");
    expect(sessionStore.getUserId()).toBeUndefined();
    await vi.waitFor(() =>
      expect(JournivAuth.clearSession).toHaveBeenCalledWith({ serverUrl }),
    );
  });

  it("says nothing on a first launch, when there was no session", async () => {
    JournivAuth.refresh.mockResolvedValue({ status: "unauthenticated" });
    await sessionStore.restore();
    expect(sessionStore.wasEndedByServer()).toBe(false);
  });

  it("keeps the session when the shell fails or takes too long", async () => {
    signedIn();
    JournivAuth.refresh.mockRejectedValueOnce(new Error("shell"));
    await expect(attemptRefresh()).resolves.toBe("offline");

    // The first call loaded the plugin module, so only the shell is waited for.
    vi.useFakeTimers();
    JournivAuth.refresh.mockReturnValueOnce(new Promise(() => {}));
    const slow = attemptRefresh();
    await vi.advanceTimersByTimeAsync(5000);
    await expect(slow).resolves.toBe("offline");
    expect(sessionStore.getUserId()).toBe("user-1");
  });
});

describe("signing out", () => {
  it("deletes the stored session from the phone", async () => {
    signedIn();
    await signOut();
    expect(JournivAuth.clearSession).toHaveBeenCalledWith({ serverUrl });
    expect(localStorage.getItem(TOMBSTONE)).toBeNull();
    expect(sessionStore.wasEndedByServer()).toBe(false);
  });

  it("is not undone by the next launch if deleting failed", async () => {
    signedIn();
    JournivAuth.clearSession.mockRejectedValue(new Error("locked"));
    await signOut();
    expect(localStorage.getItem(TOMBSTONE)).not.toBeNull();
    await expect(sessionStore.restore()).resolves.toBe("unauthenticated");
    expect(JournivAuth.refresh).not.toHaveBeenCalled();

    JournivAuth.clearSession.mockResolvedValue(undefined);
    await expect(finishPendingLogout()).resolves.toBe(true);
  });

  it("forgets every account before moving to another server", async () => {
    signedIn();
    localStorage.setItem(TOMBSTONE, "1");
    await forgetAccounts();
    expect(JournivAuth.clearSession).toHaveBeenCalledWith({ serverUrl });
    expect(sessionStore.readHint()).toBeNull();
    // Only the note that a sign-out may be unfinished.
    expect(localStorage.length).toBe(1);
    expect(localStorage.getItem(TOMBSTONE)).not.toBeNull();
  });

  it("never restores a session left behind on a server someone returns to", async () => {
    signedIn();
    JournivAuth.clearSession.mockRejectedValue(new Error("locked"));
    await signOut();
    await forgetAccounts();
    // Signed in to the other server, then back to the first one.
    signedIn();
    await forgetAccounts();
    JournivAuth.clearSession.mockReset().mockResolvedValue(undefined);
    await expect(sessionStore.restore()).resolves.toBe("unauthenticated");
    await vi.waitFor(() =>
      expect(JournivAuth.clearSession).toHaveBeenCalledWith({ serverUrl }),
    );
    expect(JournivAuth.refresh).not.toHaveBeenCalled();
  });
});

describe("changing the password", () => {
  const changed = { accessToken: "after", user };

  it("renews an expired access token and tries once more", async () => {
    signedIn();
    const renewed = accessTokenFor("user-1", "new");
    JournivAuth.changePassword
      .mockResolvedValueOnce({ status: 401 })
      .mockResolvedValueOnce(changed);
    JournivAuth.refresh.mockResolvedValue({
      status: "restored",
      accessToken: renewed,
    });
    await expect(api.changePassword("old", "new")).resolves.toMatchObject({
      access_token: "after",
    });
    expect(JournivAuth.changePassword).toHaveBeenLastCalledWith({
      serverUrl,
      accessToken: renewed,
      currentPassword: "old",
      newPassword: "new",
    });
  });

  it("does not retry when the current password is wrong", async () => {
    signedIn();
    JournivAuth.changePassword.mockResolvedValue({ status: 400 });
    await expect(api.changePassword("old", "new")).rejects.toMatchObject({
      status: 400,
    });
    expect(JournivAuth.changePassword).toHaveBeenCalledTimes(1);
    expect(JournivAuth.refresh).not.toHaveBeenCalled();
  });

  it("does not bring back a session that was signed out meanwhile", async () => {
    signedIn();
    let answer: (value: unknown) => void = () => {};
    JournivAuth.changePassword.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const change = api.changePassword("old", "new");
    await vi.waitFor(() =>
      expect(JournivAuth.changePassword).toHaveBeenCalled(),
    );
    JournivAuth.clearSession.mockRejectedValue(new Error("locked"));
    await signOut();
    answer({ status: 401 });
    await expect(change).rejects.toMatchObject({ status: 401 });
    expect(JournivAuth.refresh).not.toHaveBeenCalled();
    JournivAuth.clearSession.mockReset().mockResolvedValue(undefined);
  });
});
