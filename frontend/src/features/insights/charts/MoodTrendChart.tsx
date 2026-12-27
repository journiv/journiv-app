import { useLingui as useLinguiContext } from "@lingui/react";
import { Trans } from "@lingui/react/macro";
import { useMemo } from "react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import type { MoodDailyTrend } from "../../../api/generated/types.gen";
import { formatLocale } from "../../../app/i18n/i18n";
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "../../../components/ui/chart";
import { daysBetween } from "../chartDays";
import { MOOD_CATEGORY_ORDER, moodCategoryMeta } from "../moodCategories";
import { usePrefersReducedMotion } from "../usePrefersReducedMotion";

/** Built on each render: the labels follow the interface language. */
function chartConfig(): ChartConfig {
  return MOOD_CATEGORY_ORDER.reduce((config, category) => {
    const meta = moodCategoryMeta(category);
    config[category] = { label: meta.label, color: meta.cssVar };
    return config;
  }, {} as ChartConfig);
}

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

type Row = { date: string; label: string } & Record<string, number | string>;

/** Pivot the flat `[{date, category, count}]` trend into one row per day of the
 *  period with a column per mood category. Days without a mood are zero. */
function pivot(trends: MoodDailyTrend[], start: string, end: string): Row[] {
  const byDate = new Map<string, Row>();
  for (const date of daysBetween(start, end)) {
    const row: Row = { date, label: "" };
    for (const category of MOOD_CATEGORY_ORDER) row[category] = 0;
    byDate.set(date, row);
  }
  for (const trend of trends) {
    let row = byDate.get(trend.date);
    if (!row) {
      row = { date: trend.date, label: "" };
      for (const category of MOOD_CATEGORY_ORDER) row[category] = 0;
      byDate.set(trend.date, row);
    }
    const key = MOOD_CATEGORY_ORDER.includes(
      trend.category as (typeof MOOD_CATEGORY_ORDER)[number],
    )
      ? trend.category
      : "neutral";
    row[key] = ((row[key] as number) ?? 0) + trend.count;
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Mood logs per day, stacked by category over the selected Trend period. Honest
 * volume + composition, no invented mood scale, and nothing drawn between two
 * days. A visually-hidden table mirrors the values.
 */
export function MoodTrendChart({
  trends,
  start,
  end,
}: {
  trends: MoodDailyTrend[];
  start: string;
  end: string;
}) {
  // Re-render on a language change: the legend and dates are built here.
  useLinguiContext();
  const reduceMotion = usePrefersReducedMotion();
  const pivoted = useMemo(
    () => pivot(trends, start, end),
    [trends, start, end],
  );
  // Labels are formatted on each render, not memoised with the data, so they
  // follow a language change.
  const rows: Row[] = pivoted.map((row) => ({
    ...row,
    label: shortDate(row.date),
  }));

  const logged = rows.filter((row) =>
    MOOD_CATEGORY_ORDER.some((category) => row[category]),
  );

  if (logged.length === 0) {
    return (
      <p className="jv-caption">
        <Trans>No mood logs in this period yet.</Trans>
      </p>
    );
  }

  return (
    <figure className="jv-insights__figure">
      <ChartContainer
        config={chartConfig()}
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
          <ChartTooltip content={<ChartTooltipContent />} />
          <ChartLegend content={<ChartLegendContent />} />
          {MOOD_CATEGORY_ORDER.map((category) => (
            <Bar
              key={category}
              dataKey={category}
              name={moodCategoryMeta(category).label}
              stackId="mood"
              fill={`var(--color-${category})`}
              maxBarSize={24}
              isAnimationActive={!reduceMotion}
            />
          ))}
        </BarChart>
      </ChartContainer>
      <figcaption className="sr-only">
        <table>
          <caption>
            <Trans>Mood logs per day by category</Trans>
          </caption>
          <thead>
            <tr>
              <th scope="col">
                <Trans>Date</Trans>
              </th>
              {MOOD_CATEGORY_ORDER.map((category) => (
                <th key={category} scope="col">
                  {moodCategoryMeta(category).label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {logged.map((row) => (
              <tr key={row.date}>
                <td>{row.label}</td>
                {MOOD_CATEGORY_ORDER.map((category) => (
                  <td key={category}>{row[category] as number}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </figcaption>
    </figure>
  );
}
