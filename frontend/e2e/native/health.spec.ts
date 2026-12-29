import { expect, signIn, test } from "./support";

test.beforeEach(async ({ page, data, journivUser }) => {
  await data.journal();
  await page.goto("/timeline");
  await signIn(page, journivUser);
  await expect(page.getByRole("region", { name: "Timeline" })).toBeVisible();
  await page.goto("/timeline/new");
});

// Proves: health data is read only when asked for, only what is tapped goes into
// the entry, below what was written, and it is saved with it.
test("a workout can be added to the entry", async ({ page, shell }) => {
  shell.health = {
    status: "done",
    items: [
      { kind: "running", minutes: 32 },
      { kind: "sleep", minutes: 440 },
      { kind: "steps", count: 8214 },
    ],
  };
  const writing = page.locator(".ql-editor");
  await writing.click();
  await page.keyboard.type("Sunday.");
  await page.getByRole("button", { name: "Moment details" }).click();
  const show = page.getByRole("button", {
    name: "Show this day's health data",
  });
  await expect(show).toBeVisible();
  expect(shell.healthReads).toBe(0);
  await show.click();

  await expect(
    page.getByRole("button", { name: "Add 8,214 steps" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Add Running, 32 min" }).click();
  await expect(
    page.getByRole("button", { name: "Running, 32 min, added" }),
  ).toBeDisabled();
  // A phone would open its keyboard over the sheet.
  await expect(writing).not.toBeFocused();
  await page.getByRole("button", { name: "Add Slept 7 h 20 min" }).click();
  await page.keyboard.press("Escape");
  const lines = ["Sunday.", "Running, 32 min", "Slept 7 h 20 min"];
  await expect(writing.locator("p")).toHaveText([...lines, ""]);

  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page).not.toHaveURL(/\/(new|edit)/);
  await expect(page.locator(".ql-editor")).toContainText(lines.join(""));
});

// Proves: what is on the phone can be read without a connection.
test("a workout can be added after the connection is lost", async ({
  page,
  shell,
  context,
}) => {
  shell.health = {
    status: "done",
    items: [{ kind: "running", minutes: 32 }],
  };
  const details = page.getByRole("button", { name: "Moment details" });
  await expect(details).toBeVisible();
  await context.setOffline(true);
  await details.click();
  await page
    .getByRole("button", { name: "Show this day's health data" })
    .click();
  await expect(
    page.getByRole("button", { name: "Add Running, 32 min" }),
  ).toBeVisible();
});

test("says what to do when health data isn't allowed", async ({
  page,
  shell,
}) => {
  shell.health = { status: "notAllowed" };
  await page.getByRole("button", { name: "Moment details" }).click();
  await page
    .getByRole("button", { name: "Show this day's health data" })
    .click();
  await expect(page.getByText(/Allow it in Health Connect/)).toBeVisible();
});
