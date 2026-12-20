import { msg, plural } from "@lingui/core/macro";
import { afterEach, describe, expect, it } from "vitest";
import {
  monthNames,
  weekdayLabels,
} from "../../features/calendar/calendarGrid";
import { formatRelativeTime } from "../../lib/datetime";
import {
  activateEnglish,
  activateLanguage,
  formatLocale,
  formatNumber,
  i18n,
} from "./i18n";

afterEach(() => {
  activateEnglish();
});

describe("German", () => {
  it("translates text and formats dates and numbers in German", async () => {
    await activateLanguage("de");

    expect(i18n._(msg`Sign in`)).toBe("Anmelden");
    // Settings (src/features/settings/settingsNav.ts)
    expect(i18n._(msg`Theme & time`)).toBe("Design & Zeit");
    // Library, Prompts and the Map (src/features/library, prompts, atlas)
    expect(i18n._(msg`Add mood to group`)).toBe(
      "Stimmung zur Gruppe hinzufügen",
    );
    expect(i18n._(msg`Map is part of Journiv Plus`)).toBe(
      "Die Karte gehört zu Journiv Plus",
    );
    expect(formatLocale()).toBe("de");
    expect(weekdayLabels()[0]).toMatch(/^Mo/);
    expect(weekdayLabels(0)[0]).toMatch(/^So/);
    expect(monthNames()[0]).toBe("Januar");
    expect(formatNumber(1234)).toBe("1.234");
    expect(formatRelativeTime(Date.now() - 5 * 60_000)).toBe("vor 5 Minuten");
    // Same message as the timeline's photo count (src/lib/moment.ts).
    const count = 1200;
    expect(plural(count, { one: "# photo", other: "# photos" })).toBe(
      "1.200 Fotos",
    );
  });

  it("keeps the browser's own date format in English", () => {
    activateEnglish();
    expect(formatLocale()).toBeUndefined();
  });

  it("switches month names back when the language changes", async () => {
    await activateLanguage("de");
    expect(monthNames()[0]).toBe("Januar");
    activateEnglish();
    // English uses the host's own locale, which may itself be German.
    expect(formatLocale()).toBeUndefined();
    expect(monthNames()[0]).toBe(
      new Intl.DateTimeFormat(undefined, {
        month: "long",
        timeZone: "UTC",
      }).format(new Date(Date.UTC(2021, 0, 1, 12))),
    );
  });
});
