import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { moodStatisticsQuery, moodStreakQuery } from "../../api/query/options";
import { formatNumber } from "../../app/i18n/i18n";
import { MoodDistributionBars } from "./charts/MoodDistributionBars";
import { MoodTrendChart } from "./charts/MoodTrendChart";
import { SectionCard } from "./SectionCard";

function moodName(raw: string) {
  return raw
    .replace(/_/g, " ")
    .split(" ")
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ");
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="jv-insights__stat">
      <span className="jv-caption">{label}</span>
      <span className="jv-insights__stat-value">{value}</span>
    </div>
  );
}

export function MoodTab({ start, end }: { start: string; end: string }) {
  const { t } = useLingui();
  const stats = useQuery(moodStatisticsQuery(start, end));
  const streak = useQuery(moodStreakQuery());

  return (
    <div className="jv-insights__panel">
      <SectionCard
        title={t`Mood overview`}
        query={stats}
        isEmpty={(data) => (data.total_logs ?? 0) === 0}
        emptyMessage={t`No moods logged in this period yet.`}
      >
        {(data) => (
          <div className="jv-insights__metrics">
            <Metric
              label={t`Mood logs`}
              value={formatNumber(data.total_logs ?? 0)}
            />
            <Metric
              label={t`Most frequent`}
              value={
                data.most_frequent_mood
                  ? moodName(data.most_frequent_mood.name)
                  : "—"
              }
            />
            <Metric
              label={t`Current streak`}
              value={
                streak.data
                  ? plural(streak.data.current_streak, {
                      one: `${formatNumber(streak.data.current_streak)} day`,
                      other: `${formatNumber(streak.data.current_streak)} days`,
                    })
                  : "—"
              }
            />
            <Metric
              label={t`Days logged`}
              value={
                streak.data ? formatNumber(streak.data.total_days_logged) : "—"
              }
            />
          </div>
        )}
      </SectionCard>

      <SectionCard
        title={t`Mood over time`}
        query={stats}
        isEmpty={(data) => data.daily_trends.length === 0}
        emptyMessage={t`No moods logged in this period yet.`}
      >
        {(data) => (
          <MoodTrendChart trends={data.daily_trends} start={start} end={end} />
        )}
      </SectionCard>

      <SectionCard
        title={t`Mood balance`}
        query={stats}
        isEmpty={(data) => (data.total_logs ?? 0) === 0}
        emptyMessage={t`No moods logged in this period yet.`}
      >
        {(data) => (
          <MoodDistributionBars distribution={data.mood_distribution} />
        )}
      </SectionCard>
    </div>
  );
}
