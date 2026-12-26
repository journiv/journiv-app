import { act, render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetSessionForTests, sessionStore } from "../../api/auth/session";
import { ApiError } from "../../api/client/errors";
import { AppShell } from "./AppShell";

const mocks = vi.hoisted(() => ({
  queryClient: { clear: vi.fn() },
  location: { href: "/timeline" },
  router: {
    navigate: vi.fn(),
    state: { location: { href: "/timeline" } },
  },
  query: {
    data: undefined,
    error: undefined as unknown,
    isError: false,
    isLoading: false,
  },
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => mocks.query,
  useQueryClient: () => mocks.queryClient,
  queryOptions: (options: unknown) => options,
}));

vi.mock("@tanstack/react-router", () => ({
  Outlet: () => null,
  useLocation: () => mocks.location,
  useMatches: () => [],
  useRouter: () => mocks.router,
}));

vi.mock("./AppSidebar", () => ({ AppSidebar: () => null }));

describe("AppShell session handling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetSessionForTests();
    sessionStore.adopt({ accessToken: "access", userId: "user-1" });
    mocks.location = { href: "/timeline" };
    mocks.query.error = undefined;
    mocks.query.isError = false;
  });

  it("clears the session when /users/me rejects an inactive account", async () => {
    mocks.query.error = new ApiError("User account is inactive", {
      status: 403,
    });
    mocks.query.isError = true;

    render(<AppShell />);

    await waitFor(() => expect(sessionStore.getAccessToken()).toBeNull());
    expect(mocks.queryClient.clear).toHaveBeenCalledOnce();
    expect(mocks.router.navigate).toHaveBeenCalledWith({
      to: "/login",
      search: { returnTo: "/timeline" },
    });
  });

  it("leaves at once when the session ended before the shell appeared", () => {
    sessionStore.clear();

    render(<AppShell />);

    expect(mocks.queryClient.clear).toHaveBeenCalledOnce();
    expect(mocks.router.navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/login",
      search: { returnTo: "/timeline" },
    });
  });

  it("goes to the sign-in page once when a request fails after signing out", () => {
    const shell = render(<AppShell />);
    act(() => sessionStore.clear());

    mocks.query.error = new ApiError("Not authenticated", { status: 401 });
    mocks.query.isError = true;
    for (const href of [
      "/login?returnTo=/timeline",
      "/login?returnTo=/login",
    ]) {
      mocks.location = { href };
      shell.rerender(<AppShell />);
    }

    expect(mocks.router.navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/login",
      search: { returnTo: "/timeline" },
    });
  });
});
