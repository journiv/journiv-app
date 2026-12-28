import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  forgetReminder,
  getReminder,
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
afterEach(() => vi.unstubAllGlobals());

it("is off until it is turned on", async () => {
  expect(await getReminder()).toEqual({ enabled: false, time: "20:00" });
  await startReminder(() => {});
  expect(notifications.schedule).not.toHaveBeenCalled();
});

it("comes every day at the chosen time, without an exact alarm", async () => {
  await saveReminder({ enabled: true, time: "07:05" });
  expect(scheduled()).toEqual([{ hour: 7, minute: 5 }]);
  const [{ notifications: list }] = notifications.schedule.mock.calls[0];
  expect(list[0].isExactNotification).toBe(false);
  expect(await getReminder()).toEqual({ enabled: true, time: "07:05" });
});

it("stays off when the phone doesn't allow notifications", async () => {
  notifications.checkPermissions.mockResolvedValue({ display: "prompt" });
  notifications.requestPermissions.mockResolvedValue({ display: "denied" });
  const saved = await saveReminder({ enabled: true, time: "07:05" });
  expect(saved.enabled).toBe(false);
  expect(notifications.schedule).not.toHaveBeenCalled();
  expect((await getReminder()).enabled).toBe(false);
});

it("keeps the last of several quick changes", async () => {
  // The first takes longest.
  notifications.schedule.mockImplementationOnce(
    () => new Promise((resolve) => setTimeout(resolve, 20)),
  );
  await Promise.all(
    ["07:05", "07:06", "07:07"].map((time) =>
      saveReminder({ enabled: true, time }),
    ),
  );
  expect(scheduled().at(-1)).toEqual({ hour: 7, minute: 7 });
  expect((await getReminder()).time).toBe("07:07");
});

it("is scheduled anew at each start, and tells when it is tapped", async () => {
  await saveReminder({ enabled: true, time: "21:30" });
  notifications.schedule.mockClear();
  const open = vi.fn();
  await startReminder(open);
  expect(scheduled()).toEqual([{ hour: 21, minute: 30 }]);
  const [event, performed] = notifications.addListener.mock.calls[0];
  expect(event).toBe("localNotificationActionPerformed");
  performed({ actionId: "tap" });
  expect(open).toHaveBeenCalledTimes(1);
});

it("is cancelled when it is turned off, and keeps its time", async () => {
  await saveReminder({ enabled: true, time: "21:30" });
  await forgetReminder();
  expect(notifications.cancel).toHaveBeenCalledTimes(1);
  expect(await getReminder()).toEqual({ enabled: false, time: "21:30" });
});
