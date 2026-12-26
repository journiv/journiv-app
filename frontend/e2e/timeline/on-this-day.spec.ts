import type { Page } from "@playwright/test";
import { createJournivClient } from "../fixtures/api";
import type { JournivWorkerUser } from "../fixtures/auth";
import { DataFactory } from "../fixtures/data";
import { expect, test } from "../fixtures/test";
import { VIEWPORTS } from "../viewports";

const box = (page: Page) => page.getByRole("region", { name: "On this day" });
const rows = (page: Page) => page.locator(".jv-list .jv-moment");
const list = (page: Page) => page.locator(".jv-list");
const MEMORIES = /\/moments\/memories/;

/** Noon today, by the server's own clock and in UTC, which is where a new
 *  account's day is. */
function today(yearsAgo = 0, hoursAgo = 0) {
  const now = new Date();
  return new Date(
    Date.UTC(
      now.getUTCFullYear() - yearsAgo,
      now.getUTCMonth(),
      now.getUTCDate(),
      12 - hoursAgo,
    ),
  );
}

/** An account of its own: the row would show in every other test's timeline. */
async function fill(user: JournivWorkerUser, recent = 20) {
  const data = new DataFactory(createJournivClient(user.accessToken), "Past");
  const journal = await data.journal({ title: "Daily" });
  const at = (title: string, loggedAt: Date) =>
    data.moment({ journalId: journal.id, title, loggedAt });
  await Promise.all([
    at("A year ago", today(1)),
    at("Three years ago", today(3)),
    at("A year ago, the day before", new Date(+today(1) - 86_400_000)),
  ]);
  for (let n = 1; n <= recent; n++) await at(`Recent ${n}`, today(0, 24 * n));
  return journal;
}

test.describe("On this day", () => {
  test.use({ viewport: VIEWPORTS.mobile });
  test.slow();

  test("shows earlier years above the unfiltered timeline, opens them and can be put away", async ({
    guest,
  }) => {
    const { page, user } = guest;
    const journal = await fill(user);
    await page.goto("/timeline");
    const button = box(page).getByRole("button", { name: "On this day" });
    await expect(button).toContainText("and");
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await button.click();
    await expect(box(page).getByRole("link")).toHaveText([
      /^\d{4}A year ago$/,
      /^\d{4}Three years ago$/,
    ]);

    await list(page).evaluate((element) => {
      element.scrollTop = 40;
    });
    // Tapped where it is: `click()` may scroll the list first, back to its top.
    const link = box(page).getByRole("link", { name: "Three years ago" });
    const place = await link.boundingBox();
    if (!place) throw new Error("The link is not on screen");
    await page.mouse.click(
      place.x + place.width / 2,
      place.y + place.height / 2,
    );
    await expect(page.locator(".jv-reader")).toContainText("Three years ago");
    await page.goBack();
    await expect(box(page)).toBeVisible();
    await expect
      .poll(() => list(page).evaluate((element) => element.scrollTop))
      .toBe(40);

    // Only over the whole timeline.
    await page.goto(`/journals/${journal.id}`);
    await expect(rows(page).first()).toBeVisible();
    await page.waitForTimeout(800);
    await expect(box(page)).toHaveCount(0);
    await page.goto("/timeline?q=Recent");
    await expect(rows(page).first()).toBeVisible();
    await page.waitForTimeout(800);
    await expect(box(page)).toHaveCount(0);

    await page.goto("/timeline");
    await box(page).getByRole("button", { name: "Hide for today" }).click();
    await expect(box(page)).toHaveCount(0);
    await expect(rows(page).first()).toBeFocused();
    await page.reload();
    await expect(rows(page).first()).toBeVisible();
    await page.waitForTimeout(800);
    await expect(box(page)).toHaveCount(0);
  });

  test("asks after the timeline, and never moves a list in use", async ({
    guest,
  }) => {
    const { page, user } = guest;
    await fill(user);
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    let timelineLoaded = false;
    page.on("response", (response) => {
      if (/\/moments\?/.test(response.url())) timelineLoaded = true;
    });
    let askedAfter: boolean | undefined;
    await page.route(MEMORIES, async (route) => {
      askedAfter ??= timelineLoaded;
      await held;
      await route.continue();
    });
    await page.goto("/timeline");
    const row = page.locator(".jv-moment", { hasText: "Recent 6" });
    await expect(row).toBeVisible();
    await expect.poll(() => askedAfter).toBe(true);
    await list(page).hover();
    await page.mouse.wheel(0, 240);
    await page.waitForTimeout(300);
    const before = await row.boundingBox();
    const scrolled = () => list(page).evaluate((element) => element.scrollTop);
    const from = await scrolled();
    answer();
    await expect.poll(scrolled).toBeGreaterThan(from + 40);
    // Browsers scroll by whole pixels.
    const after = await row.boundingBox();
    expect(Math.abs((after?.y ?? 0) - (before?.y ?? 0))).toBeLessThan(1);
    await list(page).evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect(box(page)).toBeInViewport();
  });

  test("is not there when nothing was written, or when asking fails", async ({
    guest,
  }) => {
    const { page, user } = guest;
    const data = new DataFactory(createJournivClient(user.accessToken), "None");
    const journal = await data.journal();
    await data.moment({
      journalId: journal.id,
      title: "Lately",
      loggedAt: today(0, 48),
    });
    const answered = page.waitForResponse(MEMORIES);
    await page.goto("/timeline");
    await answered;
    await page.waitForTimeout(500);
    await expect(rows(page)).toHaveCount(1);
    await expect(box(page)).toHaveCount(0);
    await page.route(MEMORIES, (route) => route.fulfill({ status: 500 }));
    await page.reload();
    await expect(rows(page)).toHaveCount(1);
    await page.waitForTimeout(500);
    await expect(box(page)).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
  });
});
