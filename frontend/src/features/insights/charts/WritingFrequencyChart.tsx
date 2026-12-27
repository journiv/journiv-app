import { Trans, useLingui } from "@lingui/react/macro";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import type { EntriesByDayPoint } from "../../../api/generated/types.gen";
import { formatLocale, formatNumber } from "../../../app/i18n/i18n";
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "../../../components/ui/chart";
import { writingDays } from "../chartDays";
import { usePrefersReducedMotion } from "../usePrefersReducedMotion";

const SHORT_DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
};

function shortDate(iso: string) {
  return new Intl.DateTimeFormat(formatLocale(), SHORT_DATE_OPTIONS).format(
    new Date(`${iso}T00:00:00Z`),
  );
}

/**
 * Daily entry count over the selected Trend period, a bar per day. Bars, because
 * a line from one day to the next would show values nobody wrote, and a day
 * without entries is an empty place. A visually-hidden table carries the same
 * numbers for assistive technology, without a row for every quiet day.
 */
export function WritingFrequencyChart({
  data,
  period,
}: {
  data: EntriesByDayPoint[];
  period: number;
}) {
  const { t } = useLingui();
  const config: ChartConfig = {
    entry_count: { label: t`Entries`, color: "var(--chart-1)" },
  };
  const reduceMotion = usePrefersReducedMotion();
  const counts = new Map(data.map((day) => [day.date, day.entry_count]));
  // Labels are formatted on each render, not memoised with the data, so they
  // follow a language change.
  const rows = writingDays(period, [...counts.keys()]).map((date) => ({
    date,
    entry_count: counts.get(date) ?? 0,
    label: shortDate(date),
  }));
  const written = rows.filter((row) => row.entry_count > 0);

  if (written.length === 0) {
    return (
      <p className="jv-caption">
        <Trans>No entries in this period yet.</Trans>
      </p>
    );
  }

  const days = formatNumber(written.length);
  const total = formatNumber(rows.length);
  return (
    <figure className="jv-insights__figure">
      <ChartContainer
        config={config}
        className="jv-insights__chart aspect-auto"
        aria-hidden="true"
      >
        <BarChart
          data={rows}
          margin={{ left: 4, right: 8, top: 4 }}
          barCategoryGap={rows.length > 90 ? 0 : "15%"}
          accessibilityLayer={false}
        >
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="label"
            tickLine={false}
            axisLine={false}
            tickMargin={8}
            minTickGap={24}
          />
          <YAxis
            width={28}
            tickLine={false}
            axisLine={false}
            allowDecimals={false}
          />
          <ChartTooltip content={<ChartTooltipContent nameKey="dataKey" />} />
          <Bar
            dataKey="entry_count"
            fill="var(--color-entry_count)"
            maxBarSize={24}
            radius={rows.length > 30 ? 0 : [4, 4, 0, 0]}
            isAnimationActive={!reduceMotion}
          />
        </BarChart>
      </ChartContainer>
      <figcaption className="sr-only">
        <p>
          <Trans>
            You wrote on {days} of {total} days. Days that aren’t in the table
            have no entries.
          </Trans>
        </p>
        <table>
          <caption>
            <Trans>Entries written per day</Trans>
          </caption>
          <thead>
            <tr>
              <th scope="col">
                <Trans>Date</Trans>
              </th>
              <th scope="col">
                <Trans>Entries</Trans>
              </th>
            </tr>
          </thead>
          <tbody>
            {written.map((row) => (
              <tr key={row.date}>
                <td>{row.label}</td>
                <td>{row.entry_count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </figcaption>
    </figure>
  );
}
