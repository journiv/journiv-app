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
  await expect(other.getByText("No drafts")).toBeVisible();

  await page.close();
  await other.reload();
  await expect(other.getByRole("link", { name: /Voice note/ })).toBeVisible();
});
