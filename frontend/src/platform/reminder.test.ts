import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  forgetReminders,
  getReminder,
  refreshOnThisDay,
  saveReminder,
  startReminder,
} from "./reminder";

const phone = vi.hoisted(() => ({
  stored: new Map<string, string>(),
  LocalNotifications: {
    checkPermissions: vi.fn(),
    requestPermissions: vi.fn(),
    createChannel: vi.fn(),
    schedule: vi.fn(),
    cancel: vi.fn(),
    addListener: vi.fn(),
  },
}));
vi.mock("./nativePlugins", () => ({
  LocalNotifications: phone.LocalNotifications,
  Preferences: {
    get: async ({ key }: { key: string }) => ({
      value: phone.stored.get(key) ?? null,
    }),
    set: async ({ key, value }: { key: string; value: string }) => {
      phone.stored.set(key, value);
    },
  },
}));

const memoryDays = vi.hoisted(() => vi.fn());
vi.mock("../api/client/api", () => ({ api: { memoryDays } }));

const { LocalNotifications: notifications } = phone;
const scheduled = () =>
  notifications.schedule.mock.calls.map(
    ([{ notifications: list }]) => list[0].schedule.on,
  );

beforeEach(() => {
  vi.resetAllMocks();
  phone.stored.clear();
  vi.stubGlobal("Capacitor", {
    isNativePlatform: () => true,
    getPlatform: () => "android",
  });
  notifications.checkPermissions.mockResolvedValue({ display: "granted" });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("is off until it is turned on", async () => {
  expect(await getReminder("daily")).toEqual({ enabled: false, time: "20:00" });
  await startReminder(() => {});
  expect(notifications.schedule).not.toHaveBeenCalled();
});

it("comes every day at the chosen time, without an exact alarm", async () => {
  await saveReminder("daily", { enabled: true, time: "07:05" });
  expect(scheduled()).toEqual([{ hour: 7, minute: 5 }]);
  const [{ notifications: list }] = notifications.schedule.mock.calls[0];
  expect(list[0].isExactNotification).toBe(false);
  expect(await getReminder("daily")).toEqual({ enabled: true, time: "07:05" });
});

it("stays off when the phone doesn't allow notifications", async () => {
  notifications.checkPermissions.mockResolvedValue({ display: "prompt" });
  notifications.requestPermissions.mockResolvedValue({ display: "denied" });
  const saved = await saveReminder("daily", { enabled: true, time: "07:05" });
  expect(saved.enabled).toBe(false);
  expect(notifications.schedule).not.toHaveBeenCalled();
  expect((await getReminder("daily")).enabled).toBe(false);
});

it("keeps the last of several quick changes", async () => {
  // The first takes longest.
  notifications.schedule.mockImplementationOnce(
    () => new Promise((resolve) => setTimeout(resolve, 20)),
  );
  await Promise.all(
    ["07:05", "07:06", "07:07"].map((time) =>
      saveReminder("daily", { enabled: true, time }),
    ),
  );
  expect(scheduled().at(-1)).toEqual({ hour: 7, minute: 7 });
  expect((await getReminder("daily")).time).toBe("07:07");
});

it("is scheduled anew at each start, and tells when it is tapped", async () => {
  await saveReminder("daily", { enabled: true, time: "21:30" });
  notifications.schedule.mockClear();
  const open = vi.fn();
  await startReminder(open);
  expect(scheduled()).toEqual([{ hour: 21, minute: 30 }]);
  const [event, performed] = notifications.addListener.mock.calls[0];
  expect(event).toBe("localNotificationActionPerformed");
  performed({ actionId: "tap", notification: { id: 1 } });
  performed({ actionId: "tap", notification: { id: 100 } });
  expect(open.mock.calls).toEqual([["daily"], ["onThisDay"]]);
});

it("is cancelled when it is turned off, and keeps its time", async () => {
  await saveReminder("daily", { enabled: true, time: "21:30" });
  await forgetReminders();
  expect(notifications.cancel).toHaveBeenCalledTimes(1);
  expect(await getReminder("daily")).toEqual({ enabled: false, time: "21:30" });
});

it("comes on the days that have an earlier entry, once their time has not passed", async () => {
  vi.useFakeTimers({ now: new Date(2027, 0, 2, 12), toFake: ["Date"] });
  memoryDays.mockResolvedValue(["2027-01-02", "2027-01-05", "2027-01-20"]);
  await saveReminder("onThisDay", { enabled: true, time: "09:00" });
  const [{ notifications: list }] = notifications.schedule.mock.calls[0];
  expect(
    list.map((one: { schedule: { at: Date } }) => one.schedule.at),
  ).toEqual([new Date(2027, 0, 5, 9), new Date(2027, 0, 20, 9)]);
  // Each replaces the ones before it, and it has nothing to do with the daily one.
  expect(notifications.cancel.mock.calls[0][0].notifications).toHaveLength(30);
  expect((await getReminder("daily")).enabled).toBe(false);

  await forgetReminders();
  expect(notifications.cancel).toHaveBeenCalledTimes(2);
  expect((await getReminder("onThisDay")).enabled).toBe(false);
});

it("asks for the days once a day, and keeps the old ones without an answer", async () => {
  vi.useFakeTimers({ now: new Date(2027, 1, 1, 12), toFake: ["Date"] });
  memoryDays.mockResolvedValue([]);
  await saveReminder("onThisDay", { enabled: true, time: "09:00" });
  vi.clearAllMocks();
  memoryDays.mockRejectedValueOnce(new Error("offline"));
  await expect(refreshOnThisDay()).rejects.toThrow("offline");
  expect(notifications.cancel).not.toHaveBeenCalled();

  await refreshOnThisDay();
  await refreshOnThisDay();
  expect(memoryDays).toHaveBeenCalledTimes(2);
  vi.setSystemTime(new Date(2027, 1, 2, 12));
  await refreshOnThisDay();
  expect(memoryDays).toHaveBeenCalledTimes(3);
});

it("turns both off at once while the server doesn't answer", async () => {
  vi.useFakeTimers({ now: new Date(2027, 2, 1, 12), toFake: ["Date"] });
  memoryDays.mockResolvedValue([]);
  await saveReminder("daily", { enabled: true, time: "20:00" });
  await saveReminder("onThisDay", { enabled: true, time: "09:00" });
  expect(memoryDays).toHaveBeenLastCalledWith({
    start: "2027-03-01",
    days: 30,
  });

  let answer = (_days: string[]) => {};
  memoryDays.mockReturnValue(
    new Promise<string[]>((resolve) => {
      answer = resolve;
    }),
  );
  const refreshing = refreshOnThisDay();
  const saving = saveReminder("onThisDay", { enabled: true, time: "10:00" });
  await forgetReminders();
  vi.clearAllMocks();
  // The answer comes after all, for someone who has signed out.
  answer(["2027-03-05"]);
  await Promise.all([refreshing, saving]);
  expect(notifications.schedule).not.toHaveBeenCalled();
  expect((await getReminder("daily")).enabled).toBe(false);
  expect((await getReminder("onThisDay")).enabled).toBe(false);
});
