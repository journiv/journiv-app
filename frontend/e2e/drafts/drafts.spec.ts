import { expect, test } from "../fixtures/test";
import { VIEWPORTS } from "../viewports";

test.describe("drafts", () => {
  test("a server draft is listed, reopened, and published", async ({
    page,
    data,
  }) => {
    const journal = await data.journal();
    const title = data.label("Half-finished entry");
    await data.draft({ journalId: journal.id, title, body: "First thoughts" });

    await page.goto("/timeline");
    await page.getByRole("link", { name: "Drafts", exact: true }).click();
    const drafts = page.getByRole("main", { name: "Drafts" });
    await drafts.getByRole("link", { name: title }).click();

    await expect(page.getByLabel("Entry title")).toHaveValue(title);
    await expect(page.getByRole("button", { name: /^Draft\./ })).toBeVisible();
    await page.getByRole("textbox", { name: "Entry body" }).click();
    await page.keyboard.type("More. ");
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();

    await page.goto("/drafts");
    await expect(drafts.getByRole("heading", { name: "Drafts" })).toBeVisible();
    await expect(
      drafts.getByRole("status", { name: "Loading drafts" }),
    ).toHaveCount(0);
    await expect(drafts.getByRole("link", { name: title })).toHaveCount(0);
  });

  test("a deleted draft is gone after a reload", async ({ page, data }) => {
    const journal = await data.journal();
    const title = data.label("Unwanted draft");
    const kept = data.label("Wanted draft");
    await data.draft({ journalId: journal.id, title });
    await data.draft({ journalId: journal.id, title: kept });

    await page.goto("/drafts");
    const drafts = page.getByRole("main", { name: "Drafts" });
    await drafts
      .getByRole("button", { name: `Delete draft: ${title}` })
      .click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Delete draft" })
      .click();
    // It closes only once the server has deleted the draft. Until then the list
    // behind it is hidden from role queries, so its rows prove nothing.
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(drafts.getByRole("link", { name: kept })).toBeVisible();
    await expect(drafts.getByRole("link", { name: title })).toHaveCount(0);

    await page.reload();
    await expect(drafts.getByRole("link", { name: kept })).toBeVisible();
    await expect(drafts.getByRole("link", { name: title })).toHaveCount(0);
  });

  test("writing left in the editor is found again from the list", async ({
    page,
    data,
  }) => {
    const journal = await data.journal();
    const body = data.label("Left without saving");

    await page.goto(`/journals/${journal.id}/new`);
    await page.getByRole("textbox", { name: "Entry body" }).click();
    await page.keyboard.type(body);
    await expect(page).toHaveURL((url) =>
      Boolean(url.searchParams.get("draft")),
    );

    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("link", { name: "Drafts", exact: true }).click();
    const drafts = page.getByRole("main", { name: "Drafts" });
    await drafts.getByRole("link", { name: body }).click();
    await page.getByRole("button", { name: "Recover" }).click();
    await expect(
      page.getByRole("textbox", { name: "Entry body" }),
    ).toContainText(body);
  });

  test.describe("on a phone", () => {
    test.use({ viewport: VIEWPORTS.mobile });

    test("long writing leaves Delete on screen and uncovered", async ({
      page,
      data,
    }) => {
      const journal = await data.journal();
      const body = "Something worth writing down at length ".repeat(4).trim();
      await data.draft({ journalId: journal.id, title: "", body });

      await page.goto("/drafts");
      const remove = page.getByRole("button", {
        name: /^Delete draft: Something worth/,
      });
      await expect(remove).toBeInViewport({ ratio: 1 });
      const title = await page
        .getByRole("main", { name: "Drafts" })
        .getByText(/^Something worth/)
        .boundingBox();
      const button = await remove.boundingBox();
      expect((title?.x ?? 0) + (title?.width ?? 0)).toBeLessThanOrEqual(
        button?.x ?? 0,
      );
    });
  });
});
