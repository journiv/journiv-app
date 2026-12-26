import { workerEmail, workerPassword } from "../env";
import { deleteAccount, registerAndLogin } from "../fixtures/api";
import { expect, test } from "../fixtures/test";

/** The user a request was sent as, from its access token. */
function senderOf(headers: Record<string, string>): string | undefined {
  const payload = headers.authorization?.split(".")[1];
  if (!payload) return undefined;
  return JSON.parse(Buffer.from(payload, "base64url").toString()).sub;
}

test.use({ session: "none" });

// Proves: with the refresh cookie really shared between tabs, a tab whose
// access token expires never carries on as the account another tab signed in.
test("a tab signs out when another tab signed in as someone else", async ({
  context,
  journivUser,
}, testInfo) => {
  const other = {
    name: "E2E Second Account",
    email: workerEmail(testInfo.workerIndex).replace("e2e-", "e2e-second-"),
    password: workerPassword(testInfo.workerIndex),
  };
  const otherTokens = await registerAndLogin(other);

  try {
    const signIn = async (account: { email: string; password: string }) => {
      const tab = await context.newPage();
      await tab.goto("/login");
      await tab.getByLabel("Email").fill(account.email);
      await tab.getByLabel("Password", { exact: true }).fill(account.password);
      await tab.getByRole("button", { name: "Sign in" }).click();
      await expect(tab).toHaveURL(/\/timeline/);
      return tab;
    };
    const firstTab = await signIn(journivUser);
    const secondTab = await signIn(other);

    const senders = new Set<string | undefined>();
    let refreshes = 0;
    await firstTab.route("**/api/v1/**", async (route) => {
      const request = route.request();
      if (request.url().includes("/auth/")) {
        if (request.url().endsWith("/auth/refresh")) refreshes += 1;
        return route.continue();
      }
      const sender = senderOf(await request.allHeaders());
      if (sender) senders.add(sender);
      // The first user's access token has expired.
      return sender === journivUser.userId
        ? route.fulfill({ status: 401, json: { detail: "Token expired" } })
        : route.continue();
    });
    // Not loaded yet, so opening it sends a request.
    await firstTab.getByRole("link", { name: "People" }).click();

    await expect(firstTab).toHaveURL(/\/login\?/);
    expect(refreshes).toBe(1);
    expect([...senders]).toEqual([journivUser.userId]);

    // The second tab is unaffected, now and after a reload.
    await secondTab.reload();
    await expect(secondTab).toHaveURL(/\/timeline/);
  } finally {
    await deleteAccount(otherTokens.accessToken);
  }
});
