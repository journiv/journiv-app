import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures/test";
import { VIEWPORTS } from "../viewports";

/** More than one page of the API, so the list has to load as it scrolls. */
const COUNT = 60;
/** Out of the way of other tests, which look for their entry on "today". */
const LONG_AGO = Date.parse("2001-06-01T12:00:00Z");

const list = (page: Page) => page.locator(".jv-list");
const rows = (page: Page) => page.locator(".jv-list .jv-moment");
const scrollTo = (page: Page, top: number) =>
  list(page).evaluate((element, value) => {
    element.scrollTop = value;
  }, top);

/** The first row under the top edge, and how far below it. */
const firstRow = (page: Page) =>
  list(page).evaluate((element) => {
    const { top } = element.getBoundingClientRect();
    for (const row of element.querySelectorAll(".jv-moment")) {
      const box = row.getBoundingClientRect();
      if (box.top >= top)
        return `${row.querySelector(".jv-moment-title")?.textContent} ${Math.round(box.top - top)}`;
    }
    return "";
  });

test.describe("a long timeline", () => {
  test.use({ viewport: VIEWPORTS.mobile });
  test.slow();

  test("draws what is on screen, loads the rest by itself or by button, and keeps its place", async ({
    page,
    data,
  }) => {
    const journal = await data.journal();
    const label = data.label("Long");
    const start = LONG_AGO;
    for (let from = 0; from < COUNT; from += 10)
      await Promise.all(
        Array.from({ length: 10 }, (_, offset) =>
          data.moment({
            journalId: journal.id,
            title: `${label} ${from + offset}`,
            loggedAt: new Date(start - (from + offset) * 43_200_000),
          }),
        ),
      );

    let broken = true;
    await page.route(/\/moments\?.*cursor/, (route) =>
      broken ? route.abort() : route.continue(),
    );
    await page.goto(`/journals/${journal.id}`);
    await expect(rows(page).first()).toContainText(`${label} 0`);
    const toEnd = () =>
      list(page).evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
    await toEnd();
    await expect(
      page.getByText("Older moments couldn’t be loaded."),
    ).toBeVisible({ timeout: 20_000 });
    broken = false;
    await page.getByRole("button", { name: "Load more" }).click();
    await expect
      .poll(async () => {
        await toEnd();
        return rows(page).last().textContent();
      })
      .toContain(`${label} ${COUNT - 1}`);
    await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(
      0,
    );
    expect(await rows(page).count()).toBeLessThan(COUNT / 2);

    // A day's heading stays at the top while its rows pass under it. Not every
    // position has one: between two days there is a gap.
    let top = 2000;
    await expect
      .poll(() => {
        top += 40;
        return list(page).evaluate((element, value) => {
          element.scrollTop = value;
          const box = element.getBoundingClientRect();
          return document.elementFromPoint(box.left + 30, box.top + 5)?.tagName;
        }, top);
      })
      .toBe("H2");

    const place = await firstRow(page);
    expect(place).toContain(label);
    await page
      .getByRole("link", { name: place.replace(/ -?\d+$/, "") })
      .first()
      .click();
    await expect(list(page)).toBeHidden();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect.poll(() => firstRow(page)).toBe(place);
    // It must still follow the scroll after it came back.
    await scrollTo(page, 0);
    await expect(rows(page).first()).toContainText(`${label} 0`);
    await expect(rows(page).first()).toBeInViewport();

    await page.goBack();
  });

  test("shows an entry after it was written", async ({ page, data }) => {
    const journal = await data.journal();
    const label = data.label("Reveal");
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        data.moment({
          journalId: journal.id,
          title: `${label} ${index}`,
          loggedAt: new Date(LONG_AGO - index * 86_400_000),
        }),
      ),
    );
    await page.goto(`/journals/${journal.id}`);
    await expect(rows(page).first()).toBeVisible();
    await scrollTo(page, 1200);
    await page.goto(`/journals/${journal.id}/new`);
    await page.getByLabel("Entry title").fill(`${label} new`);
    await page.locator(".ql-editor").click();
    await page.keyboard.type("Written on a phone.");
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: `${label} new` }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(
      page.getByRole("link", { name: `${label} new` }),
    ).toBeInViewport();
  });
});
