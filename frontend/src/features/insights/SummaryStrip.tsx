import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { writingStreakQuery } from "../../api/query/options";
import { formatNumber } from "../../app/i18n/i18n";
import { StatusView } from "../../components/journiv/StatusView";
import { Button } from "../../components/ui/button";
import { Skeleton } from "../../components/ui/skeleton";

function dayLabel(count: number) {
  const n = formatNumber(count);
  return plural(count, { one: `${n} day`, other: `${n} days` });
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="jv-insights__stat">
      <dt className="jv-caption">{label}</dt>
      <dd className="jv-insights__stat-value">{value}</dd>
    </div>
  );
}

/**
 * The non-sticky headline row at the top of Insights. Four all-time figures
 * straight from `GET /analytics/writing-streak` — deliberately outside any tab
 * and unaffected by the Trend period control.
 */
export function SummaryStrip() {
  const { t } = useLingui();
  const streak = useQuery(writingStreakQuery());

  if (streak.isLoading) {
    return (
      <div
        className="jv-insights__summary"
        role="status"
        aria-label={t`Loading summary`}
      >
        {["a", "b", "c", "d"].map((key) => (
          <div className="jv-insights__stat" key={key}>
            <Skeleton height="0.75rem" width="60%" />
            <Skeleton height="1.25rem" width="45%" />
          </div>
        ))}
      </div>
    );
  }

  if (streak.isError || !streak.data) {
    return (
      <StatusView
        role="alert"
        tone="danger"
        icon={<TriangleAlert size={20} />}
        title={t`Summary could not be loaded`}
        description={t`Check your connection and try again.`}
        action={
          <Button variant="secondary" onClick={() => streak.refetch()}>
            <Trans>Try again</Trans>
          </Button>
        }
      />
    );
  }

  const data = streak.data;
  return (
    <dl className="jv-insights__summary" aria-label={t`Writing summary`}>
      <Stat
        label={t`Writing streak`}
        value={dayLabel(data.current_streak ?? 0)}
      />
      <Stat
        label={t`Total entries`}
        value={formatNumber(data.total_entries ?? 0)}
      />
      <Stat
        label={t`Total words`}
        value={formatNumber(data.total_words ?? 0)}
      />
      <Stat
        label={t`Avg words / entry`}
        value={formatNumber(Math.round(data.average_words_per_entry ?? 0))}
      />
    </dl>
  );
}
