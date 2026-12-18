import { Trans, useLingui } from "@lingui/react/macro";
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";
import type { EntriesByDayPoint } from "../../../api/generated/types.gen";
import { formatLocale } from "../../../app/i18n/i18n";
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "../../../components/ui/chart";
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
 * Daily entry count over the selected Trend period. One series, `--chart-1`,
 * area fill. A visually-hidden table carries the same numbers for assistive
 * technology.
 */
export function WritingFrequencyChart({ data }: { data: EntriesByDayPoint[] }) {
  const { t } = useLingui();
  const config: ChartConfig = {
    entry_count: { label: t`Entries`, color: "var(--chart-1)" },
  };
  const reduceMotion = usePrefersReducedMotion();
  // Labels are formatted on each render, not memoised with the data, so they
  // follow a language change.
  const rows = data.map((point) => ({
    ...point,
    label: shortDate(point.date),
  }));

  if (rows.length === 0) {
    return (
      <p className="jv-caption">
        <Trans>No entries in this period yet.</Trans>
      </p>
    );
  }

  return (
    <figure className="jv-insights__figure">
      <ChartContainer
        config={config}
        className="jv-insights__chart aspect-auto"
      >
        <AreaChart data={rows} margin={{ left: 4, right: 8, top: 4 }}>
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
          <Area
            dataKey="entry_count"
            type="monotone"
            stroke="var(--color-entry_count)"
            fill="var(--color-entry_count)"
            fillOpacity={0.18}
            strokeWidth={2}
            isAnimationActive={!reduceMotion}
          />
        </AreaChart>
      </ChartContainer>
      <figcaption className="sr-only">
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
            {rows.map((row) => (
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
