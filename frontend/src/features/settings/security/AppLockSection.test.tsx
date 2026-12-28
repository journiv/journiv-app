import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppLockSection } from "./AppLockSection";

const shell = vi.hoisted(() => ({ getAppLock: vi.fn(), setAppLock: vi.fn() }));
vi.mock("../../../platform/nativePlugins", () => ({ JournivShell: shell }));

const lock = () => screen.findByRole("switch", { name: "Lock Journiv" });
const isOn = async () => (await lock()).getAttribute("aria-checked");

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("Capacitor", { isNativePlatform: () => true });
  shell.getAppLock.mockResolvedValue({ available: true, enabled: false });
});

afterEach(() => vi.unstubAllGlobals());

it("isn't offered in a browser", async () => {
  vi.stubGlobal("Capacitor", undefined);
  const { container } = render(<AppLockSection />);
  await Promise.resolve();
  expect(container.innerHTML).toBe("");
  expect(shell.getAppLock).not.toHaveBeenCalled();
});

it("turns on when the phone recognises its owner", async () => {
  shell.setAppLock.mockResolvedValue({ available: true, enabled: true });
  render(<AppLockSection />);
  await userEvent.click(await lock());
  expect(shell.setAppLock).toHaveBeenCalledWith({ enabled: true });
  await waitFor(async () => expect(await isOn()).toBe("true"));
});

it("stays as it was when they cancel", async () => {
  shell.getAppLock.mockResolvedValue({ available: true, enabled: true });
  shell.setAppLock.mockResolvedValue({ available: true, enabled: true });
  render(<AppLockSection />);
  await userEvent.click(await lock());
  expect(shell.setAppLock).toHaveBeenCalledWith({ enabled: false });
  expect(await isOn()).toBe("true");
});

it("says so when the change fails", async () => {
  shell.setAppLock.mockRejectedValue(new Error());
  render(<AppLockSection />);
  await userEvent.click(await lock());
  expect((await screen.findByRole("alert")).textContent).toContain("Try again");
  expect(await isOn()).toBe("false");
});

it("needs a passcode, and notices when there is one", async () => {
  shell.getAppLock.mockResolvedValue({ available: false, enabled: true });
  render(<AppLockSection />);
  expect(await isOn()).toBe("false");
  expect((await lock()).getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByText(/Set up a passcode/)).toBeTruthy();

  shell.getAppLock.mockResolvedValue({ available: true, enabled: true });
  document.dispatchEvent(new Event("visibilitychange"));
  await waitFor(async () => expect(await isOn()).toBe("true"));
});
