import { expect, test } from "../fixtures/test";

test.describe("local editor drafts", () => {
  test("an unsaved draft is recovered after an accidental reload", async ({
    page,
    data,
  }) => {
    const journal = await data.journal();
    const title = data.label("Recovered draft");
    const body = data.label("Writing that survived the reload");

    await page.goto(`/journals/${journal.id}/new`);
    await page.getByLabel("Entry title").fill(title);
    const editor = page.getByRole("textbox", { name: "Entry body" });
    await editor.click();
    await page.keyboard.type(body);

    await expect(
      page.getByRole("button", {
        name: /^Unsaved\. Saved on this device, not in your journal yet\./,
      }),
    ).toBeVisible();
    await expect(page).toHaveURL((url) =>
      Boolean(url.searchParams.get("draft")),
    );

    page.once("dialog", (dialog) => void dialog.accept());
    await page.reload();

    await expect(
      page.getByText("You have writing that was never saved", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Recover" }).click();

    await expect(page.getByLabel("Entry title")).toHaveValue(title);
    await expect(
      page.getByRole("textbox", { name: "Entry body" }),
    ).toContainText(body);
  });

  /**
   * Local copies are written half a second after the last edit. Each of these
   * leaves well inside that, so what is found later was stored by leaving.
   */
  test.describe("leaving right after typing", () => {
    test("by a link keeps the last edits and stays left", async ({
      page,
      data,
    }) => {
      const journal = await data.journal();
      const title = data.label("Left at once");
      const body = data.label("The very last words");

      // Drafts takes longer to load than the debounce, as on a slow phone.
      await page.route(/DraftsPage/, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await route.continue();
      });
      await page.goto(`/journals/${journal.id}/new`);
      await page.getByLabel("Entry title").fill(title);
      await page.getByRole("textbox", { name: "Entry body" }).click();
      await page.keyboard.insertText(body);
      await page.getByRole("link", { name: "Drafts", exact: true }).click();
      await page.getByRole("button", { name: "Keep draft" }).click();

      const drafts = page.getByRole("main", { name: "Drafts" });
      await drafts.getByRole("link", { name: title }).click();
      await page.getByRole("button", { name: "Recover" }).click();
      await expect(
        page.getByRole("textbox", { name: "Entry body" }),
      ).toContainText(body);
    });

    test("by Back keeps the last edits to a saved entry", async ({
      page,
      data,
    }) => {
      const journal = await data.journal();
      const moment = await data.moment({
        journalId: journal.id,
        title: data.label("Saved entry"),
        body: "Saved words.",
      });
      const body = data.label("The very last words");

      await page.goto(`/timeline/${moment.id}`);
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await page.getByRole("textbox", { name: "Entry body" }).click();
      await page.keyboard.insertText(body);
      const editUrl = page.url();
      const question = page.getByRole("alertdialog", {
        name: "Leave without saving?",
      });

      // Staying leaves the address, and so a later Back, as they were.
      await page.evaluate(() => history.back());
      await question.getByRole("button", { name: "Keep editing" }).click();
      await expect(question).toHaveCount(0);
      await expect(page).toHaveURL(editUrl);

      await page.evaluate(() => history.back());
      await question.getByRole("button", { name: "Keep draft" }).click();
      await expect(page).not.toHaveURL(/edit/);
      await expect(
        page.getByRole("button", { name: "Edit", exact: true }),
      ).toBeVisible();

      await page.goto(`/timeline/${moment.id}/edit`);
      await page.getByRole("button", { name: "Recover" }).click();
      await expect(
        page.getByRole("textbox", { name: "Entry body" }),
      ).toContainText(body);
    });

    test("by closing the tab keeps the last edits", async ({
      page,
      context,
      data,
    }) => {
      const journal = await data.journal();
      const title = data.label("Closed at once");
      const body = data.label("The very last words");

      const tab = await context.newPage();
      await tab.goto(`/journals/${journal.id}/new`);
      await tab.getByLabel("Entry title").fill(title);
      await tab.getByRole("textbox", { name: "Entry body" }).click();
      tab.once("dialog", (dialog) => void dialog.accept());
      await tab.keyboard.insertText(body);
      const closed = tab.waitForEvent("close");
      await tab.close({ runBeforeUnload: true });
      await closed;

      await page.goto("/drafts");
      const drafts = page.getByRole("main", { name: "Drafts" });
      await drafts.getByRole("link", { name: title }).click();
      await page.getByRole("button", { name: "Recover" }).click();
      await expect(
        page.getByRole("textbox", { name: "Entry body" }),
      ).toContainText(body);
    });

    test("by Cancel still discards them", async ({ page, data }) => {
      const journal = await data.journal();
      const title = data.label("Thrown away");

      await page.goto(`/journals/${journal.id}/new`);
      await page.getByLabel("Entry title").fill(title);
      await page.getByRole("textbox", { name: "Entry body" }).click();
      await page.keyboard.insertText("Discarded words");
      await page.getByRole("button", { name: "Cancel" }).click();
      await page.getByRole("button", { name: "Discard" }).click();
      await expect(page).toHaveURL(
        (url) => url.pathname === `/journals/${journal.id}`,
      );

      await page.goto("/drafts");
      const drafts = page.getByRole("main", { name: "Drafts" });
      await expect(
        drafts.getByRole("status", { name: "Loading drafts" }),
      ).toHaveCount(0);
      await expect(drafts.getByRole("link", { name: title })).toHaveCount(0);
    });

    test("by Back can discard a new entry", async ({ page, data }) => {
      const journal = await data.journal();
      const title = data.label("Not kept");

      await page.goto(`/journals/${journal.id}`);
      await page
        .getByRole("link", { name: "New entry", exact: true })
        .or(page.getByRole("button", { name: "New entry", exact: true }))
        .first()
        .click();
      await page.getByLabel("Entry title").fill(title);
      // Stored, and its id is in the address, before Back is pressed.
      await expect(page).toHaveURL(/draft=/);
      await page.evaluate(() => history.back());
      await page.getByRole("button", { name: "Discard" }).click();
      await expect(page).toHaveURL(
        (url) => url.pathname === `/journals/${journal.id}`,
      );
      await page.goto("/drafts");
      const drafts = page.getByRole("main", { name: "Drafts" });
      await expect(
        drafts.getByRole("status", { name: "Loading drafts" }),
      ).toHaveCount(0);
      await expect(drafts.getByRole("link", { name: title })).toHaveCount(0);
    });
  });
});
