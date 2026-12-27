import type { Page } from "@playwright/test";
import { API_URL } from "../env";
import type { TestShell } from "./shell";
import { expect, signIn, test } from "./support";

const SERVER = `${API_URL}/**`;

async function disconnect(page: Page, shell: TestShell) {
  shell.offline = true;
  await page.context().route(SERVER, (route) => route.abort());
}

async function reconnect(page: Page, shell: TestShell) {
  shell.offline = false;
  await page.context().unroute(SERVER);
}

const timeline = (page: Page) => page.getByRole("region", { name: "Timeline" });

test.beforeEach(async ({ page, data, journivUser }) => {
  const journal = await data.journal();
  await data.moment({ journalId: journal.id, body: "Read me offline." });
  await page.goto("/timeline");
  await signIn(page, journivUser);
  await expect(timeline(page)).toContainText("Read me offline.");
  // What iOS may do to a page that wasn't opened for a while.
  await page.evaluate(() => localStorage.clear());
});

// Proves: a session outlives the page's storage, so a start without a connection
// only waits for one. It never asks for the password again.
test("trying again after an offline start restores the session", async ({
  page,
  shell,
}) => {
  await disconnect(page, shell);
  await page.goto("/timeline");
  const again = page.getByRole("button", { name: "Try again" });
  await expect(again).toBeVisible();
  await again.click();
  // Still no answer: it can be pressed again.
  await expect(again).toBeEnabled();

  await reconnect(page, shell);
  await again.click();
  await expect(timeline(page)).toContainText("Read me offline.");
});

// Proves: the same, when the phone notices the connection by itself.
test("a returning connection restores the session", async ({ page, shell }) => {
  await disconnect(page, shell);
  await page.goto("/timeline");
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await reconnect(page, shell);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(timeline(page)).toContainText("Read me offline.");
});

// Proves: one start with a connection is enough to read offline again.
test("reading offline works again after one start with a connection", async ({
  page,
  shell,
}) => {
  await page.goto("/timeline");
  await expect(timeline(page)).toContainText("Read me offline.");
  // The copy is written a moment after the page has loaded.
  await page.waitForTimeout(2500);
  await disconnect(page, shell);
  await page.goto("/timeline");
  await expect(page.locator(".jv-offline-bar")).toBeVisible();
  await expect(timeline(page)).toContainText("Read me offline.");
});
