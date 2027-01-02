import { API_URL } from "../env";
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
      notification: { id: 1 },
    },
  );
  await expect(page).toHaveURL(/\/timeline\/new/);

  await page.goto("/more");
  await page.getByRole("button", { name: /Log out/ }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect.poll(() => shell.notifications.size).toBe(0);
});

// Proves: the server's days become notifications, which show nothing of the entry
// and open the timeline, where "On this day" is.
test("a notification comes on a day with an entry from an earlier year", async ({
  page,
  data,
  shell,
}) => {
  const days = await page.request.get(
    `${API_URL}/api/v1/moments/memories/days`,
  );
  test.skip(days.status() === 404, "This server is from before the request");
  const loggedAt = new Date();
  loggedAt.setDate(loggedAt.getDate() + 3);
  loggedAt.setFullYear(loggedAt.getFullYear() - 1);
  const journal = await data.journal();
  await data.moment({
    journalId: journal.id,
    title: "First snow",
    loggedAt,
  });
  await page.goto("/settings/reminder");
  const reminder = page.getByRole("switch", {
    name: "Remind me of earlier entries",
  });
  await reminder.click();
  await expect.poll(() => shell.notifications.size).toBe(1);
  const sent = [...shell.notifications.values()];
  expect(JSON.stringify(sent)).not.toContain("First snow");
  expect(sent[0]).toMatchObject({ title: "On this day" });

  await shellEvent(
    page,
    "LocalNotifications.localNotificationActionPerformed",
    { actionId: "tap", notification: { id: sent[0].id } },
  );
  await expect(page).toHaveURL(/\/timeline\?q=$/);
});

test("an older server can't say on which days", async ({ page }) => {
  await page.route("**/api/v1/moments/memories/days*", (route) =>
    route.fulfill({
      status: 404,
      json: { detail: "Not Found" },
      headers: { "access-control-allow-origin": "https://localhost" },
    }),
  );
  await page.goto("/settings/reminder");
  const reminder = page.getByRole("switch", {
    name: "Remind me of earlier entries",
  });
  await reminder.click();
  await expect(page.getByText(/Update the server/)).toBeVisible();
  await expect(reminder).not.toBeChecked();
});

test("a time that can't be saved goes back to the one that is", async ({
  page,
  shell,
}) => {
  let works = true;
  await page.route("**/api/v1/moments/memories/days*", (route) =>
    works
      ? route.fulfill({
          json: [],
          headers: { "access-control-allow-origin": "https://localhost" },
        })
      : route.abort(),
  );
  await page.goto("/settings/reminder");
  const reminder = page.getByRole("switch", {
    name: "Remind me of earlier entries",
  });
  await reminder.click();
  await expect(reminder).toBeEnabled();
  works = false;
  const time = page.getByLabel("Time");
  await time.fill("10:00");
  await time.fill("11:00");
  await expect(page.getByText(/couldn’t be changed/)).toBeVisible();
  await expect(time).toHaveValue("09:00");
  await expect(reminder).toBeChecked();
  expect(shell.notifications.size).toBe(0);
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
