import { expect, test } from "../fixtures/test";

test("a voice note is offered to other tabs only once its tab is gone", async ({
  page,
  context,
  data,
}) => {
  await data.journal();
  // No microphone is needed: silence from Web Audio is recorded instead.
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () =>
      new AudioContext().createMediaStreamDestination().stream;
  });
  await page.goto("/timeline/new");
  await page.getByRole("button", { name: "Voice note" }).click();
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  const locks = () =>
    page.evaluate(async () => (await navigator.locks.query()).held?.length);
  await expect.poll(locks).toBe(1);

  const other = await context.newPage();
  await other.goto("/drafts");
  // Another test with the same account may have left a draft of its own.
  const loaded = other.getByRole("list", { name: "Drafts" });
  await expect(loaded.or(other.getByText("No drafts"))).toBeVisible();
  await expect(other.getByRole("link", { name: /Voice note/ })).toHaveCount(0);

  await page.close();
  await other.reload();
  await expect(other.getByRole("link", { name: /Voice note/ })).toBeVisible();
});

test("a voice note is offered to other tabs once its editor is closed", async ({
  page,
  context,
  data,
}) => {
  const journal = await data.journal();
  const moment = await data.moment({ journalId: journal.id });
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () =>
      new AudioContext().createMediaStreamDestination().stream;
  });
  const edit = `/timeline/${moment.id}/edit`;
  await page.goto(edit);
  await page.getByRole("button", { name: "Voice note" }).click();
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  const locks = () =>
    page.evaluate(async () => (await navigator.locks.query()).held?.length);
  await expect.poll(locks).toBe(1);

  // Cancel keeps what was recorded for the next time this entry is edited.
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Leave" }).click();
  await expect(page).not.toHaveURL(/edit/);
  await expect.poll(locks).toBe(0);
  const other = await context.newPage();
  await other.goto(edit);
  await expect(other.getByText(/voice note from/i)).toBeVisible();
});
