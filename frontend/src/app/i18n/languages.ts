/**
 * Interface languages (docs/architecture/i18n.md). Each code here needs a
 * catalog at src/locales/<code>.po and an entry in lingui.config.ts `locales`.
 *
 * `name` is the language's own name, so people can find their language even
 * when the interface is in one they can't read.
 */
export type Language = {
  code: string;
  name: string;
  /** Development only: never offered in a production build. */
  devOnly?: boolean;
};

export const SOURCE_LANGUAGE = "en";

export const LANGUAGES: readonly Language[] = [
  { code: "en", name: "English" },
  // Development only until every screen is marked for translation, so no
  // one meets a half-German interface.
  { code: "de", name: "Deutsch", devOnly: true },
  { code: "pseudo", name: "Pseudo (marks untranslated text)", devOnly: true },
];

/** Languages offered in the picker for this build. */
export function availableLanguages(
  isDev: boolean = import.meta.env.DEV,
): Language[] {
  return LANGUAGES.filter((language) => isDev || !language.devOnly);
}

/**
 * The closest offered language for a list of BCP 47 tags in preference order
 * (`navigator.languages`). For each tag in turn: an exact match, then the tag
 * with subtags dropped from the end ("zh-Hans-CN" → "zh-Hans" → "zh"), then
 * any regional catalog of the same language ("pt" → "pt-BR"). Else English.
 */
export function matchLanguage(
  preferred: readonly string[],
  offered: readonly Language[] = availableLanguages(),
): string {
  const codes = offered.map((language) => language.code);
  const find = (tag: string) =>
    codes.find((code) => code.toLowerCase() === tag);
  for (const raw of preferred) {
    const parts = raw.toLowerCase().split("-");
    for (let length = parts.length; length > 0; length -= 1) {
      const found = find(parts.slice(0, length).join("-"));
      if (found) return found;
    }
    const base = parts[0];
    const regional = codes.find((code) =>
      code.toLowerCase().startsWith(`${base}-`),
    );
    if (regional) return regional;
  }
  return SOURCE_LANGUAGE;
}
