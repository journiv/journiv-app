import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures/test";
import { VIEWPORTS } from "../viewports";

/** This browser's local drafts, which are written shortly after an edit. */
const storedDrafts = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        const open = indexedDB.open("journiv");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const all = open.result
            .transaction("editorDrafts")
            .objectStore("editorDrafts")
            .getAll();
          all.onerror = () => reject(all.error);
          all.onsuccess = () => {
            open.result.close();
            resolve(JSON.stringify(all.result));
          };
        };
      }),
  );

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

    await page.getByRole("link", { name: "Drafts", exact: true }).click();
    await page.getByRole("button", { name: "Keep draft" }).click();
    const drafts = page.getByRole("main", { name: "Drafts" });
    await drafts.getByRole("link", { name: body }).click();
    await expect(
      page.getByRole("textbox", { name: "Entry body" }),
    ).toContainText(body);

    // Nothing was changed, so nothing is asked and the draft stays.
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page).toHaveURL(/\/drafts/);
    await expect(drafts.getByRole("link", { name: body })).toBeVisible();
  });

  test("Cancel on a changed draft keeps it and returns to the list", async ({
    page,
    data,
  }) => {
    const journal = await data.journal();
    const body = data.label("Photo and words");

    await page.goto(`/journals/${journal.id}/new`);
    const editor = page.getByRole("textbox", { name: "Entry body" });
    await editor.click();
    await page.keyboard.type(body);
    // Attaching a photo is what gives the draft a server Entry to lose.
    const created = page.waitForResponse(
      (response) =>
        response.url().includes("/entries/draft") &&
        response.request().method() === "POST",
    );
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
    const { id } = (await (await created).json()) as { id: string };
    const photo = editor.locator("img:not(.jv-upload__preview)");
    await expect(photo).toBeVisible();
    await expect.poll(() => storedDrafts(page)).toContain('{"image":');

    await page.getByRole("link", { name: "Drafts", exact: true }).click();
    await page.getByRole("button", { name: "Keep draft" }).click();
    const drafts = page.getByRole("main", { name: "Drafts" });
    await drafts.getByRole("link", { name: body }).click();
    await editor.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" and an unwanted edit");
    let deleted = false;
    page.on("request", (request) => {
      if (request.method() === "DELETE") deleted = true;
    });
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Discard" }).click();

    await expect(page).toHaveURL(/\/drafts/);
    await expect(drafts.getByRole("link", { name: body })).toBeVisible();
    expect(deleted).toBe(false);

    // The writing is as it was when the draft was opened, photo included.
    await page.reload();
    await drafts.getByRole("link", { name: body }).click();
    await expect(editor).toContainText(body);
    await expect(editor).not.toContainText("unwanted");
    await expect(photo).toBeVisible();

    // Still the same server draft, so Done publishes it rather than a copy.
    const saved = page.waitForResponse(
      (response) =>
        response.url().includes("/moments/") &&
        response.request().method() === "PUT",
    );
    await page.getByRole("button", { name: "Done", exact: true }).click();
    const moment = (await (await saved).json()) as { entry: { id: string } };
    expect(moment.entry.id).toBe(id);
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
