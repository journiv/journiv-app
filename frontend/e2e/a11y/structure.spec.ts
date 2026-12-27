import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures/test";
import { VIEWPORTS } from "../viewports";

const SCREENS = [
  "/timeline",
  "/timeline?view=calendar",
  "/timeline?view=media",
  "/journals",
  "/insights",
  "/drafts",
  "/favorites",
  "/atlas",
  "/library/tags",
  "/library/prompts",
  "/settings/journaling/people",
  "/settings/profile",
  "/timeline/new",
  "/no-such-page",
];

/** What someone using a screen reader jumps to. Hidden elements don't count. */
async function expectOneHeadingAndMain(page: Page, path: string) {
  await expect(
    page.getByRole("heading", { level: 1 }),
    `main heading of ${path}`,
  ).toHaveCount(1);
  await expect(page.getByRole("main"), `main area of ${path}`).toHaveCount(1);
}

for (const [name, viewport] of Object.entries(VIEWPORTS)) {
  test.describe(`at the ${name} width`, () => {
    test.use({ viewport });

    // Proves: every screen can be found by its heading and its main area.
    test("a screen has one main heading and one main area", async ({
      page,
      data,
    }) => {
      const journal = await data.journal();
      const moment = await data.moment({ journalId: journal.id });
      for (const path of [
        ...SCREENS,
        ...(name === "mobile" ? ["/more", "/settings"] : []),
        `/journals/${journal.id}`,
        `/timeline/${moment.id}`,
        `/timeline/${moment.id}/edit`,
      ]) {
        await page.goto(path);
        await expectOneHeadingAndMain(page, path);
      }
    });

    // Proves: what is behind Settings, a form or a question can neither be read
    // nor reached with the keyboard. The calendar is behind them on purpose: it
    // announces its month, which used to keep the page readable.
    test("the page behind a dialog is out of reach", async ({ page, data }) => {
      await data.journal();
      const expectAlone = async (role: "dialog" | "alertdialog") => {
        const dialog = page.getByRole(role);
        await expect(dialog).toHaveCount(1);
        const inside = await dialog
          .getByRole("button")
          .or(dialog.getByRole("link"))
          .count();
        await expect(
          page.getByRole("button").or(page.getByRole("link")),
        ).toHaveCount(inside);
        for (let i = 0; i < 12; i++) {
          await page.keyboard.press("Tab");
          await expect(dialog.locator(":focus")).toHaveCount(1);
        }
      };

      await page.goto("/timeline?view=calendar");
      await expect(page.getByLabel("Year")).toBeVisible();
      await page.evaluate(() => {
        history.pushState({}, "", "/settings/profile");
        dispatchEvent(new PopStateEvent("popstate"));
      });
      await expect(page.getByLabel("Display name")).toBeVisible();
      await expectAlone("dialog");

      await page.goto("/journals");
      await page.getByRole("button", { name: "New journal" }).click();
      await expect(page.getByLabel("Title")).toBeVisible();
      await expectAlone("dialog");

      await page.goto("/timeline/new");
      await page.getByLabel("Entry title").fill("Unsaved");
      await page.getByRole("button", { name: "Cancel" }).click();
      // A sheet on phones, a question box elsewhere.
      await expectAlone(name === "mobile" ? "dialog" : "alertdialog");
    });
  });
}

// Proves: a photo, which nobody described, is not read out as nothing.
test("a photo says where it is from", async ({ page, data }) => {
  const journal = await data.journal();
  const moment = await data.moment({ journalId: journal.id });
  await page.goto(`/timeline/${moment.id}/edit`);
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({
      name: "dot.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    });
  await expect(
    page
      .getByRole("textbox", { name: "Entry body" })
      .getByRole("img", { name: "Photo" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(
    page.getByRole("button", { name: /^Photo from .*\d{4}$/ }),
  ).toBeVisible();
});
