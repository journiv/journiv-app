import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { setTestViewportWidth } from "../../test/viewport";
import { AppAdaptivePopover } from "./AppAdaptivePopover";

const open = (disabled = false) =>
  render(
    <AppAdaptivePopover
      trigger={<button type="button">Details</button>}
      disabled={disabled}
      title="Moment details"
    >
      <button type="button">Happy</button>
    </AppAdaptivePopover>,
  );

describe("AppAdaptivePopover", () => {
  it.each([
    ["a bottom sheet on a phone", 390, true],
    ["an anchored panel otherwise", 1440, false],
  ])("is %s", async (_name, width, sheet) => {
    setTestViewportWidth(width);
    open();
    const trigger = screen.getByRole("button", { name: "Details" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    await userEvent.click(trigger);

    const panel = await screen.findByRole("dialog", { name: "Moment details" });
    expect(panel.classList.contains("jv-overlay--sheet")).toBe(sheet);
    expect(screen.getAllByRole("button", { name: "Happy" })).toHaveLength(1);

    await userEvent.keyboard("{Escape}");
    await expect
      .poll(() => screen.queryByRole("dialog", { name: "Moment details" }))
      .toBeNull();
  });

  it.each([390, 1440])("does not open while disabled (%i)", async (width) => {
    setTestViewportWidth(width);
    open(true);
    await userEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
