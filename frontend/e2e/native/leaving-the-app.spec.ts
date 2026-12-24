import type { Page } from "@playwright/test";
import { API_URL } from "../env";
import { expect, policyViolations, signIn, test } from "./support";

const MAP_STYLE = "https://tiles.example.com/style.json";

/** Reports Journiv Plus as `tier`, whatever the server has. */
async function withPlus(page: Page, tier: string) {
  await page.route(`${API_URL}/api/v1/instance/config`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: {
        ...(await response.json()),
        map_style_url: MAP_STYLE,
        plus: {
          available: true,
          tier,
          upgrade_url: "https://plus.example.com",
        },
      },
    });
  });
}

// Proves: an export reaches the phone as a real file, through a link that
// needs nothing but its own signature.
test("saves an export through the share sheet", async ({
  page,
  shell,
  data,
  journivUser,
  traffic,
}) => {
  await data.journal();
  await page.goto("/settings/data/export");
  await signIn(page, journivUser);
  await page.getByRole("button", { name: "Create export" }).click();
  await page
    .getByRole("button", { name: "Download archive" })
    .first()
    .click({ timeout: 30_000 });
  await expect.poll(() => shell.shared.size).toBe(1);
  const [[name, content]] = shell.shared;
  expect(name).toMatch(/^journiv-export-\d{4}-\d\d-\d\d\.zip$/);
  expect(content.subarray(0, 2).toString()).toBe("PK");
  expect(traffic.stray).toEqual([]);
  await expect(page).toHaveURL(/\/settings\/data\/export/);

  // The next launch leaves no copy behind.
  await page.reload();
  await expect.poll(() => shell.files.size).toBe(0);
});

// Proves: a file made in the page reaches the phone too.
test("saves an entry's PDF through the share sheet", async ({
  page,
  shell,
  data,
  journivUser,
}) => {
  const journal = await data.journal();
  const moment = await data.moment({
    journalId: journal.id,
    title: data.label("PDF"),
    body: "One page",
  });
  await page.goto(`/timeline/${moment.id}`);
  await signIn(page, journivUser);
  await page.getByRole("button", { name: "Moment actions" }).click();
  await page.getByRole("button", { name: "Download PDF" }).click();
  await expect.poll(() => shell.shared.size, { timeout: 20_000 }).toBe(1);
  const [[name, content]] = shell.shared;
  expect(name).toMatch(/\.pdf$/);
  expect(content.subarray(0, 5).toString()).toBe("%PDF-");
});

// Proves: links to other sites open over the app, and what only a web server
// has is not offered.
test("opens other sites in the phone's browser", async ({
  page,
  shell,
  journivUser,
}) => {
  await page.goto("/settings/support/help");
  await signIn(page, journivUser);
  await page.getByText("Report an issue").click();
  await expect
    .poll(() => shell.openedPages)
    .toEqual(["https://github.com/journiv/journiv-app/issues"]);
  await expect(page).toHaveURL(/\/settings\/support\/help/);
  expect(page.context().pages()).toHaveLength(1);
  await expect(page.getByText("Use legacy interface")).toHaveCount(0);
});

test.describe("from the App Store", () => {
  test.use({ installedFrom: "appstore" });

  // Proves: a store build says nothing about buying Journiv Plus.
  test("does not offer Journiv Plus", async ({ page, journivUser }) => {
    await withPlus(page, "member");
    await page.goto("/atlas");
    await signIn(page, journivUser);
    await expect(
      page.getByText("The map isn’t available on this server"),
    ).toBeVisible();
    await expect(page.getByText("Journiv Plus")).toHaveCount(0);
    await expect(page.locator('a[href*="plus.example.com"]')).toHaveCount(0);
  });
});

// Proves: the map and its background worker run under the app's script rules.
test("draws the map under the app's script rules", async ({
  page,
  journivUser,
}) => {
  await withPlus(page, "supporter");
  await page.route(`${API_URL}/api/v1/plus/atlas/map*`, (route) =>
    route.fulfill({
      json: {
        points: [
          {
            moment_id: "00000000-0000-4000-8000-000000000001",
            lat: 48.2,
            lng: 16.37,
            logged_at_utc: "2026-05-01T10:00:00",
            logged_timezone: "UTC",
            media_item_count: 0,
            representative_media_id: null,
            label: "Example Square",
            journal_id: null,
          },
        ],
        generated_at: "2026-05-01T10:00:00",
        truncated: false,
      },
    }),
  );
  const styled = page.waitForRequest(MAP_STYLE);
  await page.route(MAP_STYLE, (route) =>
    route.fulfill({
      json: {
        version: 8,
        sources: {},
        layers: [
          {
            id: "background",
            type: "background",
            paint: { "background-color": "#dde" },
          },
        ],
      },
    }),
  );
  const worker = page.waitForEvent("worker");
  await page.goto("/atlas");
  await signIn(page, journivUser);
  await styled;
  expect((await worker).url()).toContain("https://localhost/assets/");
  await expect(page.locator("canvas").first()).toBeVisible();
  expect(await policyViolations(page)).toEqual([]);
});
