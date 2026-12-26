import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures/test";
import { VIEWPORTS } from "../viewports";

const bar = (page: Page) => page.getByRole("navigation", { name: "Main" });
const tab = (page: Page, name: string) =>
  bar(page).getByRole("link", { name, exact: true });
const newEntry = (page: Page) =>
  page.getByRole("link", { name: "New entry", exact: true });
const list = (page: Page) => page.locator("[data-scroll-pane]").first();
const scrollTop = (page: Page) =>
  list(page).evaluate((element) => Math.round(element.scrollTop));

test.describe("tabs on a phone", () => {
  test.use({ viewport: VIEWPORTS.mobile });

  test("take the place of the side menu", { tag: "@smoke" }, async ({
    page,
  }) => {
    await page.goto("/timeline");
    for (const name of ["Timeline", "Journals", "Insights", "More"])
      await expect(tab(page, name)).toBeVisible();
    await expect(tab(page, "Timeline")).toHaveAttribute("aria-current", "page");
    await expect(
      page.getByRole("button", { name: "Open navigation" }),
    ).toHaveCount(0);

    await tab(page, "Journals").click();
    await expect(page).toHaveURL((url) => url.pathname === "/journals");
    await expect(tab(page, "Journals")).toHaveAttribute("aria-current", "page");
    await expect(
      page.getByRole("heading", { name: "Journals", level: 1 }),
    ).toBeVisible();
  });

  test("More leads to everything without a tab of its own", async ({
    page,
  }) => {
    await page.goto("/more");
    const more = page.getByRole("main", { name: "More" });
    for (const name of [
      "Favorites",
      "Drafts",
      "People",
      "Tags",
      "Moods",
      "Activities",
      "Goals",
      "Prompts",
      "Settings and account",
    ])
      await expect(more.getByRole("link", { name })).toBeVisible();
    await expect(more.getByRole("button", { name: "Log out" })).toBeVisible();
    await expect(newEntry(page)).toHaveCount(0);

    await more.getByRole("button", { name: "Appearance" }).click();
    await page.getByRole("button", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(
      more.getByRole("button", { name: "Appearance" }),
    ).toContainText("Dark");
  });

  test("a page further in goes back to where it was opened", async ({
    page,
  }) => {
    await page.goto("/more");
    await page.getByRole("link", { name: "Tags" }).click();
    await expect(tab(page, "More")).toHaveAttribute("aria-current", "true");
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page).toHaveURL((url) => url.pathname === "/more");
  });

  test("keep their place, search and chosen journal", async ({
    page,
    data,
  }) => {
    const journal = await data.journal();
    const word = data.label("tabs").replaceAll(/\W/g, "");
    for (let index = 0; index < 12; index += 1)
      await data.moment({ journalId: journal.id, title: `${word} ${index}` });

    await page.goto("/timeline");
    await page.getByRole("button", { name: "All journals" }).click();
    await page
      .getByRole("dialog", { name: "Choose a journal" })
      .getByRole("link", { name: journal.title })
      .click();
    await expect(page).toHaveURL(
      (url) => url.pathname === `/journals/${journal.id}`,
    );
    await expect(tab(page, "Timeline")).toHaveAttribute("aria-current", "page");

    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page.getByRole("searchbox").fill(word);
    await expect(page).toHaveURL((url) => url.searchParams.get("q") === word);
    await expect(page.getByRole("link", { name: `${word} 0` })).toBeAttached();
    await list(page).evaluate((element) => {
      element.scrollTop = 300;
    });

    await tab(page, "Insights").click();
    await expect(page).toHaveURL((url) => url.pathname === "/insights");
    await tab(page, "Timeline").click();
    await expect(page.getByRole("searchbox")).toHaveValue(word);
    await expect.poll(() => scrollTop(page)).toBe(300);

    // The current tab: first to the top, then to the first page.
    await tab(page, "Timeline").click();
    await expect.poll(() => scrollTop(page)).toBe(0);
    await tab(page, "Timeline").click();
    await expect(page).toHaveURL((url) => url.pathname === "/timeline");
    await expect(page.getByRole("searchbox")).toHaveCount(0);
  });

  test("leave the editor alone and stay in the reader", async ({
    page,
    data,
  }) => {
    const journal = await data.journal();
    const title = data.label("Tabs reader");
    const moment = await data.moment({ journalId: journal.id, title });
    await page.goto("/timeline");
    await page.getByRole("link", { name: title }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(bar(page)).toBeVisible();
    await expect(newEntry(page)).toHaveCount(0);

    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(page).toHaveURL(
      (url) => url.pathname === `/timeline/${moment.id}/edit`,
    );
    await expect(bar(page)).toHaveCount(0);
  });

  test("the last row scrolls clear of the New entry button", async ({
    page,
    data,
  }) => {
    const journal = await data.journal();
    for (let index = 0; index < 8; index += 1)
      await data.moment({
        journalId: journal.id,
        title: data.label(`Row ${index}`),
      });
    await page.goto(`/journals/${journal.id}`);
    await tab(page, "Timeline").click();
    await page.getByRole("button", { name: "All journals" }).click();
    await page
      .getByRole("dialog", { name: "Choose a journal" })
      .getByRole("link", { name: journal.title })
      .click();
    const last = page.locator(".jv-list .jv-moment").last();
    await expect(last).toBeAttached();
    await list(page).evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const button = await newEntry(page).boundingBox();
    await expect
      .poll(async () => {
        const row = await last.boundingBox();
        return row && button && row.y + row.height <= button.y;
      })
      .toBe(true);
  });
});

test.describe("a phone held sideways", () => {
  test.use({
    viewport: { width: 844, height: 390 },
    hasTouch: true,
    isMobile: true,
  });

  test("has the tabs in a rail", async ({ page }) => {
    await page.goto("/timeline");
    await expect(bar(page)).toBeVisible();
    const rail = await bar(page).boundingBox();
    expect(rail?.x).toBe(0);
    expect(rail?.height).toBeGreaterThan(300);
    expect(rail?.width).toBeLessThan(100);
  });
});

for (const name of ["tablet", "desktop"] as const) {
  test(`${name} keeps the sidebar, not the tabs`, async ({ page }) => {
    await page.setViewportSize(VIEWPORTS[name]);
    await page.goto("/timeline");
    await expect(page.getByRole("region", { name: "Timeline" })).toBeVisible();
    await expect(bar(page)).toHaveCount(0);
  });
}
