import { expect, test } from "../fixtures/test";

test.describe("settings · PDF export", () => {
  test("exports one journal as a bare PDF the signed link serves as application/pdf", async ({
    page,
    data,
  }) => {
    const journal = await data.journal({ title: data.label("PDF journal") });
    await data.moment({
      journalId: journal.id,
      title: data.label("First entry"),
      body: "Written to be printed.",
    });

    await page.goto("/settings/data/export");
    await page.getByRole("radio", { name: /PDF/ }).click();
    await page.getByRole("radio", { name: /Choose journals/ }).click();
    await page.getByRole("checkbox", { name: journal.title }).click();
    await page.getByRole("button", { name: "Create export" }).click();

    // One journal is one file: a bare .pdf, not an archive.
    const download = page
      .getByRole("status")
      .filter({ hasText: "Your export is ready" })
      .getByRole("button", { name: "Download PDF" });
    await expect(download).toBeVisible();

    const href = await download.getAttribute("href");
    expect(href).toBeTruthy();
    const file = await page.request.get(href as string);
    expect(file.status()).toBe(200);
    expect(file.headers()["content-type"]).toBe("application/pdf");
    expect((await file.body()).subarray(0, 4).toString()).toBe("%PDF");
  });

  test("offers Moments without an entry only under Everything", async ({
    page,
  }) => {
    await page.goto("/settings/data/export");
    const entryless = page.getByRole("switch", {
      name: "Include Moments without an entry",
    });

    await expect(entryless).toHaveCount(0);
    await page.getByRole("radio", { name: /PDF/ }).click();
    await expect(entryless).toBeVisible();
    await expect(entryless).not.toBeChecked();

    await page.getByRole("radio", { name: /Choose journals/ }).click();
    await expect(entryless).toHaveCount(0);
  });
});
