import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../app/i18n/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../app/i18n/i18n")>()),
  setLanguageChoice: vi.fn(() => Promise.reject(new Error("offline"))),
}));

const { LanguageSection } = await import("./LanguageSection");

describe("LanguageSection when a language can't be loaded", () => {
  it("puts the select back and says so", async () => {
    const user = userEvent.setup();
    render(<LanguageSection />);
    const select =
      screen.getByLabelText<HTMLSelectElement>("Interface language");

    await user.selectOptions(select, "pseudo");

    expect((await screen.findByRole("alert")).textContent).toContain(
      "couldn’t be loaded",
    );
    expect(select.value).toBe("");
  });
});
