import { i18n } from "@lingui/core";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { activateLanguage } from "../../../app/i18n/i18n";
import { LanguageSection } from "./LanguageSection";

afterEach(async () => {
  window.localStorage.removeItem("journiv.language");
  await activateLanguage("en");
});

describe("LanguageSection", () => {
  it("switches the interface language at once and remembers it on this device", async () => {
    const user = userEvent.setup();
    render(<LanguageSection />);

    const select =
      screen.getByLabelText<HTMLSelectElement>("Interface language");
    expect(select.value).toBe("");

    await user.selectOptions(select, "pseudo");

    await waitFor(() => expect(i18n.locale).toBe("pseudo"));
    expect(window.localStorage.getItem("journiv.language")).toBe("pseudo");
    // The section itself re-renders in the new language.
    const label = document.querySelector('label[for="interface-language"]');
    expect(label?.textContent).toMatch(/^\[.+\]$/);
    expect(label?.textContent).not.toContain("Interface language");
    expect(document.documentElement.lang).toBe("en");
  });

  it("goes back to the browser's language", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("journiv.language", "pseudo");
    await activateLanguage("pseudo");
    render(<LanguageSection />);

    await user.selectOptions(screen.getByRole("combobox"), "");

    await waitFor(() => expect(i18n.locale).toBe("en"));
    expect(window.localStorage.getItem("journiv.language")).toBeNull();
  });
});
