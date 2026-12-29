import { afterEach, expect, it, vi } from "vitest";
import { pauseSoundInBackground } from "./backgroundSound";

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it("plays nothing while the app isn't on screen", () => {
  const pause = vi
    .spyOn(HTMLMediaElement.prototype, "pause")
    .mockReturnValue(undefined);
  const visibility = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("visible");
  document.body.innerHTML = "<audio></audio>";
  const audio = document.querySelector("audio");
  pauseSoundInBackground();

  audio?.dispatchEvent(new Event("play"));
  expect(pause).not.toHaveBeenCalled();

  visibility.mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(pause).toHaveBeenCalledTimes(1);
  audio?.dispatchEvent(new Event("play"));
  expect(pause).toHaveBeenCalledTimes(2);
});
