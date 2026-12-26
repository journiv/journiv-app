import { API_URL } from "../env";
import { APP_VERSION, expect, policyViolations, signIn, test } from "./support";

const PHOTO = {
  name: "memory.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  ),
};

/** Where the page loads media from: the shell passes on what the WebView blocks
 *  because the server has no HTTPS. */
const MEDIA_ORIGIN = API_URL.replace(
  /^http:\/\//,
  "https://localhost/_journiv_media_/",
);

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
    new RegExp(`^${MEDIA_ORIGIN}/api/v1/media/`),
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
    const refused = (directive: string) =>
      new Promise<void>((resolve) => {
        document.addEventListener("securitypolicyviolation", (event) => {
          if (event.effectiveDirective === directive) resolve();
        });
      });
    const both = Promise.all([
      refused("script-src-elem"),
      refused("script-src-attr"),
    ]);
    const script = document.createElement("script");
    script.textContent = "window.injected = true";
    document.head.append(script);
    const image = document.createElement("div");
    image.innerHTML = '<img src="/missing.png" onerror="window.injected = 1">';
    document.body.append(image);
    await both;
    return "injected" in window;
  });
  expect(ran).toBe(false);
  expect((await policyViolations(page)).join()).toContain("script-src");
});
