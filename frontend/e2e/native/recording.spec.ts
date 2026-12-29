import { expect, signIn, test } from "./support";

// Proves: Android is told to leave the microphone on for exactly as long as a
// voice note is recorded.
test("the phone knows when a voice note is being recorded", async ({
  page,
  data,
  journivUser,
  shell,
}) => {
  await data.journal();
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () =>
      new AudioContext().createMediaStreamDestination().stream;
  });
  await page.goto("/timeline");
  await signIn(page, journivUser);
  await expect(page.getByRole("region", { name: "Timeline" })).toBeVisible();
  await page.goto("/timeline/new");

  await page.getByRole("button", { name: "Voice note", exact: true }).click();
  await expect.poll(() => shell.isRecording).toBe(true);
  await page.getByRole("button", { name: "Stop" }).click();
  await expect.poll(() => shell.isRecording).toBe(false);
});
