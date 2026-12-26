import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { Sparkles, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { api } from "../../api/client/api";
import { ApiError } from "../../api/client/errors";
import { queryKeys } from "../../api/query/keys";
import {
  tagDetailAnalyticsQuery,
  tagMomentsQuery,
  tagsQuery,
} from "../../api/query/options";
import { AppAdaptiveMenu } from "../../components/journiv/AppAdaptiveMenu";
import { AppConfirmDialog } from "../../components/journiv/AppConfirmDialog";
import { StatusView } from "../../components/journiv/StatusView";
import { Button, buttonVariants } from "../../components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "../../components/ui/card";
import { Skeleton } from "../../components/ui/skeleton";
import { formatDateMedium } from "../../lib/datetime";
import { cn } from "../../lib/utils";
import { usePlusCapability } from "../plus/usePlusCapability";
import { LibraryDetailView } from "./LibraryDetailView";
import { MergeTagDialog, TagNameDialog } from "./TagsPage";
import { Sparkline } from "./tagCharts";
import { viewMomentsAction } from "./viewMomentsAction";
import "./library.css";
import "./tags.css";
import { formatLocale, formatNumber } from "../../app/i18n/i18n";
import { NativeSelect } from "../../components/ui/native-select";

const RANGES: { days: number; label: MessageDescriptor }[] = [
  { days: 30, label: msg`30 days` },
  { days: 90, label: msg`90 days` },
  { days: 365, label: msg`1 year` },
  { days: 3650, label: msg`All time` },
];

const TREND_LABEL: Record<string, MessageDescriptor> = {
  increasing: msg`Trending up`,
  decreasing: msg`Trending down`,
  stable: msg`Steady`,
  insufficient_data: msg`Not enough data`,
};

/** "#name". Kept out of plural message text, where ICU reads "#" as the count. */
function hashtag(name: string) {
  return `#${name}`;
}

function momentCount(count: number) {
  const n = formatNumber(count);
  return plural(count, { one: `${n} moment`, other: `${n} moments` });
}

function isPlusLocked(error: unknown): boolean {
  return (
    error instanceof ApiError && (error.status === 403 || error.status === 503)
  );
}

/** The moment's own calendar day, formatted without shifting it into the
 *  viewer's zone (docs/domain/moments.md). */
function loggedDay(dateTz: string): string {
  return new Intl.DateTimeFormat(formatLocale(), {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${dateTz}T00:00:00Z`));
}

const TAGS_LINK = <Link to="/library/tags" search={{ q: "" }} />;

export function TagDetailPage() {
  const { t } = useLingui();
  const { tagId } = useParams({ strict: false });
  const navigate = useNavigate();
  const qc = useQueryClient();
  const plus = usePlusCapability();

  const tagsResult = useQuery(tagsQuery());
  const tag = (tagsResult.data ?? []).find((t) => t.id === tagId);

  const [days, setDays] = useState(365);
  const [renaming, setRenaming] = useState(false);
  const [merging, setMerging] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const analytics = useQuery({
    ...tagDetailAnalyticsQuery(tagId ?? "", days),
    enabled: Boolean(tagId) && plus.isSupporter,
  });
  const moments = useQuery({
    ...tagMomentsQuery(tagId ?? ""),
    enabled: Boolean(tagId),
  });

  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: queryKeys.tags }),
      qc.invalidateQueries({ queryKey: queryKeys.tagAnalytics }),
    ]);

  const rename = useMutation({
    mutationFn: (name: string) => api.updateTag(tagId ?? "", { name }),
    onSuccess: async () => {
      setRenaming(false);
      await refresh();
    },
  });
  const merge = useMutation({
    mutationFn: (target: string) => api.mergeTags(tagId ?? "", target),
    onSuccess: () => {
      // Leave the (now-gone) detail route first, then refresh the list behind it.
      navigate({ to: "/library/tags", search: { q: "" } });
      void refresh();
    },
  });
  const remove = useMutation({
    mutationFn: () => api.deleteTag(tagId ?? ""),
    onSuccess: () => {
      navigate({ to: "/library/tags", search: { q: "" } });
      void refresh();
    },
  });

  if (tagsResult.isLoading) {
    return (
      <LibraryDetailView
        parentLabel={t`Tags`}
        parentLink={TAGS_LINK}
        current={t`Tag`}
      >
        <Skeleton height="1.75rem" width="12rem" />
        <Skeleton height="1rem" width="16rem" />
      </LibraryDetailView>
    );
  }

  if (!tag) {
    return (
      <LibraryDetailView
        parentLabel={t`Tags`}
        parentLink={TAGS_LINK}
        current={t`Tag`}
      >
        <StatusView
          title={t`Tag not found`}
          description={t`This tag may have been deleted or merged.`}
          action={
            <Button
              variant="secondary"
              onClick={() =>
                navigate({ to: "/library/tags", search: { q: "" } })
              }
            >
              <Trans>Back to tags</Trans>
            </Button>
          }
        />
      </LibraryDetailView>
    );
  }

  const actions = (
    <>
      <Button variant="secondary" onClick={() => setRenaming(true)}>
        <Trans>Rename</Trans>
      </Button>
      <AppAdaptiveMenu
        label={t`Actions for ${tag.name}`}
        align="end"
        actions={[
          viewMomentsAction({ tag: tag.id }),
          {
            kind: "command",
            id: "merge",
            label: t`Merge into…`,
            onSelect: () => setMerging(true),
          },
          {
            kind: "command",
            id: "delete",
            label: t`Delete tag…`,
            destructive: true,
            separatorBefore: true,
            onSelect: () => setDeleting(true),
          },
        ]}
      />
    </>
  );

  return (
    <LibraryDetailView
      parentLabel={t`Tags`}
      parentLink={TAGS_LINK}
      current={`#${tag.name}`}
      actions={actions}
    >
      <p className="jv-body jv-tag-detail__sub">
        {formatDateMedium(tag.updated_at) !== formatDateMedium(tag.created_at)
          ? t`${momentCount(tag.usage_count)} · added ${formatDateMedium(
              tag.created_at,
            )} · updated ${formatDateMedium(tag.updated_at)}`
          : t`${momentCount(tag.usage_count)} · added ${formatDateMedium(
              tag.created_at,
            )}`}
      </p>

      {/* A titled group on a management surface: a stock `Card`, header action
          included — not a hand-built head + rule (DESIGN.md, docs/architecture/frontend.md). */}
      <Card
        className="jv-tag-detail__section"
        role="region"
        aria-label={t`Analytics`}
      >
        <CardHeader>
          <CardTitle>
            <h2 className="jv-tag-detail__section-title">
              <Trans>Usage</Trans>
            </h2>
          </CardTitle>
          {plus.isSupporter && (
            <CardAction>
              <label
                className="jv-tag-detail__range"
                htmlFor="tag-detail-range"
              >
                <span className="sr-only">
                  <Trans>Analysis window</Trans>
                </span>
                <NativeSelect
                  id="tag-detail-range"
                  value={days}
                  onChange={(event) => setDays(Number(event.target.value))}
                >
                  {RANGES.map((range) => (
                    <option key={range.days} value={range.days}>
                      {t(range.label)}
                    </option>
                  ))}
                </NativeSelect>
              </label>
            </CardAction>
          )}
        </CardHeader>
        <CardContent>
          {!plus.isSupporter && (
            <StatusView
              icon={<Sparkles size={20} />}
              title={
                !plus.canOffer
                  ? t`Tag analytics isn’t available on this server`
                  : plus.available
                    ? t`Tag analytics is part of Journiv Plus`
                    : t`Tag analytics is not included in this build`
              }
              description={
                !plus.canOffer
                  ? undefined
                  : plus.available
                    ? t`Supporter licences unlock usage trends, peak months and growth for every tag.`
                    : t`This Journiv instance was built without the Plus features module.`
              }
              action={
                plus.available && plus.canOffer ? (
                  <a
                    className={cn(buttonVariants({ variant: "secondary" }))}
                    href={plus.upgradeUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Trans>Learn about Plus</Trans>
                  </a>
                ) : undefined
              }
            />
          )}

          {plus.isSupporter && analytics.isLoading && (
            <div className="jv-tag-detail__analytics">
              <Skeleton height="2rem" width="100%" />
              <Skeleton height="0.9rem" width="60%" />
            </div>
          )}

          {plus.isSupporter &&
            analytics.isError &&
            (isPlusLocked(analytics.error) ? (
              <StatusView
                icon={<Sparkles size={20} />}
                title={t`Tag analytics is unavailable`}
                description={t`The Plus licence for this instance is inactive or could not be verified.`}
              />
            ) : (
              <StatusView
                role="alert"
                tone="danger"
                icon={<TriangleAlert size={20} />}
                title={t`Analytics could not be loaded`}
                description={t`Check your connection and try again.`}
                action={
                  <Button
                    variant="secondary"
                    onClick={() => analytics.refetch()}
                  >
                    <Trans>Try again</Trans>
                  </Button>
                }
              />
            ))}

          {plus.isSupporter && analytics.data && (
            <TagAnalyticsView data={analytics.data} />
          )}
        </CardContent>
      </Card>

      <Card
        className="jv-tag-detail__section"
        role="region"
        aria-label={t`Recent moments`}
      >
        <CardHeader>
          <CardTitle>
            <h2 className="jv-tag-detail__section-title">
              <Trans>Recent moments</Trans>
            </h2>
          </CardTitle>
          {tag.usage_count > 0 && (
            <CardAction>
              <Link
                className="jv-tag-detail__viewall jv-label"
                to="/timeline"
                search={{ q: "", tag: tag.id }}
              >
                <Trans>View all</Trans>
              </Link>
            </CardAction>
          )}
        </CardHeader>
        <CardContent>
          {moments.isLoading && (
            <ul
              className="jv-tag-moments"
              role="status"
              aria-label={t`Loading`}
            >
              {["a", "b", "c"].map((k) => (
                <li className="jv-tag-moments__row" key={k}>
                  <Skeleton height="0.85rem" width="30%" />
                  <Skeleton height="0.9rem" width="70%" />
                </li>
              ))}
            </ul>
          )}

          {moments.isError && (
            <StatusView
              role="alert"
              tone="danger"
              icon={<TriangleAlert size={20} />}
              title={t`Moments could not be loaded`}
              action={
                <Button variant="secondary" onClick={() => moments.refetch()}>
                  <Trans>Try again</Trans>
                </Button>
              }
            />
          )}

          {moments.data && moments.data.length === 0 && (
            <p className="jv-tag-detail__empty jv-body">
              <Trans>No moments carry this tag yet.</Trans>
            </p>
          )}

          {moments.data && moments.data.length > 0 && (
            <ul className="jv-tag-moments">
              {moments.data.map((moment) => {
                const text =
                  moment.entry?.title?.trim() ||
                  moment.entry?.content_plain_text?.trim() ||
                  moment.note?.trim() ||
                  t`No writing yet`;
                const journalId = moment.entry?.journal_id;
                const body = (
                  <>
                    <span className="jv-tag-moments__date jv-meta">
                      {loggedDay(moment.logged_date_tz)}
                    </span>
                    <span className="jv-tag-moments__text jv-clamp-2">
                      {text}
                    </span>
                  </>
                );
                return (
                  <li className="jv-tag-moments__row" key={moment.id}>
                    {journalId ? (
                      <Link
                        className="jv-tag-moments__link"
                        to="/journals/$journalId/$momentId"
                        params={{ journalId, momentId: moment.id }}
                        search={{ q: "" }}
                      >
                        {body}
                      </Link>
                    ) : (
                      <span className="jv-tag-moments__link">{body}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      {renaming && (
        <TagNameDialog
          title={t`Rename #${tag.name}`}
          submitLabel={t`Save`}
          initial={tag.name}
          submitting={rename.isPending}
          failed={rename.isError}
          onClose={() => setRenaming(false)}
          onSubmit={(name) => rename.mutateAsync(name)}
        />
      )}

      {merging && (
        <MergeTagDialog
          source={tag}
          candidates={(tagsResult.data ?? []).filter((t) => t.id !== tag.id)}
          submitting={merge.isPending}
          failed={merge.isError}
          error={merge.error}
          onClose={() => setMerging(false)}
          onSubmit={(target) => merge.mutateAsync(target)}
        />
      )}

      {deleting && (
        <AppConfirmDialog
          open
          onOpenChange={(open) => !open && setDeleting(false)}
          title={t`Delete #${tag.name}?`}
          description={
            tag.usage_count > 0
              ? plural(tag.usage_count, {
                  one: `This removes ${hashtag(tag.name)} from ${formatNumber(tag.usage_count)} moment. It can’t be undone.`,
                  other: `This removes ${hashtag(tag.name)} from ${formatNumber(tag.usage_count)} moments. It can’t be undone.`,
                })
              : t`This tag is on no moments. It can’t be undone.`
          }
          confirmLabel={remove.isPending ? t`Deleting…` : t`Delete tag`}
          destructive
          pending={remove.isPending}
          onConfirm={() => remove.mutate()}
        >
          {remove.isError && (
            <p className="jv-library__alert" role="alert">
              <Trans>The tag could not be deleted. Try again.</Trans>
            </p>
          )}
        </AppConfirmDialog>
      )}
    </LibraryDetailView>
  );
}

function TagAnalyticsView({
  data,
}: {
  data: {
    usage_over_time: Record<string, number>;
    first_used?: string | null;
    last_used?: string | null;
    peak_month?: { month: string; count: number } | null;
    trend: string;
    growth_rate?: number | null;
  };
}) {
  const { t } = useLingui();
  const months = Object.keys(data.usage_over_time).sort();
  const series = months.map((m) => data.usage_over_time[m] ?? 0);
  const facts: { label: string; value: string }[] = [
    {
      label: t`Trend`,
      value: TREND_LABEL[data.trend] ? t(TREND_LABEL[data.trend]) : data.trend,
    },
  ];
  if (data.peak_month)
    facts.push({
      label: t`Peak month`,
      value: `${data.peak_month.month} (${data.peak_month.count})`,
    });
  if (typeof data.growth_rate === "number")
    facts.push({
      label: t`Growth`,
      value: `${data.growth_rate > 0 ? "+" : ""}${formatNumber(Math.round(data.growth_rate))}%`,
    });
  if (data.first_used)
    facts.push({
      label: t`First used`,
      value: formatDateMedium(data.first_used),
    });
  if (data.last_used)
    facts.push({
      label: t`Last used`,
      value: formatDateMedium(data.last_used),
    });

  return (
    <div className="jv-tag-detail__analytics">
      {series.length > 1 ? (
        <Sparkline
          points={series}
          labels={months}
          ariaLabel={t`Usage over time`}
        />
      ) : (
        <p className="jv-caption">
          <Trans>Not enough history to chart yet.</Trans>
        </p>
      )}
      <dl className="jv-tag-facts">
        {facts.map((fact) => (
          <div className="jv-tag-facts__row" key={fact.label}>
            <dt className="jv-caption">{fact.label}</dt>
            <dd className="jv-meta">{fact.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
