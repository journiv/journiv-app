import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SaveStatus } from "./SaveStatus";
import type { DraftStatus } from "./useLocalDraft";

const status = (localStatus: DraftStatus, dirty = true) => (
  <SaveStatus
    saving={false}
    dirty={dirty}
    hasMoment={!dirty}
    localStatus={localStatus}
  />
);
const words = () => screen.getByRole("button").textContent;

describe("SaveStatus", () => {
  it("says in words where the writing is", () => {
    const { rerender } = render(status("saving"));
    // Nothing is stored yet, so nothing says it is.
    expect(words()).toBe("Not saved yet");
    rerender(status("saved"));
    expect(words()).toBe("Saved on this device");
    rerender(status("saved", false));
    expect(words()).toBe("Saved to your journal");
  });

  it("does not change its words with every pause in typing", () => {
    const { rerender } = render(status("saved"));
    rerender(status("saving"));
    expect(words()).toBe("Saved on this device");
    // The next edit after a save starts over.
    rerender(status("saving", false));
    rerender(status("saving"));
    expect(words()).toBe("Not saved yet");
  });
});
