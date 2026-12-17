import { defineConfig } from "@lingui/cli";
import { formatter } from "@lingui/format-po";

// Interface translations (docs/architecture/i18n.md). English is the source:
// developers write English in the code, `npm run i18n:extract` collects it
// into src/locales/en.po, and each other language is one .po file next to it.
// To add a language, add its code here and to LANGUAGES in
// src/app/i18n/languages.ts, then run `npm run i18n:extract`.
export default defineConfig({
  sourceLocale: "en",
  // "pseudo" is a development-only locale that accents, brackets and
  // lengthens every marked string, so text that was never marked stands out
  // and layouts get tested with longer words.
  locales: ["en", "de", "pseudo"],
  pseudoLocale: { locale: "pseudo", prepend: "[", append: "]", extend: 0.3 },
  // A string a language hasn't translated yet shows in English.
  fallbackLocales: { default: "en" },
  catalogs: [
    {
      path: "<rootDir>/src/locales/{locale}",
      include: ["<rootDir>/src"],
      exclude: ["**/node_modules/**", "**/*.test.ts", "**/*.test.tsx"],
    },
  ],
  // Line numbers would change every catalog on any unrelated edit. The
  // formatter would otherwise stamp each new catalog with the local time and
  // time zone of whoever ran the extract; a fixed UTC date keeps it neutral.
  format: formatter({
    lineNumbers: false,
    customHeaderAttributes: { "POT-Creation-Date": "2026-12-16 00:00+0000" },
  }),
});
