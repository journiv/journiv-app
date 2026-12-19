import { describe, expect, it } from "vitest";
import { availableLanguages, type Language, matchLanguage } from "./languages";

const offered: Language[] = [
  { code: "en", name: "English" },
  { code: "fr", name: "Français" },
  { code: "pt-BR", name: "Português (Brasil)" },
];

describe("matchLanguage", () => {
  it("takes the first preferred language that is offered", () => {
    expect(matchLanguage(["de", "fr", "en"], offered)).toBe("fr");
  });

  it("matches a regional tag to its base language", () => {
    expect(matchLanguage(["fr-CA"], offered)).toBe("fr");
  });

  it("matches a regional catalog exactly, ignoring case", () => {
    expect(matchLanguage(["pt-br"], offered)).toBe("pt-BR");
  });

  it("drops subtags until a catalog matches", () => {
    const chinese: Language[] = [
      { code: "en", name: "English" },
      { code: "zh-Hans", name: "简体中文" },
    ];
    expect(matchLanguage(["zh-Hans-CN"], chinese)).toBe("zh-Hans");
  });

  it("uses a regional catalog of the same language", () => {
    expect(matchLanguage(["pt"], offered)).toBe("pt-BR");
    expect(matchLanguage(["pt-PT"], offered)).toBe("pt-BR");
  });

  it("falls back to English", () => {
    expect(matchLanguage(["ja", "ko"], offered)).toBe("en");
    expect(matchLanguage([], offered)).toBe("en");
  });
});

describe("availableLanguages", () => {
  it("offers the pseudo locale only in development", () => {
    expect(availableLanguages(true).map((l) => l.code)).toContain("pseudo");
    expect(availableLanguages(false).map((l) => l.code)).not.toContain(
      "pseudo",
    );
  });

  it("offers German in production builds", () => {
    expect(availableLanguages(false).map((l) => l.code)).toEqual(["en", "de"]);
  });
});
