import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetSessionForTests, sessionStore } from "../../api/auth/session";
import { api } from "../../api/client/api";
import { ApiError } from "../../api/client/errors";
import { closeOfflineDb, offlineKv } from "../../app/offline/db";
import { createAppQueryClient } from "../../app/queryClient";
import { createAppRouter } from "../../app/router";
import {
  clearSessionInApp,
  signInWithSsoInApp,
} from "../../platform/authBridge";
import { openPageAfresh } from "../../platform/openPage";
import {
  resetServerUrlForTests,
  saveServerUrl,
} from "../../platform/serverUrl";
import { checkServer, type ServerCheck } from "./checkServer";

vi.mock("../../api/client/api", () => ({
  api: { instanceConfig: vi.fn(), login: vi.fn() },
}));
vi.mock("../../platform/openPage", () => ({ openPageAfresh: vi.fn() }));
vi.mock("../../platform/authBridge", async (original) => ({
  ...(await original<typeof import("../../platform/authBridge")>()),
  signInWithSsoInApp: vi.fn(),
  clearSessionInApp: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../platform/serverUrl", async (original) => ({
  ...(await original<typeof import("../../platform/serverUrl")>()),
  saveServerUrl: vi.fn(),
}));
vi.mock("./checkServer", async (original) => ({
  ...(await original<typeof import("./checkServer")>()),
  checkServer: vi.fn(),
}));

const home = "https://journal.example.com";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(saveServerUrl).mockResolvedValue(undefined);
  vi.stubGlobal("Capacitor", {
    isNativePlatform: () => true,
    getPlatform: () => "ios",
  });
  vi.mocked(api.instanceConfig).mockResolvedValue({
    disable_signup: false,
    oidc_enabled: true,
    oidc_only: false,
    oidc_origin: "https://sso-return.example.com",
  } as never);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  resetServerUrlForTests();
  resetSessionForTests();
  localStorage.clear();
  await offlineKv.clear();
  await closeOfflineDb();
});

async function open(path: string) {
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: [path] }),
  );
  const queryClient = createAppQueryClient();
  queryClient.setDefaultOptions({ queries: { retry: false } });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await router.load();
  return router;
}

async function connectTo(check: ServerCheck) {
  vi.mocked(checkServer).mockResolvedValue(check);
  const input = await screen.findByLabelText("Server address");
  await userEvent.clear(input);
  await userEvent.type(input, "journal.example.com{Enter}");
}

describe("which page opens", () => {
  it.each(["/timeline", "/login", "/signup"])(
    "asks for a server before %s",
    async (path) => {
      const router = await open(path);
      expect(router.state.location.pathname).toBe("/connect");
      expect(api.instanceConfig).not.toHaveBeenCalled();
    },
  );

  it("does not exist in a browser", async () => {
    vi.unstubAllGlobals();
    const router = await open("/connect");
    expect(router.state.location.pathname).toBe("/login");
  });
});

describe("ConnectPage", () => {
  it("saves an encrypted server and opens its sign-in page afresh", async () => {
    await open("/connect");
    await connectTo({ kind: "ok", url: home, security: "encrypted" });
    await waitFor(() => expect(openPageAfresh).toHaveBeenCalledWith("/login"));
    expect(checkServer).toHaveBeenCalledWith("journal.example.com");
    expect(saveServerUrl).toHaveBeenCalledWith(home);
  });

  it("explains a problem and keeps the address", async () => {
    await open("/connect");
    await connectTo({ kind: "wrongName" });
    expect((await screen.findByRole("alert")).textContent).toContain(
      "DOMAIN_NAME",
    );
    expect(
      (screen.getByLabelText("Server address") as HTMLInputElement).value,
    ).toBe("journal.example.com");
    await connectTo({ kind: "tooOld", version: "0.1.0-beta.20" });
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "0.1.0-beta.20, which is too old",
      ),
    );
    expect(saveServerUrl).not.toHaveBeenCalled();
  });

  it("asks once before using plain HTTP at home", async () => {
    await open("/connect");
    const url = "http://192.168.1.10:8000";
    await connectTo({ kind: "ok", url, security: "privateHttp" });
    const connect = await screen.findByRole("button", {
      name: "Connect anyway",
    });
    expect(saveServerUrl).not.toHaveBeenCalled();
    expect(screen.queryByRole("checkbox")).toBeNull();
    await userEvent.click(connect);
    await waitFor(() => expect(saveServerUrl).toHaveBeenCalledWith(url));
  });

  it("needs an explicit acceptance of plain HTTP on the internet", async () => {
    await open("/connect");
    const url = "http://journal.example.com";
    await connectTo({ kind: "ok", url, security: "publicHttp" });
    const connect = await screen.findByRole("button", {
      name: "Connect anyway",
    });
    expect((connect as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole("checkbox"));
    await userEvent.click(connect);
    await waitFor(() => expect(saveServerUrl).toHaveBeenCalledWith(url));
  });

  it("removes cached entries and accounts when the server changes", async () => {
    resetServerUrlForTests("https://old.example.com");
    localStorage.setItem("journiv.last-account.v1", "user-1");
    await offlineKv.setItem("journiv.query-cache.user-1", "cached");
    await open("/connect");
    await connectTo({ kind: "ok", url: home, security: "encrypted" });
    await waitFor(() => expect(openPageAfresh).toHaveBeenCalled());
    expect(await offlineKv.getItem("journiv.query-cache.user-1")).toBeNull();
    expect(localStorage.getItem("journiv.last-account.v1")).toBeNull();
  });

  it("keeps them when the same server is chosen again", async () => {
    resetServerUrlForTests(home);
    await offlineKv.setItem("journiv.query-cache.user-1", "cached");
    await open("/connect");
    await connectTo({ kind: "ok", url: home, security: "encrypted" });
    await waitFor(() => expect(openPageAfresh).toHaveBeenCalled());
    expect(await offlineKv.getItem("journiv.query-cache.user-1")).toBe(
      "cached",
    );
  });

  it("doesn't switch after Cancel, even if the check then succeeds", async () => {
    resetServerUrlForTests(home);
    let finish: (check: ServerCheck) => void = () => {};
    vi.mocked(checkServer).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await open("/connect");
    await userEvent.click(
      await screen.findByRole("button", { name: "Connect" }),
    );
    await userEvent.click(screen.getByRole("link", { name: "Cancel" }));
    await screen.findByLabelText("Email");
    finish({
      kind: "ok",
      url: "https://other.example.com",
      security: "encrypted",
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(saveServerUrl).not.toHaveBeenCalled();
    expect(openPageAfresh).not.toHaveBeenCalled();
  });

  it("can't be cancelled once the server is being changed", async () => {
    resetServerUrlForTests(home);
    let fail: (error: Error) => void = () => {};
    vi.mocked(saveServerUrl).mockReturnValue(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    await open("/connect");
    const cancel = () => screen.queryByRole("link", { name: "Cancel" });
    await screen.findByLabelText("Server address");
    expect(cancel()).toBeTruthy();
    await connectTo({
      kind: "ok",
      url: "https://other.example.com",
      security: "encrypted",
    });
    await waitFor(() => expect(saveServerUrl).toHaveBeenCalled());
    expect(cancel()).toBeNull();
    fail(new Error("full"));
    await screen.findByRole("alert");
    expect(cancel()).toBeTruthy();
  });

  it("gives up when stored entries can't be cleared", async () => {
    const clear = vi
      .spyOn(offlineKv, "clear")
      .mockReturnValue(new Promise(() => {}));
    await open("/connect");
    await connectTo({ kind: "ok", url: home, security: "encrypted" });
    await screen.findByRole("alert", undefined, { timeout: 7000 });
    expect(saveServerUrl).not.toHaveBeenCalled();
    expect(
      (screen.getByRole("button", { name: "Connect" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    clear.mockRestore();
  }, 10_000);

  it("says so when the server can't be saved", async () => {
    vi.mocked(saveServerUrl).mockRejectedValue(new Error("full"));
    await open("/connect");
    await connectTo({ kind: "ok", url: home, security: "encrypted" });
    expect((await screen.findByRole("alert")).textContent).toContain(
      "couldn’t be saved",
    );
    expect(openPageAfresh).not.toHaveBeenCalled();
  });
});

describe("the app's sign-in page", () => {
  beforeEach(() => resetServerUrlForTests(home));

  it("names the server and lets you change it", async () => {
    const router = await open("/login");
    await screen.findByLabelText("Email");
    await userEvent.click(screen.getByRole("link", { name: "Change server" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/connect"),
    );
  });

  it("names a server that can't be reached", async () => {
    vi.mocked(api.instanceConfig).mockRejectedValue(new ApiError("x"));
    await open("/login");
    expect(await screen.findByText(new RegExp(`reach ${home}`))).toBeTruthy();
    expect(screen.getByRole("link", { name: "Change server" })).toBeTruthy();
  });

  it("drops a sign-in that finishes after leaving to change servers", async () => {
    let finish: (session: unknown) => void = () => {};
    vi.mocked(api.login).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve as never;
      }),
    );
    const router = await open("/login");
    await userEvent.type(
      await screen.findByLabelText("Email"),
      "a@example.com",
    );
    await userEvent.type(screen.getByLabelText("Password"), "pass{Enter}");
    await waitFor(() => expect(api.login).toHaveBeenCalled());
    await userEvent.click(screen.getByRole("link", { name: "Change server" }));
    await screen.findByLabelText("Server address");
    finish({ access_token: "access", user: { id: "user-1" } });
    // The phone already stored that session.
    await waitFor(() => expect(clearSessionInApp).toHaveBeenCalled());
    expect(sessionStore.getUserId()).toBeUndefined();
    expect(router.state.location.pathname).toBe("/connect");
  });

  it("leaves a newer sign-in alone when an abandoned one finishes first", async () => {
    const answers: ((session: unknown) => void)[] = [];
    vi.mocked(api.login).mockImplementation(
      () => new Promise((resolve) => answers.push(resolve as never)),
    );
    const signIn = async (count: number) => {
      await userEvent.type(
        await screen.findByLabelText("Email"),
        "a@example.com",
      );
      await userEvent.type(screen.getByLabelText("Password"), "pass{Enter}");
      await waitFor(() => expect(answers).toHaveLength(count));
    };
    await open("/login");
    await signIn(1);
    await userEvent.click(screen.getByRole("link", { name: "Change server" }));
    await userEvent.click(await screen.findByRole("link", { name: "Cancel" }));
    await signIn(2);
    answers[0]({ access_token: "first", user: { id: "user-1" } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(clearSessionInApp).not.toHaveBeenCalled();
    answers[1]({ access_token: "second", user: { id: "user-2" } });
    await waitFor(() => expect(sessionStore.getUserId()).toBe("user-2"));
    expect(clearSessionInApp).not.toHaveBeenCalled();
  });

  it("deletes an abandoned session when the newer sign-in fails", async () => {
    let first: (session: unknown) => void = () => {};
    let second: (error: Error) => void = () => {};
    vi.mocked(api.login)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          first = resolve as never;
        }),
      )
      .mockReturnValueOnce(
        new Promise((_, reject) => {
          second = reject;
        }),
      );
    const signIn = async (count: number) => {
      await userEvent.type(
        await screen.findByLabelText("Email"),
        "a@example.com",
      );
      await userEvent.type(screen.getByLabelText("Password"), "pass{Enter}");
      await waitFor(() => expect(api.login).toHaveBeenCalledTimes(count));
    };
    await open("/login");
    await signIn(1);
    await userEvent.click(screen.getByRole("link", { name: "Change server" }));
    await userEvent.click(await screen.findByRole("link", { name: "Cancel" }));
    await signIn(2);
    first({ access_token: "first", user: { id: "user-1" } });
    second(new ApiError("no", { status: 401 }));
    await waitFor(() => expect(clearSessionInApp).toHaveBeenCalledOnce());
    expect(sessionStore.getUserId()).toBeUndefined();
  });

  it("finishes single sign-on without leaving the page", async () => {
    vi.mocked(signInWithSsoInApp).mockResolvedValue({
      access_token: "access",
      user: { id: "user-1" },
    } as never);
    await open("/login?returnTo=/signup");
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Continue with single sign-on",
      }),
    );
    await waitFor(() => expect(sessionStore.getAccessToken()).toBe("access"));
    expect(signInWithSsoInApp).toHaveBeenCalledWith(
      "https://sso-return.example.com",
    );
  });
});
