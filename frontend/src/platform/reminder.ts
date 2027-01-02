import { t } from "@lingui/core/macro";
import { api } from "../api/client/api";
import { todayInTimezone } from "../lib/datetime";
import { nativePlatform } from "./env";

/**
 * Notifications at a time of the writer's choice. The phone sends them by itself:
 * no push service is involved (docs/features/mobile-app.md). They belong to the
 * phone, not the account.
 */
export type Reminder = {
  enabled: boolean;
  /** As in "20:30", on the phone's own clock. */
  time: string;
};

/** `daily` comes every day, `onThisDay` on days with an entry from an earlier
 *  year. */
export type ReminderKind = "daily" | "onThisDay";

const KINDS = {
  daily: { key: "journiv.daily-reminder.v1", time: "20:00" },
  onThisDay: { key: "journiv.on-this-day-reminder.v1", time: "09:00" },
};
/** `SceneDelegate.swift` knows it too. */
const DAILY_ID = 1;
/** One notification for each of the coming days. iOS keeps 64 in all. */
const DAYS = 30;
const ON_THIS_DAY_IDS = Array.from({ length: DAYS }, (_, i) => 100 + i);
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const plugins = () => import("./nativePlugins");

export async function getReminder(kind: ReminderKind): Promise<Reminder> {
  const off = { enabled: false, time: KINDS[kind].time };
  const { Preferences } = await plugins();
  const { value } = await Preferences.get({ key: KINDS[kind].key });
  if (!value) return off;
  try {
    const { enabled, time } = JSON.parse(value) as Partial<Reminder>;
    if (typeof time !== "string" || !TIME.test(time)) return off;
    return { enabled: enabled === true, time };
  } catch {
    return off;
  }
}

/** Whether the phone shows what the app sends. */
export async function mayNotify(): Promise<boolean> {
  const { LocalNotifications } = await plugins();
  return (await LocalNotifications.checkPermissions()).display === "granted";
}

/** A time picker reports every step, and the last one must win. */
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
}

/** Goes up with each choice. One that waited for the server while another was
 *  made no longer counts. */
const choices: Record<ReminderKind, number> = { daily: 0, onThisDay: 0 };

/** Asked for before `inTurn`: an unreachable server can take minutes to fail, and
 *  turning the reminders off must not wait for it. */
async function daysFor(kind: ReminderKind): Promise<string[]> {
  if (kind === "daily") return [];
  // The phone's own day: the account may have another time zone.
  const start = todayInTimezone(
    Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  return api.memoryDays({ start, days: DAYS });
}

/** Resolves with how it is afterwards: still off when the phone doesn't allow
 *  notifications. Only turning it on asks for that. */
export async function saveReminder(
  kind: ReminderKind,
  wanted: Reminder,
): Promise<Reminder> {
  const choice = ++choices[kind];
  const days = wanted.enabled ? await daysFor(kind) : [];
  return inTurn(async () => {
    if (choice !== choices[kind]) return wanted;
    const { LocalNotifications, Preferences } = await plugins();
    let { enabled } = wanted;
    if (enabled && !(await mayNotify())) {
      const answer = await LocalNotifications.requestPermissions();
      enabled = answer.display === "granted";
    }
    const reminder = { ...wanted, enabled };
    if (enabled) await schedule[kind](reminder.time, days);
    else await cancel(kind);
    await Preferences.set({
      key: KINDS[kind].key,
      value: JSON.stringify(reminder),
    });
    return reminder;
  });
}

async function cancel(kind: ReminderKind) {
  const { LocalNotifications } = await plugins();
  const ids = kind === "daily" ? [DAILY_ID] : ON_THIS_DAY_IDS;
  await LocalNotifications.cancel({ notifications: ids.map((id) => ({ id })) });
}

async function createChannel(id: string, name: string) {
  const { LocalNotifications } = await plugins();
  if (nativePlatform() === "android")
    await LocalNotifications.createChannel({ id, name });
}

// Others can read them on a locked phone: nothing from the journal. An exact
// alarm would send people to Android's settings to allow it. Without one it can
// be up to an hour late, and usually isn't.
const schedule: Record<
  ReminderKind,
  (time: string, days: string[]) => Promise<void>
> = {
  /** Replaces the one before it, which has the same id. */
  async daily(time) {
    const { LocalNotifications } = await plugins();
    await createChannel("daily-reminder", t`Daily reminder`);
    const [hour, minute] = time.split(":").map(Number);
    await LocalNotifications.schedule({
      notifications: [
        {
          id: DAILY_ID,
          title: t`Time to write`,
          body: t`Take a moment for your journal.`,
          channelId: "daily-reminder",
          schedule: { on: { hour, minute }, allowWhileIdle: true },
          isExactNotification: false,
        },
      ],
    });
  },
  async onThisDay(time, days) {
    const { LocalNotifications } = await plugins();
    await createChannel("on-this-day", t`On this day`);
    await cancel("onThisDay");
    const notifications = days
      .map((day, i) => ({
        id: ON_THIS_DAY_IDS[i],
        title: t`On this day`,
        body: t`You wrote something on this day in an earlier year.`,
        channelId: "on-this-day",
        // Without a zone, so on the phone's own clock.
        schedule: { at: new Date(`${day}T${time}`), allowWhileIdle: true },
        isExactNotification: false,
      }))
      .filter(({ schedule: { at } }) => at.getTime() > Date.now());
    if (notifications.length)
      await LocalNotifications.schedule({ notifications });
  },
};

/** Someone signed out: whoever has the phone next couldn't turn them off. */
export function forgetReminders(): Promise<void> {
  choices.daily++;
  choices.onThisDay++;
  return inTurn(async () => {
    const { Preferences } = await plugins();
    for (const kind of ["daily", "onThisDay"] as const) {
      const reminder = await getReminder(kind);
      if (!reminder.enabled) continue;
      await cancel(kind);
      await Preferences.set({
        key: KINDS[kind].key,
        value: JSON.stringify({ ...reminder, enabled: false }),
      });
    }
  });
}

/** Anew, in the language used now, and in case the phone dropped it. */
async function scheduleAgain(kind: ReminderKind) {
  if (!(await getReminder(kind)).enabled) return;
  const choice = choices[kind];
  const days = await daysFor(kind);
  await inTurn(async () => {
    if (choice !== choices[kind]) return;
    const { enabled, time } = await getReminder(kind);
    if (enabled) await schedule[kind](time, days);
  });
}

let refreshedOn = "";

/** Asks the server once a day which of the coming days have an entry. Needs
 *  someone to be signed in. */
export async function refreshOnThisDay(): Promise<void> {
  const today = new Date().toDateString();
  if (refreshedOn === today) return;
  refreshedOn = today;
  try {
    await scheduleAgain("onThisDay");
  } catch (error) {
    refreshedOn = "";
    throw error;
  }
}

/**
 * Calls `onOpen` when a notification is tapped. If that started the iPhone app,
 * `SceneDelegate.swift` asks for it instead. Schedules the daily one at each
 * start.
 */
export async function startReminder(
  onOpen: (kind: ReminderKind) => void,
): Promise<void> {
  const { LocalNotifications } = await plugins();
  await LocalNotifications.addListener(
    "localNotificationActionPerformed",
    ({ actionId, notification }) => {
      if (actionId === "tap")
        onOpen(notification.id === DAILY_ID ? "daily" : "onThisDay");
    },
  );
  await scheduleAgain("daily");
}
