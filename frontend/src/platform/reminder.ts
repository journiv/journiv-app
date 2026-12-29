import { t } from "@lingui/core/macro";
import { nativePlatform } from "./env";

/**
 * One notification a day at a time of the writer's choice. The phone sends it by
 * itself: no server is involved (docs/features/mobile-app.md). Belongs to the
 * phone, not the account.
 */
export type Reminder = {
  enabled: boolean;
  /** As in "20:30", on the phone's own clock. */
  time: string;
};

const KEY = "journiv.daily-reminder.v1";
const ID = 1;
const CHANNEL = "daily-reminder";
const OFF: Reminder = { enabled: false, time: "20:00" };
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const plugins = () => import("./nativePlugins");

export async function getReminder(): Promise<Reminder> {
  const { Preferences } = await plugins();
  const { value } = await Preferences.get({ key: KEY });
  if (!value) return OFF;
  try {
    const { enabled, time } = JSON.parse(value) as Partial<Reminder>;
    if (typeof time !== "string" || !TIME.test(time)) return OFF;
    return { enabled: enabled === true, time };
  } catch {
    return OFF;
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

/** Resolves with how it is afterwards: still off when the phone doesn't allow
 *  notifications. Only turning it on asks for that. */
export function saveReminder(wanted: Reminder): Promise<Reminder> {
  return inTurn(async () => {
    const { LocalNotifications, Preferences } = await plugins();
    let { enabled } = wanted;
    if (enabled && !(await mayNotify())) {
      const answer = await LocalNotifications.requestPermissions();
      enabled = answer.display === "granted";
    }
    const reminder = { ...wanted, enabled };
    if (enabled) await schedule(reminder.time);
    else await LocalNotifications.cancel({ notifications: [{ id: ID }] });
    await Preferences.set({ key: KEY, value: JSON.stringify(reminder) });
    return reminder;
  });
}

/** Replaces the one before it, which has the same id. */
async function schedule(time: string) {
  const { LocalNotifications } = await plugins();
  if (nativePlatform() === "android")
    await LocalNotifications.createChannel({
      id: CHANNEL,
      name: t`Daily reminder`,
    });
  const [hour, minute] = time.split(":").map(Number);
  await LocalNotifications.schedule({
    notifications: [
      {
        id: ID,
        // Others can read it on a locked phone: nothing from the journal.
        title: t`Time to write`,
        body: t`Take a moment for your journal.`,
        channelId: CHANNEL,
        schedule: { on: { hour, minute }, allowWhileIdle: true },
        // An exact alarm would send people to Android's settings to allow it.
        // Without one it can be up to an hour late, and usually isn't.
        isExactNotification: false,
      },
    ],
  });
}

/** Someone signed out: whoever has the phone next couldn't turn it off. */
export async function forgetReminder(): Promise<void> {
  const reminder = await getReminder();
  if (reminder.enabled) await saveReminder({ ...reminder, enabled: false });
}

/**
 * Calls `onOpen` when the reminder is tapped. If that started the iPhone app,
 * `SceneDelegate.swift` asks for the new entry instead.
 * Schedules it anew at each start: in the language used now, and in case the
 * phone dropped it.
 */
export async function startReminder(onOpen: () => void): Promise<void> {
  const { LocalNotifications } = await plugins();
  await LocalNotifications.addListener(
    "localNotificationActionPerformed",
    ({ actionId }) => {
      if (actionId === "tap") onOpen();
    },
  );
  await inTurn(async () => {
    const { enabled, time } = await getReminder();
    if (enabled) await schedule(time);
  });
}
