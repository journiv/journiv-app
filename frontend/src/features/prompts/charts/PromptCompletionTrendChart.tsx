import { Trans, useLingui } from "@lingui/react/macro";
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";
import type { PromptCompletionWeek } from "../../../api/generated/types.gen";
import { formatLocale } from "../../../app/i18n/i18n";
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "../../../components/ui/chart";
import { usePrefersReducedMotion } from "../../insights/usePrefersReducedMotion";

const WEEK_OPTIONS: Intl.DateTimeFormatOptions = {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
};

function weekLabel(iso: string) {
  return new Intl.DateTimeFormat(formatLocale(), WEEK_OPTIONS).format(
    new Date(`${iso}T00:00:00Z`),
  );
}

/** Prompt-linked Moments completed by calendar week. The hidden table provides
 * the same values to assistive technology as the visual chart. */
export function PromptCompletionTrendChart({
  data,
}: {
  data: PromptCompletionWeek[];
}) {
  const { t } = useLingui();
  const config: ChartConfig = {
    answered_count: { label: t`Prompt answers`, color: "var(--chart-1)" },
  };
  const reduceMotion = usePrefersReducedMotion();
  // Labels are formatted on each render, not memoised with the data, so they
  // follow a language change.
  const rows = data.map((point) => ({
    ...point,
    label: weekLabel(point.week_start),
  }));

  return (
    <figure className="jv-prompts__figure">
      <ChartContainer config={config} className="jv-prompts__chart aspect-auto">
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
            dataKey="answered_count"
            type="monotone"
            stroke="var(--color-answered_count)"
            fill="var(--color-answered_count)"
            fillOpacity={0.18}
            strokeWidth={2}
            isAnimationActive={!reduceMotion}
          />
        </AreaChart>
      </ChartContainer>
      <figcaption className="sr-only">
        <table>
          <caption>
            <Trans>Prompt answers by week</Trans>
          </caption>
          <thead>
            <tr>
              <th scope="col">
                <Trans>Week beginning</Trans>
              </th>
              <th scope="col">
                <Trans>Prompt answers</Trans>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.week_start}>
                <td>{row.label}</td>
                <td>{row.answered_count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </figcaption>
    </figure>
  );
}
