import { expect, shellEvent, signIn, test } from "./support";

test.beforeEach(async ({ page, data, journivUser }) => {
  await data.journal();
  await page.goto("/timeline");
  await signIn(page, journivUser);
  await expect(page.getByRole("region", { name: "Timeline" })).toBeVisible();
});

// Proves: the phone gets the chosen time, a restart keeps it, a tap opens an
// empty entry, and signing out ends it.
test("a daily reminder is scheduled, opens an entry and ends with the session", async ({
  page,
  shell,
}) => {
  const schedule = () => shell.notifications.get(1)?.schedule;
  await page.goto("/settings/reminder");
  const reminder = page.getByRole("switch", { name: "Remind me to write" });
  await reminder.click();
  await expect(reminder).toBeChecked();
  await page.getByLabel("Time", { exact: true }).fill("07:30");
  await expect.poll(schedule).toMatchObject({ on: { hour: 7, minute: 30 } });

  shell.notifications.clear();
  await page.goto("/timeline");
  await expect.poll(schedule).toMatchObject({ on: { hour: 7, minute: 30 } });

  await shellEvent(
    page,
    "LocalNotifications.localNotificationActionPerformed",
    {
      actionId: "tap",
    },
  );
  await expect(page).toHaveURL(/\/timeline\/new/);

  await page.goto("/more");
  await page.getByRole("button", { name: /Log out/ }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect.poll(() => shell.notifications.size).toBe(0);
});

test("a phone that doesn't allow notifications says so", async ({
  page,
  shell,
}) => {
  shell.allowsNotifications = false;
  await page.goto("/settings/reminder");
  const reminder = page.getByRole("switch", { name: "Remind me to write" });
  await reminder.click();
  await expect(page.getByText(/doesn’t show notifications/)).toBeVisible();
  await expect(reminder).not.toBeChecked();
});
