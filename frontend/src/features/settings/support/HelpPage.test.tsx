import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HelpPage } from "./HelpPage";

afterEach(() => vi.unstubAllGlobals());

describe("HelpPage", () => {
  it("offers the temporary legacy interface without making it primary", () => {
    render(<HelpPage />);

    const legacy = screen.getByRole("link", { name: /use legacy interface/i });
    expect(legacy.getAttribute("href")).toBe("/legacy/");
    expect(legacy.getAttribute("target")).toBeNull();
  });
});

it("leaves the legacy interface out of the mobile app", () => {
  vi.stubGlobal("Capacitor", { isNativePlatform: () => true });
  render(<HelpPage />);
  expect(screen.queryByText(/legacy/i)).toBeNull();
  expect(screen.getByRole("link", { name: "Report an issue" })).toBeTruthy();
});
