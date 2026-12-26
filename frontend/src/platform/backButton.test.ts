import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { handleBackButton, setInAppBack } from "./backButton";

const App = vi.hoisted(() => ({
  addListener: vi.fn(),
  minimizeApp: vi.fn(async () => {}),
}));
vi.mock("./nativePlugins", () => ({ App }));

let press: (canGoBack?: boolean) => void;
const goBack = vi.spyOn(window.history, "back");

beforeEach(async () => {
  goBack.mockImplementation(() => {});
  await handleBackButton();
  const [event, listener] = App.addListener.mock.lastCall ?? [];
  expect(event).toBe("backButton");
  press = (canGoBack = true) => listener({ canGoBack });
});

afterEach(() => {
  setInAppBack(() => undefined);
  document.body.replaceChildren();
  window.history.replaceState(null, "", "/");
  vi.clearAllMocks();
});

it("goes back, and leaves the app when there is nothing to go back to", () => {
  window.history.replaceState(null, "", "/timeline/entry-1");
  press();
  expect(goBack).toHaveBeenCalledOnce();
  expect(App.minimizeApp).not.toHaveBeenCalled();
  press(false);
  expect(App.minimizeApp).toHaveBeenCalledOnce();
});

it.each([
  ["/timeline", true],
  ["/timeline?q=", true],
  ["/login?returnTo=%2Ftimeline", true],
  ["/timeline?journal=journal-1", false],
  ["/connect", false],
])("on %s, leaves the app: %s", (path, leaves) => {
  window.history.replaceState(null, "", path);
  press();
  expect(App.minimizeApp).toHaveBeenCalledTimes(leaves ? 1 : 0);
  expect(goBack).toHaveBeenCalledTimes(leaves ? 0 : 1);
});

it("only closes what is open on top of the page", () => {
  window.history.replaceState(null, "", "/timeline/entry-1");
  document.body.innerHTML = `
    <div role="dialog" id="below"></div>
    <div role="alertdialog" id="top"><button type="button">OK</button></div>`;
  const pressed: string[] = [];
  document.addEventListener(
    "keydown",
    ({ key, target }) => pressed.push(`${key} ${(target as Element).tagName}`),
    { once: true },
  );
  document.querySelector("button")?.focus();
  press();
  expect(pressed).toEqual(["Escape BUTTON"]);
  expect(goBack).not.toHaveBeenCalled();
  expect(App.minimizeApp).not.toHaveBeenCalled();
});

it("asks the phone's tabs first, and leaves the app when they have nowhere", () => {
  window.history.replaceState(null, "", "/journals");
  const inApp = vi.fn(() => true);
  setInAppBack(inApp);
  press();
  expect(inApp).toHaveBeenCalledOnce();
  expect(goBack).not.toHaveBeenCalled();
  expect(App.minimizeApp).not.toHaveBeenCalled();
  setInAppBack(() => false);
  press();
  expect(App.minimizeApp).toHaveBeenCalledOnce();
});

it("moves between Settings pages, but closes what is on top of them", () => {
  const inApp = vi.fn(() => true);
  setInAppBack(inApp);
  document.body.innerHTML = `<div role="dialog" class="jv-settings-popup"></div>`;
  press();
  expect(inApp).toHaveBeenCalledOnce();
  document.body.insertAdjacentHTML("beforeend", `<div role="dialog"></div>`);
  press();
  expect(inApp).toHaveBeenCalledOnce();
});
