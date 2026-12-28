import type { Page } from "@playwright/test";
import { expect, signIn, test } from "./support";

test.use({ platform: "ios" });

const words = "We walked to the lake.";

test.beforeEach(async ({ page, data, journivUser }) => {
  await data.journal();
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      // A tone: a silent recording this short has no data at all.
      const context = new AudioContext();
      const microphone = context.createMediaStreamDestination();
      const tone = context.createOscillator();
      tone.connect(microphone);
      tone.start();
      return microphone.stream;
    };
  });
  await page.goto("/timeline");
  await signIn(page, journivUser);
  await expect(page.getByRole("region", { name: "Timeline" })).toBeVisible();
  await page.goto("/timeline/new");
});

async function record(page: Page) {
  await page.getByRole("button", { name: "Voice note", exact: true }).click();
  await expect(page.getByRole("timer")).toHaveText("0:01");
  await page.getByRole("button", { name: "Stop" }).click();
}

// Proves: what was said is offered as text, goes into the entry only on a tap,
// and is saved with it. No copy of the recording stays in the app's cache.
test("a voice note’s text can be added to the entry", async ({
  page,
  shell,
}) => {
  shell.speech = { installed: ["en-US"], text: words };
  const writing = page.locator(".ql-editor");
  await writing.click();
  await page.keyboard.type("Sunday.");
  await record(page);

  await expect(page.getByText(words)).toBeVisible();
  await expect(writing).toHaveText("Sunday.");
  await page
    .getByRole("region", { name: "Voice note" })
    .getByRole("button", { name: "Add to entry" })
    .click();
  await expect(writing).toHaveText(`Sunday. ${words}`);
  expect([...shell.files.keys()].join()).not.toContain("speech/");

  // Done is refused while the recording uploads.
  await expect(
    page.getByRole("button", { name: /^Play Recording/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page).not.toHaveURL(/\/(new|edit)/);
  await expect(page.locator(".ql-editor")).toHaveText(`Sunday. ${words}`);
});

// Proves: nothing is downloaded from Apple without a yes.
test("a missing language is downloaded only after asking", async ({
  page,
  shell,
}) => {
  shell.speech = { installed: [], text: words };
  await record(page);
  const download = page.getByRole("button", { name: "Download", exact: true });
  await expect(download).toBeVisible();
  expect(shell.speech.installed).toEqual([]);
  await download.click();
  await expect(page.getByText(words)).toBeVisible();
  expect(shell.speech.installed).toEqual(["en-US"]);
});
