import type { ComponentProps } from "react";
import { de } from "react-day-picker/locale";
import { Calendar } from "@/components/ui/calendar";
import { formatLocale } from "../../app/i18n/i18n";
import { useWeekStartsOn } from "../../lib/useWeekStartsOn";

// Month and weekday names for each interface language other than English
// (docs/architecture/i18n.md). This module is its own lazy chunk with the
// calendar, so the locales cost nothing until opened.
const DAY_PICKER_LOCALES = { de } as const;

/** The calendar in the interface language, honouring the user's start-of-week setting. */
export function LocalizedCalendar(props: ComponentProps<typeof Calendar>) {
  const code = formatLocale() as keyof typeof DAY_PICKER_LOCALES | undefined;
  const locale = code ? DAY_PICKER_LOCALES[code] : undefined;
  const weekStartsOn = useWeekStartsOn();
  return <Calendar locale={locale} weekStartsOn={weekStartsOn} {...props} />;
}
