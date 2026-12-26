import type { Page } from "@playwright/test";
import { uploadMediaApiV1MediaUploadPost } from "@/api/generated/sdk.gen";
import type { Client } from "@/api/generated/client";
import { PLACE_NAMES, photoWithPlace } from "@/lib/photoWithPlace.fixture";
import { videoWithPlace } from "@/lib/videoWithPlace.fixture";
import { VIEWPORTS } from "../viewports";
import { APP_ORIGIN, expect, signIn, test } from "./support";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

async function upload(
  api: Client,
  momentId: string,
  name: string,
  bytes: Uint8Array<ArrayBuffer> = new Uint8Array(PNG),
  type = "image/png",
) {
  const { error } = await uploadMediaApiV1MediaUploadPost({
    client: api,
    body: {
      file: new File([bytes], name, { type }),
      moment_id: momentId,
    },
  });
  expect(error).toBeUndefined();
}

const viewer = (page: Page) =>
  page.getByRole("dialog", { name: "Media viewer" });

test.describe("sharing from the viewer", () => {
  test.use({ viewport: VIEWPORTS.mobile });

  test("hands the file to the share sheet, and says what went wrong", async ({
    page,
    shell,
    data,
    api,
    journivUser,
  }) => {
    const journal = await data.journal();
    const moment = await data.moment({ journalId: journal.id });
    await upload(api, moment.id, "Lake at dawn.png");
    await page.goto(APP_ORIGIN);
    await signIn(page, journivUser);
    await expect(page.locator(".jv-moment").first()).toBeVisible();
    await page.goto(`${APP_ORIGIN}/timeline/${moment.id}`);
    await page.getByRole("button", { name: /^Photo/ }).click();
    const share = viewer(page).getByRole("button", { name: "Share" });
    const said = viewer(page).getByRole("status");

    await share.click();
    await expect
      .poll(() => shell.shared.get("Lake at dawn.png")?.equals(PNG))
      .toBe(true);
    await expect(said).toBeEmpty();

    // Closing the sheet is a choice, on either platform's words.
    shell.shared.clear();
    for (const words of ["Share canceled", "Share cancelled"]) {
      shell.failNext("Share.share", words);
      await share.click();
      await expect.poll(() => shell.failing.size).toBe(0);
      await page.waitForTimeout(200);
      await expect(said).toBeEmpty();
    }

    shell.failNext("Share.share", "No app can open this file");
    await share.click();
    await expect(said).toHaveText("This file couldn’t be shared. Try again.");
    // What can't be shared is not left behind.
    expect(
      [...shell.files.keys()].filter((f) => f.startsWith("downloads/")),
    ).toHaveLength(3);

    await page.route(/\/media\/[^/]+\/sign$/, (route) =>
      route.fulfill({ status: 404, json: { detail: "Media not found" } }),
    );
    await share.click();
    await expect(said).toHaveText("This file is no longer on the server.");
    await page.unrouteAll();
    await page.route(/\/media\/[^/]+\/sign$/, (route) => route.abort());
    await share.click();
    await expect(said).toContainText("There is no connection");
    expect(shell.shared.size).toBe(0);
  });

  test("leaves out where the photo was taken", async ({
    page,
    shell,
    data,
    api,
    journivUser,
  }) => {
    const journal = await data.journal();
    const moment = await data.moment({ journalId: journal.id });
    const original = photoWithPlace();
    await upload(api, moment.id, "Walk.jpg", original, "image/jpeg");
    await page.goto(APP_ORIGIN);
    await signIn(page, journivUser);
    await expect(page.locator(".jv-moment").first()).toBeVisible();
    await page.goto(`${APP_ORIGIN}/timeline/${moment.id}`);
    await page.getByRole("button", { name: /^Photo/ }).click();
    await viewer(page).getByRole("button", { name: "Share" }).click();
    await expect.poll(() => shell.shared.has("Walk.jpg")).toBe(true);
    const shared = shell.shared.get("Walk.jpg");
    expect(shared).toHaveLength(original.length);
    for (const name of PLACE_NAMES) expect(shared?.includes(name)).toBe(false);
  });

  test("leaves out where a video was taken, or asks", async ({
    page,
    shell,
    data,
    api,
    journivUser,
  }) => {
    const journal = await data.journal();
    const moment = await data.moment({ journalId: journal.id });
    const original = videoWithPlace();
    await upload(api, moment.id, "Waves.mp4", original, "video/mp4");
    await page.goto(APP_ORIGIN);
    await signIn(page, journivUser);
    await expect(page.locator(".jv-moment").first()).toBeVisible();
    await page.goto(`${APP_ORIGIN}/timeline/${moment.id}`);
    await page.getByRole("button", { name: "Open video full screen" }).click();
    const share = viewer(page).getByRole("button", { name: "Share" });
    const copies = () =>
      [...shell.files.keys()].filter((f) => f.startsWith("downloads/")).length;

    await share.click();
    await expect.poll(() => shell.shared.has("Waves.mp4")).toBe(true);
    const shared = shell.shared.get("Waves.mp4");
    expect(shared).toHaveLength(original.length);
    expect(Buffer.from(original).includes("+10.3417")).toBe(true);
    expect(shared?.includes("+10.3417")).toBe(false);
    expect(shared?.includes("2024-05-01")).toBe(true);

    // One it can't read: the person decides.
    shell.shared.clear();
    shell.answerDownloadsWith(Buffer.from("RIFF, or another kind of video"));
    const before = copies();
    const question = page.getByRole("alertdialog", {
      name: "This video may say where it was taken",
    });
    for (const refuse of [
      () => question.getByRole("button", { name: "Cancel" }).click(),
      () => page.keyboard.press("Escape"),
    ]) {
      await share.click();
      await expect(question.getByRole("button").first()).toBeFocused();
      expect(copies()).toBe(before + 1);
      await refuse();
      await expect(question).toHaveCount(0);
      await expect.poll(copies).toBe(before);
      await expect(share).toBeFocused();
      await expect(viewer(page).getByRole("status")).toBeEmpty();
    }
    expect(shell.shared.size).toBe(0);
    await share.click();
    await question.getByRole("button", { name: "Share anyway" }).click();
    await expect.poll(() => shell.shared.has("Waves.mp4")).toBe(true);

    // Closing the viewer is a no as well.
    shell.shared.clear();
    const kept = copies();
    await share.click();
    await expect(question).toBeVisible();
    await viewer(page).getByRole("button", { name: "Close" }).click();
    await expect(viewer(page)).toHaveCount(0);
    await expect.poll(copies).toBe(kept);
    expect(shell.shared.size).toBe(0);
  });

  test("opens and shares an iPhone's MOV", async ({
    page,
    shell,
    data,
    api,
    journivUser,
  }) => {
    const journal = await data.journal();
    const moment = await data.moment({ journalId: journal.id });
    const mov = videoWithPlace();
    mov.set(new TextEncoder().encode("qt  "), 8);
    await upload(api, moment.id, "Waves.mov", mov, "video/quicktime");
    await page.goto(APP_ORIGIN);
    await signIn(page, journivUser);
    await expect(page.locator(".jv-moment").first()).toBeVisible();
    await page.goto(`${APP_ORIGIN}/timeline/${moment.id}`);
    await page.getByRole("button", { name: "Open video full screen" }).click();

    await expect
      .poll(() =>
        viewer(page)
          .locator("video")
          .evaluate((video: HTMLVideoElement) => video.videoWidth),
      )
      .toBe(32);
    await viewer(page).getByRole("button", { name: "Share" }).click();
    await expect.poll(() => shell.shared.has("Waves.mov")).toBe(true);
    expect(shell.shared.get("Waves.mov")?.includes("+10.3417")).toBe(false);
  });
});
