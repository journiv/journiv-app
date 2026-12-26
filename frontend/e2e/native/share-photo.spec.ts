import type { Page } from "@playwright/test";
import { uploadMediaApiV1MediaUploadPost } from "@/api/generated/sdk.gen";
import type { Client } from "@/api/generated/client";
import { PLACE_NAMES, photoWithPlace } from "@/lib/photoWithPlace.fixture";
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

test.describe("sharing a photo from the viewer", () => {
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
    await page.getByRole("button", { name: "View photo" }).click();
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
    await page.getByRole("button", { name: "View photo" }).click();
    await viewer(page).getByRole("button", { name: "Share" }).click();
    await expect.poll(() => shell.shared.has("Walk.jpg")).toBe(true);
    const shared = shell.shared.get("Walk.jpg");
    expect(shared).toHaveLength(original.length);
    for (const name of PLACE_NAMES) expect(shared?.includes(name)).toBe(false);
  });
});
