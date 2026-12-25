import { expect, signIn, test } from "./support";

// Proves: an unsent draft survives the phone clearing everything the page
// stored, and one that was saved to the journal does not come back.
test("brings back a draft after the phone cleared the page's storage", async ({
  page,
  data,
  journivUser,
  shell,
}) => {
  const journal = await data.journal();
  const text = data.label("Written offline");
  const copies = () =>
    [...shell.files].filter(([path]) => path.startsWith("drafts/"));

  await page.goto(`/journals/${journal.id}/new`);
  await signIn(page, journivUser);
  await page.getByRole("textbox", { name: "Entry body" }).click();
  await page.keyboard.type(text);
  await expect
    .poll(() => copies().map(([, content]) => content.toString()))
    .toEqual([expect.stringContaining(text)]);

  // Leaves the app's page first, so nothing holds the storage open.
  await page.goto("about:blank");
  const client = await page.context().newCDPSession(page);
  await client.send("Storage.clearDataForOrigin", {
    origin: new URL(test.info().project.use.baseURL ?? "").origin,
    storageTypes: "indexeddb,local_storage",
  });

  await page.goto("/drafts");
  await page.getByText(text).first().click();
  await page.getByRole("button", { name: "Recover" }).click();
  const editor = page.getByRole("textbox", { name: "Entry body" });
  await expect(editor).toContainText(text);

  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(editor).toBeHidden();
  await expect.poll(() => copies().length).toBe(0);
});
