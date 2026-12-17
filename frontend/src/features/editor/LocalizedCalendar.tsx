import type { ComponentProps } from "react";
import { de } from "react-day-picker/locale";
import { Calendar } from "@/components/ui/calendar";
import { formatLocale } from "../../app/i18n/i18n";

// Month and weekday names, and the first day of the week, for each interface
// language other than English (docs/architecture/i18n.md). This module is its
// own lazy chunk with the calendar, so the locales cost nothing until opened.
const DAY_PICKER_LOCALES = { de } as const;

/** The calendar in the interface language. */
export function LocalizedCalendar(props: ComponentProps<typeof Calendar>) {
  const code = formatLocale() as keyof typeof DAY_PICKER_LOCALES | undefined;
  const locale = code ? DAY_PICKER_LOCALES[code] : undefined;
  return <Calendar locale={locale} {...props} />;
}
