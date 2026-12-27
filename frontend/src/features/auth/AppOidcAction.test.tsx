import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../api/client/errors";
import {
  SignInCancelledError,
  signInWithSsoInApp,
} from "../../platform/authBridge";
import { AppOidcAction } from "./AppOidcAction";

vi.mock("../../platform/authBridge", async (original) => ({
  ...(await original<typeof import("../../platform/authBridge")>()),
  signInWithSsoInApp: vi.fn(),
}));
vi.mock("../../api/client/api", () => ({
  api: { instanceConfig: vi.fn().mockResolvedValue({}) },
}));
vi.mock("./useCompleteSignIn", () => ({
  useCompleteSignIn: () => (signIn: () => Promise<unknown>) => signIn(),
}));

async function signInFailingWith(error: Error) {
  vi.mocked(signInWithSsoInApp).mockRejectedValue(error);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AppOidcAction returnTo="/timeline" primary={false} />
    </QueryClientProvider>,
  );
  const button = screen.getByRole<HTMLButtonElement>("button");
  await userEvent.click(button);
  await vi.waitFor(() => expect(button.disabled).toBe(false));
}

const refused = (code: string) =>
  new ApiError(code, { status: 400, body: { detail: code } });

describe("single sign-on in the app", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["email_not_verified", /hasn’t verified your email address/],
    ["account_inactive", /account is inactive/],
    ["provisioning_denied", /can’t be used on this server/],
    ["invalid_state", /took too long/],
    ["something_new", /wasn’t completed/],
  ])("explains a sign-in refused with %s", async (code, text) => {
    await signInFailingWith(refused(code));
    expect(screen.getByRole("alert").textContent).toMatch(text);
  });

  it("says nothing about a window someone closed", async () => {
    await signInFailingWith(new SignInCancelledError());
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
