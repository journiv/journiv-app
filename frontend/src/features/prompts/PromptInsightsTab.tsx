import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { promptAnalyticsQuery } from "../../api/query/options";
import { formatNumber } from "../../app/i18n/i18n";
import { StatusView } from "../../components/journiv/StatusView";
import { Button } from "../../components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "../../components/ui/card";
import { Skeleton } from "../../components/ui/skeleton";
import { PromptCompletionTrendChart } from "./charts/PromptCompletionTrendChart";
import { categoryLabel } from "./promptDisplay";

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="jv-prompts__stat">
      <dt className="jv-caption">{label}</dt>
      <dd className="jv-prompts__stat-value">{value}</dd>
    </div>
  );
}

/** The signed-in writer's prompt history. This panel is only mounted while the
 * Insights tab is active, keeping the Discover route's request footprint small. */
export function PromptInsightsTab() {
  const { t } = useLingui();
  const analytics = useQuery(promptAnalyticsQuery());

  if (analytics.isLoading) {
    return (
      <div
        className="jv-prompts__analytics"
        role="status"
        aria-label={t`Loading prompt insights`}
      >
        <div className="jv-prompts__summary">
          {["a", "b", "c"].map((key) => (
            <div className="jv-prompts__stat" key={key}>
              <Skeleton height="0.75rem" width="60%" />
              <Skeleton height="1.25rem" width="45%" />
            </div>
          ))}
        </div>
        <Skeleton height="14rem" width="100%" />
      </div>
    );
  }

  if (analytics.isError || !analytics.data) {
    return (
      <StatusView
        role="alert"
        tone="danger"
        icon={<TriangleAlert size={20} />}
        title={t`Prompt insights could not be loaded`}
        description={t`Check your connection and try again.`}
        action={
          <Button variant="secondary" onClick={() => analytics.refetch()}>
            <Trans>Try again</Trans>
          </Button>
        }
      />
    );
  }

  const data = analytics.data;
  if (data.total_answers === 0) {
    return (
      <StatusView
        title={t`No prompt entries yet`}
        description={t`Write from a prompt to begin seeing your progress here.`}
      />
    );
  }

  return (
    <div className="jv-prompts__analytics">
      <dl className="jv-prompts__summary" aria-label={t`Prompt summary`}>
        <Stat
          label={t`Prompts answered`}
          value={formatNumber(data.prompts_answered)}
        />
        <Stat
          label={t`Total answers`}
          value={formatNumber(data.total_answers)}
        />
        <Stat
          label={t`Prompt-day streak`}
          value={plural(data.current_streak, {
            one: `${formatNumber(data.current_streak)} day`,
            other: `${formatNumber(data.current_streak)} days`,
          })}
        />
      </dl>

      <Card role="region" aria-label={t`Completion trend`}>
        <CardHeader>
          <CardTitle>
            <h2 className="jv-label">
              <Trans>Completion trend</Trans>
            </h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <PromptCompletionTrendChart data={data.completion_trend} />
        </CardContent>
      </Card>

      <Card role="region" aria-label={t`Favourite categories`}>
        <CardHeader>
          <CardTitle>
            <h2 className="jv-label">
              <Trans>Favourite categories</Trans>
            </h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <ul
            className="jv-prompts__categories"
            aria-label={t`Favourite categories`}
          >
            {data.favorite_categories.map((category) => (
              <li key={category.category}>
                <span>{categoryLabel(category.category)}</span>
                <span className="jv-caption">
                  {plural(category.answered_count, {
                    one: `${formatNumber(category.answered_count)} answer`,
                    other: `${formatNumber(category.answered_count)} answers`,
                  })}
                </span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
