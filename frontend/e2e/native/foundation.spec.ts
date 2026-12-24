import type { Page } from "@playwright/test";
import { API_URL } from "../env";
import type { JournivWorkerUser } from "../fixtures/auth";
import { APP_VERSION, expect, policyViolations, test } from "./support";

const PHOTO = {
  name: "memory.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  ),
};

async function signIn(page: Page, user: JournivWorkerUser) {
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

// Proves: the app's own files, under their strict script rules, work with a
// server at another address: no cookies, the app version on every call, and no
// request for the API or media sent to the app's own files.
test("writes an entry with a photo on the chosen server", async ({
  page,
  context,
  data,
  journivUser,
  traffic,
}) => {
  const journal = await data.journal();
  const body = data.label("From the app");

  await page.goto(`/journals/${journal.id}/new`);
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-native", "true");
  await expect(root).toHaveAttribute("data-platform", "android");
  await signIn(page, journivUser);

  const editor = page.getByRole("textbox", { name: "Entry body" });
  await editor.click();
  await page.keyboard.type(body);
  await page.locator('input[type="file"]').first().setInputFiles(PHOTO);
  const photo = editor.locator("img:not(.jv-upload__preview)");
  await expect(photo).toHaveJSProperty("naturalWidth", 1);
  await expect(photo).toHaveAttribute(
    "src",
    new RegExp(`^${API_URL}/api/v1/media/`),
  );
  await page.getByRole("button", { name: "Done", exact: true }).click();

  // The saved entry, read back from the server.
  await expect(editor).toBeHidden();
  await expect(page.getByText(body).first()).toBeVisible();

  expect(traffic.stray).toEqual([]);
  expect(await policyViolations(page)).toEqual([]);
  expect(await context.cookies()).toEqual([]);
  const calls = traffic.server.filter((request) =>
    ["fetch", "xhr"].includes(request.resourceType()),
  );
  expect(calls.some((call) => call.url().endsWith("/media/upload"))).toBe(true);
  for (const call of calls) {
    const headers = await call.allHeaders();
    expect(headers["x-journiv-app-version"], call.url()).toBe(APP_VERSION);
    expect(headers.cookie, call.url()).toBeUndefined();
  }
  expect(
    await page.evaluate(() => navigator.serviceWorker.getRegistrations()),
  ).toEqual([]);
});

// Proves: the script rules are really in force, not only written in the page.
test("refuses a script that was injected into the page", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByLabel("Email")).toBeVisible();
  const ran = await page.evaluate(async () => {
    const script = document.createElement("script");
    script.textContent = "window.injected = true";
    document.head.append(script);
    const image = document.createElement("div");
    image.innerHTML = '<img src="/missing.png" onerror="window.injected = 1">';
    document.body.append(image);
    await new Promise((resolve) => setTimeout(resolve, 500));
    return "injected" in window;
  });
  expect(ran).toBe(false);
  expect((await policyViolations(page)).join()).toContain("script-src");
});

test.describe("before a server is chosen", () => {
  test.use({ serverUrl: "" });

  // Proves: a first launch asks nobody, rather than the app's own files, which
  // answer every path with the page.
  test("the app opens and sends no requests", async ({ page, traffic }) => {
    await page.goto("/timeline");
    await expect(page).toHaveURL(/\/login/);
    await expect(
      page.getByRole("heading", { name: "Sign in unavailable" }),
    ).toBeVisible();
    expect(traffic.stray).toEqual([]);
    expect(traffic.server).toEqual([]);
  });
});
