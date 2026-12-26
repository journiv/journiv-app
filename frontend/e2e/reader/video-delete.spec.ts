import type { Client } from "@/api/generated/client";
import {
  getMomentMediaApiV1MomentsMomentIdMediaGet,
  uploadMediaApiV1MediaUploadPost,
} from "@/api/generated";
import type { MomentMediaResponse } from "@/api/generated/types.gen";
import { expect, test } from "../fixtures/test";

// One second of 16×16 black, encoded with `ffmpeg -f lavfi -i
// color=c=black:s=16x16:r=5 -t 1 -c:v libvpx -b:v 20k -metadata
// title=clip-00000000 -f webm`. VP8 because the Chromium that Playwright
// ships decodes it; a codec it cannot decode makes every `<video>` fail to
// load, and the gallery then shows "Media unavailable". Real enough for the
// sniffing, stream probe and duration without a binary fixture in the
// repository.
const BLACK_WEBM = Buffer.from(
  "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAJTEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHmTbuMU6uEElTDZ1OsggEzTbuMU6uEHFO7a1OsggI97AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmwCrXsYMPQkB7qY1jbGlwLTAwMDAwMDAwTYCMTGF2ZjYxLjcuMTAzV0GMTGF2ZjYxLjcuMTAzRImIQI9AAAAAAAAWVK5ryK4BAAAAAAAAP9eBAXPFiL4jdZbHpofFnIEAIrWcg3VuZIiBAIaFVl9WUDiDgQEj44OEC+vCAOCQsIEQuoEQmoECVbCEVbmBARJUw2f7c3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2MS43LjEwM3Nz1mPAi2PFiL4jdZbHpofFZ8ihRaOHRU5DT0RFUkSHlExhdmM2MS4xOS4xMDEgbGlidnB4Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMS4wMDAwMDAwMDAAH0O2dUCE54EAo6OBAACAEAIAnQEqEAAQAABHCIWFiIWEiAICAAwNYAD+/6tQgKOVgQDIALEBAAEQEAAYABhYL/QACAAAo5WBAZAAsQEAARAQABgAGFgv9AAIAACjlYECWACxAQABEBAAGAAYWC/0AAgAAKOVgQMgALEBAAEQEAAYABhYL/QACAAAHFO7a5G7j7OBALeK94EB8YIBs/CBAw==",
  "base64",
);

async function listMedia(
  api: Client,
  momentId: string,
): Promise<MomentMediaResponse[]> {
  const result = await getMomentMediaApiV1MomentsMomentIdMediaGet({
    client: api,
    path: { moment_id: momentId },
  });
  if (result.error !== undefined || !result.data)
    throw new Error(
      `[e2e] GET /api/v1/moments/${momentId}/media returned HTTP ${result.response?.status}`,
    );
  return result.data;
}

let videoCounter = 0;

/** Uploads a video and waits until the backend has finished processing it, so
 *  the reader offers it for deletion. The backend deduplicates a user's uploads
 *  by checksum and keeps one copy per moment, so each video gets its own
 *  title tag, rewritten in place at the same length. */
async function attachVideo(
  api: Client,
  momentId: string,
  altText?: string,
): Promise<string> {
  videoCounter += 1;
  const bytes = Buffer.from(BLACK_WEBM);
  bytes.write(
    `clip-${String(videoCounter).padStart(8, "0")}`,
    bytes.indexOf("clip-00000000"),
    "latin1",
  );
  const uploaded = await uploadMediaApiV1MediaUploadPost({
    client: api,
    body: {
      file: new File([bytes], "clip.webm", { type: "video/webm" }),
      moment_id: momentId,
      ...(altText ? { alt_text: altText } : {}),
    },
  });
  if (uploaded.error !== undefined || !uploaded.data)
    throw new Error(
      `[e2e] POST /api/v1/media/upload returned HTTP ${uploaded.response?.status}: ${JSON.stringify(uploaded.error)}`,
    );
  const mediaId = uploaded.data.id;
  await expect
    .poll(
      async () =>
        (await listMedia(api, momentId)).find((item) => item.id === mediaId)
          ?.upload_status,
      { timeout: 30_000 },
    )
    .toBe("completed");
  return mediaId;
}

const isDelete = (response: {
  url(): string;
  request(): { method(): string };
}) =>
  response.request().method() === "DELETE" &&
  new URL(response.url()).pathname.startsWith("/api/v1/media/");

test.describe("deleting a video", () => {
  test("from the reader removes the only video and its menu action", async ({
    page,
    api,
    data,
  }) => {
    const journal = await data.journal();
    const moment = await data.moment({ journalId: journal.id });
    await attachVideo(api, moment.id);

    await page.goto(`/journals/${journal.id}/${moment.id}`);
    const expand = page.getByRole("button", { name: "Open video full screen" });
    await expect(expand).toBeVisible();

    await page.getByRole("button", { name: "Moment actions" }).click();
    await page.getByRole("menuitem", { name: "Delete video…" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("Delete this video?");
    const deleted = page.waitForResponse(isDelete);
    await dialog.getByRole("button", { name: "Delete video" }).click();
    expect((await deleted).ok()).toBe(true);

    await expect(dialog).toBeHidden();
    // The dialog closes after the Moment refetch, so the video is already gone.
    expect(await expand.count()).toBe(0);
    await expect(page.getByText("Media couldn’t be loaded")).toHaveCount(0);

    await page.getByRole("button", { name: "Moment actions" }).click();
    await expect(
      page.getByRole("menuitem", { name: /Delete video/ }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");

    expect(await listMedia(api, moment.id)).toEqual([]);
  });

  test("from the reader names each video when there are several", async ({
    page,
    api,
    data,
  }) => {
    const journal = await data.journal();
    const moment = await data.moment({ journalId: journal.id });
    await attachVideo(api, moment.id, "Ferry leaving");
    await attachVideo(api, moment.id);

    await page.goto(`/journals/${journal.id}/${moment.id}`);
    const expand = page.getByRole("button", { name: "Open video full screen" });
    await expect(expand).toHaveCount(2);

    await page.getByRole("button", { name: "Moment actions" }).click();
    await expect(
      page.getByRole("menuitem", { name: "Delete video 1 (Ferry leaving)…" }),
    ).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: /^Delete video 2 \(\d:\d\d\)…$/ }),
    ).toBeVisible();
    await page
      .getByRole("menuitem", { name: "Delete video 1 (Ferry leaving)…" })
      .click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("Delete video 1 (Ferry leaving)?");
    const deleted = page.waitForResponse(isDelete);
    await dialog.getByRole("button", { name: "Delete video" }).click();
    expect((await deleted).ok()).toBe(true);

    await expect(expand).toHaveCount(1);
    await page.getByRole("button", { name: "Moment actions" }).click();
    await expect(
      page.getByRole("menuitem", { name: "Delete video…" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    const remaining = await listMedia(api, moment.id);
    expect(remaining).toHaveLength(1);
    expect(remaining[0].alt_text ?? null).toBeNull();
  });
});

// Proves: the player's controls, at the bottom of the video, aren't cut off.
// The preview the server makes is square, whatever the shape of the video.
test("a wide video fits the frame it is shown in", async ({
  page,
  api,
  data,
}) => {
  const journal = await data.journal();
  const moment = await data.moment({ journalId: journal.id });
  await attachVideo(api, moment.id);
  await page.route(`**/moments/${moment.id}/media`, async (route) => {
    const response = await route.fetch();
    const items: MomentMediaResponse[] = await response.json();
    await route.fulfill({
      response,
      json: items.map((item) => ({ ...item, width: 1280, height: 720 })),
    });
  });

  await page.goto(`/journals/${journal.id}/${moment.id}`);
  const video = page.locator("video");
  await expect(video).toHaveJSProperty("readyState", 4);
  const { player, frame } = await video.evaluate((element) => ({
    player: element.getBoundingClientRect().height,
    frame: element.parentElement?.getBoundingClientRect().height,
  }));
  expect(player).toBeCloseTo(frame ?? 0, 0);
});
