import { expect, policyViolations, shellEvent, signIn, test } from "./support";

const PHOTO = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const link = { text: "Seed list", url: "https://example.com/seeds", files: [] };

test.beforeEach(async ({ page }) => {
  await page.goto("/timeline");
});

// Proves: a share made while signed out survives signing in, and its photo and
// link end up in the saved entry.
test("shares a photo and a link into a new entry", async ({
  page,
  shell,
  guest,
}) => {
  // An account of its own: other tests give the shared one a journal.
  shell.files.set("/shares/1.png", PHOTO);
  shell.shares = [
    link,
    { files: [{ path: "/shares/1.png", name: "Tree.png", type: "image/png" }] },
  ];
  shell.launchAction = "share";
  await page.goto("/");
  await signIn(page, guest.user);

  await expect(page).toHaveURL(/\/timeline\/new/);
  const editor = page.locator(".ql-editor");
  // The account has no journal yet: the photo waits for one.
  const form = page.getByRole("dialog", { name: "Create your first journal" });
  await form.getByLabel("Title").fill("Garden");
  await form.getByRole("button", { name: "Create journal" }).click();
  await expect(editor.getByRole("link", { name: "Seed list" })).toHaveAttribute(
    "href",
    link.url,
  );
  await expect(editor.locator('img[src*="/media/"]')).toHaveCount(1);
  expect(shell.files.has("/shares/1.png")).toBe(false);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page).not.toHaveURL(/\/new/);
  await expect(page.getByRole("link", { name: "Seed list" })).toBeVisible();
  expect(await policyViolations(page)).toEqual([]);
});

// Proves: sharing doesn't lose the entry being written, or what was shared when
// the writer stays in another entry.
test("adds a share to the entry being written, or keeps it for the next", async ({
  page,
  data,
  shell,
  journivUser,
}) => {
  const journal = await data.journal();
  const moment = await data.moment({ journalId: journal.id });
  await signIn(page, journivUser);
  const editor = page.locator(".ql-editor");
  await page.goto("/timeline/new");
  await editor.fill("A walk");
  shell.shares = [link];
  shell.launchAction = "share";
  await shellEvent(page, "JournivShell.launchAction");
  await expect(editor.locator("p").first()).toHaveText("A walk");
  await expect(editor.getByRole("link", { name: "Seed list" })).toBeVisible();

  // Loading another page is the browser's own question.
  page.once("dialog", (dialog) => dialog.accept());
  await page.goto(`/timeline/${moment.id}/edit`);
  await page.getByPlaceholder("Title").fill("A longer walk");
  const answer = async (name: string) => {
    const question = page.getByRole("dialog", {
      name: "Leave without saving?",
    });
    await question.getByRole("button", { name }).click();
    await expect(question).toBeHidden();
  };
  shell.shares = [link];
  shell.launchAction = "share";
  await shellEvent(page, "JournivShell.launchAction");
  await answer("Keep editing");
  await expect(page).toHaveURL(/\/edit/);
  await expect(page.getByRole("link", { name: "Seed list" })).toHaveCount(0);

  shell.launchAction = "newEntry";
  await shellEvent(page, "JournivShell.launchAction");
  await answer("Discard");
  await expect(page).toHaveURL(/\/timeline\/new/);
  await expect(editor.getByRole("link", { name: "Seed list" })).toBeVisible();
});

// Proves: what is shared while an entry is being saved isn't lost with the
// editor, but waits for the next entry.
test("keeps a share that arrives during a save", async ({
  page,
  data,
  shell,
  journivUser,
}) => {
  await data.journal();
  await signIn(page, journivUser);
  await page.goto("/timeline/new");
  const editor = page.locator(".ql-editor");
  await editor.fill("A walk");
  let finishSave = () => {};
  const held = new Promise<void>((resolve) => {
    finishSave = resolve;
  });
  await page.route("**/api/v1/moments*", async (route) => {
    if (route.request().method() === "POST") await held;
    await route.fallback();
  });
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Saving…", exact: true }),
  ).toBeVisible();

  shell.shares = [link];
  shell.launchAction = "share";
  await shellEvent(page, "JournivShell.launchAction");
  await expect.poll(() => shell.launchAction).toBeUndefined();
  finishSave();
  await expect(page).not.toHaveURL(/\/new/);
  await expect(page.getByRole("button", { name: "Edit" })).toBeVisible();

  shell.launchAction = "newEntry";
  await shellEvent(page, "JournivShell.launchAction");
  await expect(page).toHaveURL(/\/timeline\/new/);
  await expect(editor.getByRole("link", { name: "Seed list" })).toBeVisible();
});

// Proves: closing the app during the upload doesn't lose a shared photo. The
// next start offers it again, and an uploaded one isn't offered any more.
test("offers a shared photo again when the app was closed during its upload", async ({
  page,
  data,
  shell,
  journivUser,
}) => {
  await data.journal();
  await signIn(page, journivUser);
  shell.files.set("/shares/1.png", PHOTO);
  shell.shares = [
    {
      text: "From the garden",
      files: [{ path: "/shares/1.png", name: "Tree.png", type: "image/png" }],
    },
  ];
  shell.launchAction = "share";
  const uploads = "**/api/v1/media/upload*";
  // Never answered: the server is slow, and the app is closed meanwhile.
  await page.route(uploads, () => {});
  const upload = page.waitForRequest(uploads);
  await shellEvent(page, "JournivShell.launchAction");
  await upload;
  await page.unroute(uploads);

  page.once("dialog", (dialog) => dialog.accept());
  await page.goto("/");
  await expect(page).toHaveURL(/\/timeline\/new/);
  const editor = page.locator(".ql-editor");
  await expect(editor.locator('img[src*="/media/"]')).toHaveCount(1);
  await expect.poll(() => shell.files.has("/shares/1.png")).toBe(false);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByRole("button", { name: "Edit" })).toBeVisible();

  await page.goto("/");
  await expect(page).toHaveURL(/\/timeline(\?.*)?$/);
});
