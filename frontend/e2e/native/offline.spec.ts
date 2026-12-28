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

async function startOffline(page: Page, shell: TestShell) {
  await page.goto("/timeline");
  await expect(timeline(page)).toContainText("Read me offline.");
  // The copy is written a moment after the page has loaded.
  await page.waitForTimeout(2500);
  await disconnect(page, shell);
  await page.goto("/timeline");
  await expect(page.locator(".jv-offline-bar")).toBeVisible();
}

async function writeEntry(page: Page, text: string) {
  await page.getByRole("link", { name: "New entry" }).click();
  await page.getByLabel("Entry body").fill(text);
  await page.getByRole("button", { name: "Done", exact: true }).click();
}

const comeBack = async (page: Page, shell: TestShell) => {
  await reconnect(page, shell);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
};

/** What the server has, not a copy on the device. */
async function expectInTimeline(page: Page, text: string, times: number) {
  const answered = page.waitForResponse(
    (response) =>
      /\/moments\/?\?/.test(response.url()) &&
      response.request().method() === "GET",
  );
  await page.goto("/timeline");
  await answered;
  await expect(timeline(page)).toContainText("Read me offline.");
  await expect(timeline(page).getByText(text)).toHaveCount(times);
}

// Proves: an entry written offline waits, survives a restart, can be changed,
// and reaches the journal once.
test("an entry written offline goes into the journal later", async ({
  page,
  shell,
}) => {
  await startOffline(page, shell);
  await writeEntry(page, "Written at sea.");
  await expect(
    page.getByText("1 entry is waiting for your server."),
  ).toBeVisible();

  await page.goto("/timeline");
  await page.getByRole("button", { name: "Show" }).click();
  await expect(page.getByText("Waiting for your server")).toBeVisible();
  await page.getByRole("link", { name: /Written at sea/ }).click();
  await page.getByLabel("Entry body").fill("Written at sea, twice.");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByText("Waiting for your server")).toBeVisible();

  await page.goto("/timeline");
  await comeBack(page, shell);
  await expect(timeline(page)).toContainText("Written at sea, twice.");
  await expect(page.getByText(/waiting for your server/)).toBeHidden();
  await expectInTimeline(page, "Written at sea", 1);
});

// Proves: an answer that got lost doesn't make a second entry, and the text
// written since is what stays.
test("a lost answer doesn't add the entry twice", async ({ page }) => {
  await page.goto("/timeline");
  await expect(timeline(page)).toContainText("Read me offline.");
  let lost = 0;
  await page.context().route(`${API_URL}/api/v1/moments*`, async (route) => {
    if (route.request().method() !== "POST" || lost++) return route.fallback();
    await route.fetch();
    return route.abort();
  });
  await writeEntry(page, "First words.");
  await expect(page.getByRole("button", { name: "Save again" })).toBeVisible();
  await page.getByLabel("Entry body").fill("Final words.");
  await page.getByRole("button", { name: "Save again" }).click();
  await expect(page.locator(".jv-reader")).toContainText("Final words.");
  expect(lost).toBe(2);
  await expectInTimeline(page, "Final words.", 1);
  await expect(timeline(page).getByText("First words.")).toHaveCount(0);
});
