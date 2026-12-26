import type { Page } from "@playwright/test";
import { expect, shellEvent, signIn, test } from "./support";

const recording = (page: Page) => page.getByRole("button", { name: "Stop" });

test.beforeEach(async ({ page, data, journivUser }) => {
  await data.journal();
  // No microphone is needed: silence from Web Audio is recorded instead.
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () =>
      new AudioContext().createMediaStreamDestination().stream;
  });
  await page.goto("/timeline");
  await signIn(page, journivUser);
  await expect(page.getByRole("region", { name: "Timeline" })).toBeVisible();
});

// Proves: Siri can start a voice note in an app that was closed, once only.
test("a shortcut opens the app and starts a voice note", async ({
  page,
  shell,
}) => {
  shell.launchAction = "newVoiceNote";
  await page.goto("/");
  await expect(recording(page)).toBeVisible();
  await expect(page).toHaveURL(/\/timeline\/new/);

  page.on("dialog", (dialog) => dialog.accept());
  await page.reload();
  await expect(page.getByRole("button", { name: "Voice note" })).toBeVisible();
  await expect(recording(page)).toHaveCount(0);
});

// Proves: a shortcut works while the app is open, and doesn't lose an entry
// that is being written.
test("a shortcut adds its voice note to the entry being written", async ({
  page,
  shell,
}) => {
  shell.launchAction = "newEntry";
  await shellEvent(page, "JournivShell.launchAction");
  await expect(page).toHaveURL(/\/timeline\/new/);
  await expect(recording(page)).toHaveCount(0);
  await page.getByPlaceholder(/title/i).fill("A walk");

  shell.launchAction = "newVoiceNote";
  await shellEvent(page, "JournivShell.launchAction");
  await expect(recording(page)).toBeVisible();
  await expect(page.getByPlaceholder(/title/i)).toHaveValue("A walk");
});

// Proves: a shortcut asks before leaving an entry with unsaved changes, and
// doesn't record into it if the writer stays.
test("a shortcut doesn’t throw away changes to an entry", async ({
  page,
  data,
  shell,
}) => {
  const title = page.getByPlaceholder(/title/i);
  const journal = await data.journal();
  const moment = await data.moment({ journalId: journal.id });
  await page.goto(`/timeline/${moment.id}/edit`);
  await title.fill("A longer walk");

  const answer = (name: string) => page.getByRole("button", { name }).click();
  shell.launchAction = "newVoiceNote";
  await shellEvent(page, "JournivShell.launchAction");
  await answer("Keep editing");
  await expect(page).toHaveURL(/\/edit/);
  await expect(title).toHaveValue("A longer walk");
  await expect(recording(page)).toHaveCount(0);

  shell.launchAction = "newVoiceNote";
  await shellEvent(page, "JournivShell.launchAction");
  await answer("Discard");
  await expect(recording(page)).toBeVisible();
  await expect(page).toHaveURL(/\/timeline\/new/);
});

// Proves: the microphone never starts by itself long after it was asked for.
test("a shortcut that took too long opens the entry without recording", async ({
  page,
  shell,
}) => {
  shell.launchAction = "newVoiceNote";
  shell.launchActionAge = 60_000;
  await page.goto("/");
  await expect(page).toHaveURL(/\/timeline\/new/);
  await expect(page.getByRole("button", { name: "Voice note" })).toBeVisible();
  await expect(recording(page)).toHaveCount(0);

  shell.launchAction = "newVoiceNote";
  shell.launchActionAge = 0;
  await shellEvent(page, "JournivShell.launchAction");
  await expect(recording(page)).toBeVisible();
});
