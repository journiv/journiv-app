import { afterEach, describe, expect, it } from "vitest";
import {
  activateEnglish,
  activateLanguage,
  catalogCodes,
  i18n,
  readLanguageChoice,
  setLanguageChoice,
} from "./i18n";
import { LANGUAGES } from "./languages";

afterEach(() => {
  window.localStorage.removeItem("journiv.language");
  activateEnglish();
});

describe("catalogs", () => {
  it("has a catalog for every offered language, and nothing unlisted", () => {
    expect([...catalogCodes()].sort()).toEqual(
      LANGUAGES.map((language) => language.code).sort(),
    );
  });

  it("formats placeholders with the bundled English catalog", () => {
    activateEnglish();
    expect(i18n.locale).toBe("en");
    expect(i18n._("Language")).toBe("Language");
  });
});

describe("activateLanguage", () => {
  it("rejects for a language without a catalog and keeps the current one", async () => {
    await expect(activateLanguage("xx")).rejects.toThrow();
    expect(i18n.locale).toBe("en");
  });

  it("lets a newer switch win over a slower, older one", async () => {
    const older = activateLanguage("pseudo");
    const newer = activateLanguage("en");
    await expect(newer).resolves.toBe(true);
    await expect(older).resolves.toBe(false);
    expect(i18n.locale).toBe("en");
  });
});

describe("setLanguageChoice", () => {
  it("stores the choice only after the switch worked", async () => {
    await expect(setLanguageChoice("xx")).rejects.toThrow();
    expect(window.localStorage.getItem("journiv.language")).toBeNull();

    await expect(setLanguageChoice("pseudo")).resolves.toBe(true);
    expect(i18n.locale).toBe("pseudo");
    expect(readLanguageChoice()).toBe("pseudo");
  });
});
