import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import {
  productivityQuery,
  writingPatternsQuery,
} from "../../api/query/options";
import { formatLocale, formatNumber } from "../../app/i18n/i18n";
import { cx } from "../../lib/cx";
import { WritingFrequencyChart } from "./charts/WritingFrequencyChart";
import type { InsightsPeriod } from "./PeriodControl";
import { SectionCard } from "./SectionCard";

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="jv-insights__stat">
      <span className="jv-caption">{label}</span>
      <span className="jv-insights__stat-value">{value}</span>
    </div>
  );
}

export function OverviewTab({ period }: { period: InsightsPeriod }) {
  const { t } = useLingui();
  const patterns = useQuery(writingPatternsQuery(period));
  const productivity = useQuery(productivityQuery());

  return (
    <div className="jv-insights__panel">
      <SectionCard
        title={t`Writing frequency`}
        query={patterns}
        isEmpty={(data) => data.entries_by_day.length === 0}
        emptyMessage={t`No entries in this period yet.`}
      >
        {(data) => (
          <WritingFrequencyChart data={data.entries_by_day} period={period} />
        )}
      </SectionCard>

      <SectionCard title={t`This month`} query={productivity}>
        {(data) => {
          const growth = data.entry_growth_percentage ?? 0;
          const percent = `${growth > 0 ? "+" : ""}${formatNumber(
            Math.round(growth),
          )}%`;
          const growthLabel =
            growth === 0
              ? t`No change vs last month`
              : t`${percent} vs last month`;
          return (
            <div className="jv-insights__figure">
              <div className="jv-insights__metrics">
                <Metric
                  label={t`Entries this month`}
                  value={formatNumber(data.current_month_entries ?? 0)}
                />
                <Metric
                  label={t`Words this month`}
                  value={formatNumber(data.current_month_words ?? 0)}
                />
                <Metric
                  label={t`Avg entries / day`}
                  value={new Intl.NumberFormat(formatLocale(), {
                    minimumFractionDigits: 1,
                    maximumFractionDigits: 1,
                  }).format(data.average_daily_entries ?? 0)}
                />
                <Metric
                  label={t`Avg words / day`}
                  value={formatNumber(
                    Math.round(data.average_words_per_day ?? 0),
                  )}
                />
              </div>
              <p
                className={cx(
                  "jv-meta",
                  growth > 0 && "jv-insights__delta--up",
                  growth < 0 && "jv-insights__delta--down",
                )}
              >
                {growthLabel}
              </p>
            </div>
          );
        }}
      </SectionCard>
    </div>
  );
}
