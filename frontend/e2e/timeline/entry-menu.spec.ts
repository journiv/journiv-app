import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures/test";
import { finger } from "../touch";
import { VIEWPORTS } from "../viewports";

/** Longer than a press and hold takes. */
const HELD = 800;

const row = (page: Page, title: string) =>
  page.locator(".jv-list .jv-moment", { hasText: title });
const sheet = (page: Page) => page.getByRole("dialog");
const scrollTop = (page: Page) =>
  page.locator(".jv-list").evaluate((element) => Math.round(element.scrollTop));

test.describe("the menu of a timeline entry, by touch", () => {
  test.use({ viewport: VIEWPORTS.mobile, hasTouch: true });

  test("opens when a finger rests on the row, and lifting it does nothing more", async ({
    page,
    data,
  }) => {
    const journal = await data.journal();
    const title = data.label("Hold");
    await data.moment({ journalId: journal.id, title });
    await page.goto(`/journals/${journal.id}`);
    const touch = await finger(page);

    await touch.down(row(page, title));
    await expect(sheet(page)).toBeVisible();
    await touch.up();
    await page.waitForTimeout(400);
    await expect(sheet(page)).toContainText(title);
    await expect(sheet(page).getByRole("button")).toHaveText([
      "Add to favorites",
      "Download PDF",
      "Delete entry…",
    ]);
    await expect(sheet(page).getByRole("link")).toHaveText(["Edit"]);
    await expect(page).toHaveURL(new RegExp(`/journals/${journal.id}(\\?|$)`));
    expect(
      await page.evaluate(() => window.getSelection()?.toString() ?? ""),
    ).toBe("");

    // A tap opens the entry, as before.
    await page.keyboard.press("Escape");
    await expect(sheet(page)).toBeHidden();
    await row(page, title).tap();
    await expect(page.locator(".jv-reader")).toContainText(title);
  });

  test("does not open while scrolling or for a quick or moving finger", async ({
    page,
    data,
  }) => {
    const journal = await data.journal();
    for (let n = 0; n < 12; n++)
      await data.moment({ journalId: journal.id, title: data.label(`S${n}!`) });
    await page.goto(`/journals/${journal.id}`);
    const middle = row(page, data.label("S8!"));
    const touch = await finger(page);

    await touch.down(middle);
    await touch.move({ y: -160 });
    await page.waitForTimeout(HELD);
    await expect(sheet(page)).toHaveCount(0);
    expect(await scrollTop(page)).toBeGreaterThan(60);
    await touch.up();

    // Rests a moment, then scrolls.
    await page.waitForTimeout(300);
    await touch.down(middle);
    await page.waitForTimeout(250);
    await touch.move({ y: 60 });
    await page.waitForTimeout(HELD);
    await touch.up();
    await expect(sheet(page)).toHaveCount(0);

    // Sideways, as a swipe back would.
    await page.waitForTimeout(300);
    await touch.down(middle);
    await touch.move({ x: 90 });
    await page.waitForTimeout(HELD);
    await touch.up();
    await expect(sheet(page)).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/journals/${journal.id}(\\?|$)`));
  });

  test("does each action and keeps the place in the list", async ({
    page,
    data,
  }) => {
    const journal = await data.journal();
    for (let n = 0; n < 24; n++)
      await data.moment({
        journalId: journal.id,
        title: data.label(`A${n}!`),
      });
    await page.goto(`/journals/${journal.id}`);
    const kept = data.label("A8!");
    await expect(row(page, data.label("A23!"))).toBeVisible();
    await expect
      .poll(async () => {
        await page.mouse.move(200, 500);
        await page.mouse.wheel(0, 300);
        return row(page, kept).count();
      })
      .toBe(1);
    await row(page, kept).evaluate((element) =>
      element.scrollIntoView({ block: "center" }),
    );
    await page.waitForTimeout(300);
    const before = await scrollTop(page);
    expect(before).toBeGreaterThan(300);
    const touch = await finger(page);
    const openMenu = async (title: string) => {
      // Not the one before, still on its way out.
      await expect(sheet(page)).toHaveCount(0);
      await touch.down(row(page, title));
      await expect(sheet(page)).toBeVisible();
      await touch.up();
    };

    await openMenu(kept);
    await sheet(page).getByRole("button", { name: "Add to favorites" }).tap();
    await expect(row(page, kept).getByLabel("Favorite")).toBeVisible();
    await expect(sheet(page)).toBeHidden();
    expect(await scrollTop(page)).toBe(before);
    await openMenu(kept);
    await sheet(page)
      .getByRole("button", { name: "Remove from favorites" })
      .tap();
    await expect(row(page, kept).getByLabel("Favorite")).toHaveCount(0);

    await openMenu(kept);
    const download = page.waitForEvent("download");
    await sheet(page).getByRole("button", { name: "Download PDF" }).tap();
    expect((await download).suggestedFilename()).toContain("A8!");
    expect(await scrollTop(page)).toBe(before);

    const gone = data.label("A7!");
    await openMenu(gone);
    await sheet(page).getByRole("button", { name: "Delete entry…" }).tap();
    const question = page.getByRole("dialog", { name: `Delete “${gone}”?` });
    await expect(question).toBeVisible();
    await question.getByRole("button", { name: "Delete entry" }).tap();
    await expect(question).toBeHidden();
    await expect(row(page, gone)).toHaveCount(0);
    await expect(row(page, kept)).toBeVisible();
    expect(Math.abs((await scrollTop(page)) - before)).toBeLessThan(5);

    await openMenu(kept);
    await sheet(page).getByRole("link", { name: "Edit" }).tap();
    await expect(page).toHaveURL(/\/edit(\?|$)/);
  });
});

test.describe("the menu of a timeline entry, by mouse and keyboard", () => {
  test("opens on right click, and with the keyboard returns to the row", async ({
    page,
    data,
  }) => {
    const journal = await data.journal();
    const title = data.label("Click");
    await data.moment({ journalId: journal.id, title });
    await page.goto(`/journals/${journal.id}`);
    const menu = page.getByRole("menu", { name: "Moment actions" });

    await row(page, title).click({
      button: "right",
      position: { x: 60, y: 30 },
    });
    await expect(menu.getByRole("menuitem")).toHaveText([
      "Add to favorites",
      "Edit",
      "Download PDF",
      "Delete entry…",
    ]);
    const box = await menu.boundingBox();
    const at = await row(page, title).boundingBox();
    expect(Math.abs((box?.x ?? 0) - (at?.x ?? 0) - 60)).toBeLessThan(12);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();

    // What browsers send for the menu key.
    await row(page, title).focus();
    await row(page, title).dispatchEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    await expect(menu).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(row(page, title)).toBeFocused();
  });
});
