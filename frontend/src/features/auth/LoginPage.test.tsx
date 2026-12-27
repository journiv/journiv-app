import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  attemptRefresh,
  resetSessionForTests,
  sessionStore,
  signOut,
} from "../../api/auth/session";
import { api } from "../../api/client/api";
import { ApiError } from "../../api/client/errors";
import type { InstanceConfigResponse } from "../../api/generated";
import { queryKeys } from "../../api/query/keys";
import { createAppQueryClient } from "../../app/queryClient";
import { createAppRouter } from "../../app/router";
import { accessTokenFor } from "../../test/accessToken";
import { setTestViewportWidth } from "../../test/viewport";
import { oidcReturnToStore } from "./oidc";

vi.mock("../../api/client/api", () => ({
  api: {
    instanceConfig: vi.fn(),
    login: vi.fn(),
  },
}));

const instanceConfig: InstanceConfigResponse = {
  import_export_max_file_size_mb: 100,
  max_file_size_mb: 50,
  disable_signup: false,
  oidc_enabled: false,
  oidc_only: false,
  map_style_url: "https://tiles.openfreemap.org/styles/liberty",
  plus: {
    available: false,
    tier: "member",
    upgrade_url: "https://journiv.com/plus",
  },
};

async function renderLogin(path = "/login") {
  const history = createMemoryHistory({ initialEntries: [path] });
  const router = createAppRouter(history);
  const queryClient = createAppQueryClient();
  queryClient.setDefaultOptions({ queries: { retry: false } });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await router.load();
  return { ...view, queryClient, router };
}

describe("LoginPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetSessionForTests();
    vi.mocked(api.instanceConfig).mockResolvedValue(instanceConfig);
    vi.mocked(api.login).mockResolvedValue({
      access_token: "access-token",
      refresh_token: "refresh-token",
      user: { id: "user-1" },
    } as never);
  });

  it.each([
    [1440, true],
    [390, false],
  ])(
    "on a %s px wide screen, focuses the email field: %s",
    async (width, focused) => {
      vi.mocked(api.instanceConfig).mockResolvedValue(instanceConfig);
      setTestViewportWidth(width);
      await renderLogin();
      const email = await screen.findByLabelText("Email");
      expect(document.activeElement === email).toBe(focused);
    },
  );

  it("shows the password on request, and hides it again to sign in", async () => {
    // Phones and browsers offer to save it only from a password field.
    let finish: () => void = () => {};
    vi.mocked(api.login).mockReturnValue(
      new Promise((_, reject) => {
        finish = () => reject(new ApiError("detail", { status: 401 }));
      }),
    );
    await renderLogin();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Email"), "a@example.com");
    const password = screen.getByLabelText<HTMLInputElement>("Password");
    await user.type(password, "secret");
    const show = screen.getByRole("button", { name: "Show password" });
    expect(password.type).toBe("password");
    expect(show.getAttribute("aria-pressed")).toBe("false");

    await user.click(show);
    expect(password.type).toBe("text");
    expect(show.getAttribute("aria-pressed")).toBe("true");
    expect(password.autocomplete).toBe("current-password");
    expect(document.activeElement).toBe(password);
    expect(api.login).not.toHaveBeenCalled();

    await user.type(password, "{Enter}");
    await waitFor(() => expect(password.type).toBe("password"));
    expect(api.login).toHaveBeenCalledWith("a@example.com", "secret");
    finish();
    expect(await screen.findByRole("alert")).toBeTruthy();
  });

  it("shows password and OIDC choices together without losing returnTo", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue({
      ...instanceConfig,
      oidc_enabled: true,
    });
    await renderLogin("/login?returnTo=%2Ftimeline%2Fmoment-1%3Fq%3Drain");

    expect(await screen.findByLabelText("Email")).toBeTruthy();
    expect(screen.getByLabelText("Password")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(screen.getByText("or")).toBeTruthy();
    expect(screen.queryAllByRole("separator")).toHaveLength(0);
    expect(screen.getAllByRole("separator", { hidden: true })).toHaveLength(2);
    const oidc = screen.getByRole("link", {
      name: "Continue with single sign-on",
    });
    expect(oidc.getAttribute("href")).toBe("/api/v1/auth/oidc/login");

    oidc.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(oidc);
    expect(oidcReturnToStore.read()).toBe("/timeline/moment-1?q=rain");
  });

  it("renders only the OIDC action when the instance is OIDC-only", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue({
      ...instanceConfig,
      disable_signup: true,
      oidc_enabled: true,
      oidc_only: true,
      map_style_url: "https://tiles.openfreemap.org/styles/liberty",
    });
    await renderLogin();

    expect(
      await screen.findByRole("link", {
        name: "Continue with single sign-on",
      }),
    ).toBeTruthy();
    expect(screen.getByText(/uses single sign-on/i)).toBeTruthy();
    expect(screen.queryByLabelText("Email")).toBeNull();
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(
      screen.queryByRole("link", { name: "Create an account" }),
    ).toBeNull();
  });

  it("keeps OIDC available when password signup is disabled", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue({
      ...instanceConfig,
      disable_signup: true,
      oidc_enabled: true,
    });
    await renderLogin();

    expect(
      await screen.findByRole("link", {
        name: "Continue with single sign-on",
      }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("link", { name: "Create an account" }),
    ).toBeNull();
  });

  it("fails closed and retries when sign-in capabilities cannot load", async () => {
    vi.mocked(api.instanceConfig)
      .mockRejectedValueOnce(new Error("network detail"))
      .mockResolvedValueOnce(instanceConfig);
    await renderLogin();

    expect(
      await screen.findByRole("heading", { name: "Sign in unavailable" }),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Email")).toBeNull();
    expect(screen.queryByText("network detail")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByLabelText("Email")).toBeTruthy();
    expect(api.instanceConfig).toHaveBeenCalledTimes(2);
  });

  it("stores a password session and returns to the intended route", async () => {
    const view = await renderLogin("/login?returnTo=%2Fsignup");
    sessionStore.adopt({ accessToken: "previous-access", userId: "prev-user" });
    view.queryClient.setQueryData(queryKeys.promptAnalytics, {
      prompts_answered: 7,
    });
    const user = userEvent.setup();
    await user.type(
      await screen.findByLabelText("Email"),
      "person@example.com",
    );
    await user.type(screen.getByLabelText("Password"), "private-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe("/signup"),
    );
    expect(api.login).toHaveBeenCalledWith(
      "person@example.com",
      "private-password",
    );
    expect(sessionStore.getAccessToken()).toBe("access-token");
    expect(sessionStore.readHint()?.userId).toBe("user-1");
    expect(
      view.queryClient.getQueryData(queryKeys.promptAnalytics),
    ).toBeUndefined();
  });

  it("uses a generic password error and retains entered credentials", async () => {
    vi.mocked(api.login).mockRejectedValue(
      new Error("sensitive server detail"),
    );
    await renderLogin();
    const user = userEvent.setup();
    await user.type(
      await screen.findByLabelText("Email"),
      "person@example.com",
    );
    await user.type(screen.getByLabelText("Password"), "still-here");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(
      await screen.findByText("Sign in failed. Check your email and password."),
    ).toBeTruthy();
    expect(screen.queryByText("sensitive server detail")).toBeNull();
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe(
      "person@example.com",
    );
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe(
      "still-here",
    );
    expect(sessionStore.getAccessToken()).toBeNull();
  });

  it.each([
    [undefined, /server couldn’t be reached/],
    [503, /server had a problem/],
    [429, /Too many sign-in attempts/],
    [401, /Check your email and password/],
  ])("explains a sign-in refused with status %s", async (status, text) => {
    vi.mocked(api.login).mockRejectedValue(new ApiError("detail", { status }));
    await renderLogin();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Email"), "a@example.com");
    await user.type(screen.getByLabelText("Password"), "secret{Enter}");
    expect(await screen.findByText(text)).toBeTruthy();
  });

  it("finishes a sign-in after leaving the page, without a sign-out", async () => {
    // Another tab may use the same cookie, and a sign-out would delete it.
    const fetch = vi.fn(async () => new Response());
    vi.stubGlobal("fetch", fetch);
    let finish: (session: unknown) => void = () => {};
    vi.mocked(api.login).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve as never;
      }),
    );
    const { router } = await renderLogin();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Email"), "a@example.com");
    await user.type(screen.getByLabelText("Password"), "secret{Enter}");
    await waitFor(() => expect(api.login).toHaveBeenCalled());
    await user.click(screen.getByRole("link", { name: /Create/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/signup"));
    finish({ access_token: "access", user: { id: "user-1" } });
    await waitFor(() => expect(sessionStore.getUserId()).toBe("user-1"));
    expect(fetch).not.toHaveBeenCalledWith(
      expect.stringContaining("/auth/logout"),
      expect.anything(),
    );
    vi.unstubAllGlobals();
  });

  it("ends up on the account that signed in last, also after reloading", async () => {
    let cookie = "";
    const answers: ((id: string) => void)[] = [];
    vi.mocked(api.login).mockImplementation(
      () =>
        new Promise((resolve) => {
          answers.push((id) => {
            // The server's answer replaces the shared cookie.
            cookie = id;
            resolve({
              access_token: accessTokenFor(id),
              user: { id },
            } as never);
          });
        }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ access_token: accessTokenFor(cookie) }),
      ),
    );
    const user = userEvent.setup();
    const signIn = async (count: number) => {
      await user.type(await screen.findByLabelText("Email"), "a@example.com");
      await user.type(screen.getByLabelText("Password"), "secret{Enter}");
      await waitFor(() => expect(answers).toHaveLength(count));
    };
    const first = await renderLogin();
    await signIn(1);
    first.unmount();
    await renderLogin();
    await signIn(2);
    answers[1]("user-2");
    await waitFor(() => expect(sessionStore.getUserId()).toBe("user-2"));
    answers[0]("user-1");
    await waitFor(() => expect(sessionStore.getUserId()).toBe("user-1"));
    for (let reload = 0; reload < 2; reload += 1) {
      resetSessionForTests();
      await expect(sessionStore.restore()).resolves.toBe("restored");
      expect(sessionStore.getUserId()).toBe("user-1");
    }
    vi.unstubAllGlobals();
  });

  it("says when the server ended the session, but not after signing out", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 401 })),
    );
    sessionStore.adopt({ accessToken: "a", userId: "user-1" });
    await attemptRefresh();
    const { unmount } = await renderLogin();
    expect(await screen.findByText(/Your session ended/)).toBeTruthy();
    unmount();

    sessionStore.adopt({ accessToken: "a", userId: "user-1" });
    await signOut();
    await renderLogin();
    await screen.findByLabelText("Email");
    expect(screen.queryByText(/Your session ended/)).toBeNull();
    vi.unstubAllGlobals();
  });
});
