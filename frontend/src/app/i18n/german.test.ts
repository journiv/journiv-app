import { msg, plural } from "@lingui/core/macro";
import { afterEach, describe, expect, it } from "vitest";
import { weekdayLabels } from "../../features/calendar/calendarGrid";
import { formatRelativeTime } from "../../lib/datetime";
import { activateEnglish, activateLanguage, formatLocale, i18n } from "./i18n";

afterEach(() => {
  activateEnglish();
});

describe("German", () => {
  it("translates text and formats dates and numbers in German", async () => {
    await activateLanguage("de");

    expect(i18n._(msg`Sign in`)).toBe("Anmelden");
    expect(formatLocale()).toBe("de");
    expect(weekdayLabels()[0]).toMatch(/^So/);
    expect(formatRelativeTime(Date.now() - 5 * 60_000)).toBe("vor 5 Minuten");
    expect(plural(1200, { one: "# word", other: "# words" })).toBe(
      "1.200 Wörter",
    );
  });

  it("keeps the browser's own date format in English", () => {
    activateEnglish();
    expect(formatLocale()).toBeUndefined();
  });
});
