import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  activateEnglish,
  activateStartupLanguage,
} from "../../../app/i18n/i18n";
import { LanguageSection } from "./LanguageSection";

// Its own file, so the language runtime starts with nothing confirmed, as
// it does in a fresh page.
afterEach(() => {
  window.localStorage.removeItem("journiv.language");
  activateEnglish();
});

describe("LanguageSection before the saved language has loaded", () => {
  it("shows the language on screen, then the saved one once it loads", async () => {
    window.localStorage.setItem("journiv.language", "pseudo");
    render(<LanguageSection />);
    const select =
      screen.getByLabelText<HTMLSelectElement>("Interface language");
    expect(select.value).toBe("en");

    await act(() => activateStartupLanguage());

    expect(select.value).toBe("pseudo");
  });
});
