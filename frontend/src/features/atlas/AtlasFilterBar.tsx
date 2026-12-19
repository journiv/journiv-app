import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import { NativeSelect } from "../../components/ui/native-select";
import {
  browserTimeZone,
  shiftIsoDate,
  todayInTimezone,
} from "../../lib/datetime";
import { groupJournals } from "../../lib/journalOrder";
import { useJournalLookup } from "../../lib/useJournalLookup";
import type { AtlasSearch } from "./atlasSearch";

type RangePreset = "all" | "year" | "12mo" | "30d" | "custom";

const RANGE_LABELS: Record<
  Exclude<RangePreset, "custom">,
  MessageDescriptor
> = {
  all: msg`All time`,
  year: msg`This year`,
  "12mo": msg`Last 12 months`,
  "30d": msg`Last 30 days`,
};

function presetToRange(preset: Exclude<RangePreset, "custom">): {
  from?: string;
  to?: string;
} {
  if (preset === "all") return {};
  const tz = browserTimeZone();
  const today = todayInTimezone(tz);
  // Both ends are included, so today is one of the days.
  if (preset === "year")
    return { from: `${today.slice(0, 4)}-01-01`, to: today };
  if (preset === "12mo") return { from: shiftIsoDate(today, -364), to: today };
  return { from: shiftIsoDate(today, -29), to: today };
}

function rangeToPreset(search: AtlasSearch): RangePreset {
  if (!search.from && !search.to) return "all";
  for (const preset of ["year", "12mo", "30d"] as const) {
    const range = presetToRange(preset);
    if (range.from === search.from && range.to === search.to) return preset;
  }
  return "custom";
}

/**
 * The Atlas filter cluster — journal scope and a date range. A small floating
 * control on the map, and an inline control on Places. Every change writes the
 * URL search so the filtered view is restorable and shareable; the map's
 * points/places query is keyed on these, so a change refetches while pan/zoom
 * does not.
 */
export function AtlasFilterBar({
  search,
  className,
}: {
  search: AtlasSearch;
  className?: string;
}) {
  const { t } = useLingui();
  const navigate = useNavigate({ from: "/atlas" });
  const journals = useJournalLookup();
  const { active, archived } = groupJournals(journals.journals);
  // Archived journals are left out, except the one a link already selected.
  const options = [
    ...active,
    ...archived.filter((journal) => journal.id === search.journal),
  ];
  const preset = rangeToPreset(search);

  const setJournal = (value: string) =>
    navigate({
      search: (prev) => ({
        ...prev,
        journal: value || undefined,
        // The open moment may not be in the new scope.
        sel: undefined,
      }),
      replace: true,
    });

  const setPreset = (value: string) => {
    if (value === "custom") return;
    const range = presetToRange(value as Exclude<RangePreset, "custom">);
    navigate({
      search: (prev) => ({
        ...prev,
        from: range.from,
        to: range.to,
        sel: undefined,
      }),
      replace: true,
    });
  };

  return (
    <div className={className} data-slot="atlas-filter-bar">
      <div className="jv-atlas-filter__field">
        <NativeSelect
          value={search.journal ?? ""}
          onChange={(event) => setJournal(event.target.value)}
          aria-label={t`Filter by journal`}
        >
          <option value="">{t`All journals`}</option>
          {options.map((journal) => (
            <option key={journal.id} value={journal.id}>
              {journal.title}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="jv-atlas-filter__field">
        <NativeSelect
          value={preset}
          onChange={(event) => setPreset(event.target.value)}
          aria-label={t`Filter by date range`}
        >
          {(
            Object.keys(RANGE_LABELS) as Array<Exclude<RangePreset, "custom">>
          ).map((key) => (
            <option key={key} value={key}>
              {t(RANGE_LABELS[key])}
            </option>
          ))}
          {preset === "custom" && (
            <option value="custom">
              {`${search.from ?? "…"} → ${search.to ?? "…"}`}
            </option>
          )}
        </NativeSelect>
      </div>
    </div>
  );
}
