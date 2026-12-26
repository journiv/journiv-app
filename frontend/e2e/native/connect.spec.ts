import type { Page } from "@playwright/test";
import { API_URL, workerEmail, workerPassword } from "../env";
import { deleteAccount, registerAndLogin } from "../fixtures/api";
import { expect, policyViolations, signIn, test } from "./support";

/** Only on screen when signed in, unlike the word in a page's address. */
const timeline = (page: Page) =>
  page.getByRole("region", { name: "Timeline", exact: true });

test.describe("first launch", () => {
  test.use({ serverUrl: "" });

  // Proves: from nothing to a signed-in app that is still signed in after it
  // is closed and opened, with the refresh token never in reach of the page.
  test("connects to a server, signs in and stays signed in", async ({
    page,
    shell,
    traffic,
    journivUser,
  }) => {
    await page.goto("/timeline");
    await expect(page).toHaveURL(/\/connect$/);
    // Before a server is chosen, nobody is asked anything.
    expect(traffic.server).toEqual([]);

    const address = page.getByLabel("Server address");
    await address.fill("http://127.0.0.1:1");
    await page.getByRole("button", { name: "Connect" }).click();
    await expect(page.getByRole("alert")).toContainText("Nothing is listening");

    // As typed from the address bar: no scheme, and a page's path.
    await address.fill(`${new URL(API_URL).host}/timeline`);
    await page.getByRole("button", { name: "Connect" }).click();
    await expect(
      page.getByRole("heading", { name: "This connection isn’t encrypted" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Connect anyway" }).click();
    await expect(page).toHaveURL(/\/login/);
    expect(shell.preferences.get("journiv.server-url.v1")).toBe(API_URL);

    await signIn(page, journivUser);
    await expect(timeline(page)).toBeVisible();
    const refreshToken = shell.secureStorage.get(API_URL);
    expect(refreshToken).toBeTruthy();

    await page.reload();
    await expect(timeline(page)).toBeVisible();
    const stored = await page.evaluate(() =>
      JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
    );
    expect(stored).not.toContain(refreshToken);
    expect(traffic.stray).toEqual([]);
    expect(await policyViolations(page)).toEqual([]);
  });
});

// Proves: the sign-in page says which server it belongs to, at the bottom of the
// screen, and lets people choose another.
test("names the server at the bottom of the sign-in page", async ({ page }) => {
  await page.goto("/login");
  const change = page.getByRole("link", { name: "Change server" });
  await expect(page.getByText(API_URL, { exact: true })).toBeVisible();
  const box = await change.boundingBox();
  const bottom = page.viewportSize()?.height ?? 0;
  expect(bottom - (box ? box.y + box.height : 0)).toBeLessThan(24);
  expect(box?.height).toBeGreaterThanOrEqual(44);

  await change.click();
  await expect(page.getByLabel("Server address")).toHaveValue(API_URL);
});

// Proves: signing out removes the stored session, so opening the app again
// doesn't bring the account back.
test("signing out lasts, and asks for no reason to sign in again", async ({
  page,
  shell,
  journivUser,
}) => {
  await page.goto("/login");
  await signIn(page, journivUser);
  await expect(timeline(page)).toBeVisible();

  await page.goto("/settings/app");
  await expect(page.getByText(API_URL)).toBeVisible();
  await page.getByRole("button", { name: "Switch server" }).click();
  await page.getByRole("button", { name: "Sign out and switch" }).click();
  await expect(page).toHaveURL(/\/connect$/);
  await expect(page.getByLabel("Server address")).toHaveValue(API_URL);
  expect(shell.secureStorage.size).toBe(0);

  await page.goto("/timeline");
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByLabel("Email")).toBeVisible();
  await expect(page.getByText("Your session ended")).toHaveCount(0);
});

// Proves: "Sign out all devices" really ends another device's session, and
// that device says so. A separate account: every token it has stops working.
test("signing out all devices ends the app's session", async ({
  page,
  shell,
}, testInfo) => {
  const account = {
    name: "E2E Revoked",
    email: workerEmail(testInfo.workerIndex).replace("e2e-", "e2e-revoked-"),
    password: workerPassword(testInfo.workerIndex),
  };
  const other = await registerAndLogin(account);
  try {
    await page.goto("/login");
    await signIn(page, account);
    await expect(timeline(page)).toBeVisible();

    // The other device signs everyone out.
    const revoked = await fetch(`${API_URL}/api/v1/auth/revoke-all`, {
      method: "POST",
      headers: { Authorization: `Bearer ${other.accessToken}` },
    });
    expect(revoked.ok).toBe(true);
    await page.goto("/timeline");
    await expect(page.getByText("Your session ended")).toBeVisible();
    expect(shell.secureStorage.size).toBe(0);

    // And from the app itself.
    await signIn(page, account);
    await expect(timeline(page)).toBeVisible();
    await page.goto("/settings/security");
    const open = page.getByRole("button", { name: "Sign out all devices" });
    await open.click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Sign out all devices" })
      .last()
      .click();
    await expect(page).toHaveURL(/\/login/);
    // The sign-in page shows before the phone has deleted the session.
    await expect.poll(() => shell.secureStorage.size).toBe(0);
  } finally {
    await deleteAccount(other.accessToken);
  }
});

// Proves: changing the password keeps the app signed in after it is closed.
test("changing the password keeps the app signed in", async ({
  page,
}, testInfo) => {
  const account = {
    name: "E2E Password",
    email: workerEmail(testInfo.workerIndex).replace("e2e-", "e2e-password-"),
    password: workerPassword(testInfo.workerIndex),
  };
  const { accessToken } = await registerAndLogin(account);
  try {
    await page.goto("/settings/security");
    await signIn(page, account);
    await page.getByLabel("Current password").fill(account.password);
    const next = `${account.password}2`;
    await page.getByLabel("New password", { exact: true }).fill(next);
    await page.getByLabel("Confirm new password").fill(next);
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(
      page.getByText("Your password has been changed."),
    ).toBeVisible();
    await page.goto("/timeline");
    await expect(timeline(page)).toBeVisible();
  } finally {
    await deleteAccount(accessToken);
  }
});
