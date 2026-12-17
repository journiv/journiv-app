import { i18n, type MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useState } from "react";
import type {
  ImportJobStatusResponse,
  ImportSourceType,
} from "../../../api/generated/types.gen";
import { formatLocale, formatNumber } from "../../../app/i18n/i18n";
import { AppAdaptiveDialog } from "../../../components/journiv/AppAdaptiveDialog";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";

type ImportStat = {
  key: string;
  label: MessageDescriptor;
  /** A whole plural message per kind; `n` is the count, formatted. */
  text: (count: number, n: string) => string;
};

const CONTENT_STATS: readonly ImportStat[] = [
  {
    key: "journals_created",
    label: msg`Journals`,
    text: (count, n) =>
      plural(count, { one: `${n} journal`, other: `${n} journals` }),
  },
  {
    key: "entries_created",
    label: msg`Entries`,
    text: (count, n) =>
      plural(count, { one: `${n} entry`, other: `${n} entries` }),
  },
  {
    key: "moments_created",
    label: msg`Moments`,
    text: (count, n) =>
      plural(count, { one: `${n} moment`, other: `${n} moments` }),
  },
  {
    key: "media_files_imported",
    label: msg`Media files`,
    text: (count, n) =>
      plural(count, { one: `${n} media file`, other: `${n} media files` }),
  },
  {
    key: "tags_created",
    label: msg`Tags`,
    text: (count, n) => plural(count, { one: `${n} tag`, other: `${n} tags` }),
  },
  {
    key: "people_created",
    label: msg`People`,
    text: (count, n) =>
      plural(count, { one: `${n} person`, other: `${n} people` }),
  },
  {
    key: "person_groups_created",
    label: msg`People groups`,
    text: (count, n) =>
      plural(count, { one: `${n} people group`, other: `${n} people groups` }),
  },
  {
    key: "moods_created",
    label: msg`Moods`,
    text: (count, n) =>
      plural(count, { one: `${n} mood`, other: `${n} moods` }),
  },
  {
    key: "mood_groups_created",
    label: msg`Mood groups`,
    text: (count, n) =>
      plural(count, { one: `${n} mood group`, other: `${n} mood groups` }),
  },
  {
    key: "activities_created",
    label: msg`Activities`,
    text: (count, n) =>
      plural(count, { one: `${n} activity`, other: `${n} activities` }),
  },
  {
    key: "activity_groups_created",
    label: msg`Activity groups`,
    text: (count, n) =>
      plural(count, {
        one: `${n} activity group`,
        other: `${n} activity groups`,
      }),
  },
  {
    key: "goals_created",
    label: msg`Goals`,
    text: (count, n) =>
      plural(count, { one: `${n} goal`, other: `${n} goals` }),
  },
  {
    key: "goal_categories_created",
    label: msg`Goal categories`,
    text: (count, n) =>
      plural(count, {
        one: `${n} goal category`,
        other: `${n} goal categories`,
      }),
  },
  {
    key: "goal_logs_created",
    label: msg`Goal logs`,
    text: (count, n) =>
      plural(count, { one: `${n} goal log`, other: `${n} goal logs` }),
  },
  {
    key: "entries_skipped",
    label: msg`Entries skipped`,
    text: (count, n) =>
      plural(count, {
        one: `${n} entry skipped`,
        other: `${n} entries skipped`,
      }),
  },
  {
    key: "media_files_skipped",
    label: msg`Media skipped`,
    text: (count, n) =>
      plural(count, {
        one: `${n} media file skipped`,
        other: `${n} media files skipped`,
      }),
  },
];

const STATUS_LABEL = {
  pending: msg`Queued`,
  running: msg`Running`,
  completed: msg`Completed`,
  partial: msg`Completed with warnings`,
  failed: msg`Failed`,
  cancelled: msg`Cancelled`,
} as const;

const SOURCE_LABEL: Record<ImportSourceType, string> = {
  journiv: "Journiv",
  dayone: "Day One",
  daylio: "Daylio",
  markdown: "Markdown",
  immich: "Immich",
};

function numberValue(value: unknown): number | null {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function dateTime(value: string | null | undefined): string {
  if (!value) return i18n._(msg`Not finished`);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return i18n._(msg`Not available`);
  return new Intl.DateTimeFormat(formatLocale(), {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="jv-caption">{label}</dt>
      <dd className="jv-body m-0 font-medium text-foreground">{children}</dd>
    </div>
  );
}

/**
 * A read-only look at a past import job: the settings it ran with and the
 * per-category totals it recorded. Mirrors {@link ExportDetailsDialog} so the
 * history table offers the same "what did this job do?" affordance for both
 * kinds.
 */
export function ImportDetailsDialog({
  job: incoming,
  onClose,
}: {
  job: ImportJobStatusResponse | null;
  onClose: () => void;
}) {
  const { t } = useLingui();
  // Keep the last job around while the overlay plays its close transition, so
  // it does not vanish abruptly (the compact bottom sheet slides out).
  const [job, setJob] = useState(incoming);
  if (incoming && incoming !== job) setJob(incoming);
  const open = incoming !== null;

  if (!job) return null;

  const resultData = job.result_data ?? {};
  // Only surface totals the import actually recorded a non-zero value for — a
  // finished import reports every category, and a wall of "0 moods / 0 goals"
  // rows buries the counts that matter.
  const contentStats = CONTENT_STATS.flatMap((stat) => {
    const count = numberValue(resultData[stat.key]);
    return count == null || count === 0 ? [] : [{ ...stat, count }];
  });

  const categoryEntries = Object.entries(
    (resultData.warning_categories ?? {}) as Record<string, unknown>,
  ).flatMap(([label, raw]) => {
    const count = numberValue(raw);
    return count == null || count === 0 ? [] : [[label, count] as const];
  });
  const uniqueMessages = [...new Set(job.warnings ?? [])];
  const warningCount =
    uniqueMessages.length ||
    categoryEntries.reduce((sum, [, count]) => sum + count, 0);

  const statusVariant = job.status === "failed" ? "destructive" : "secondary";

  return (
    <AppAdaptiveDialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={t`Import details`}
      description={t`The settings and recorded totals for this import.`}
      size="md"
      footer={
        <Button variant="secondary" onClick={onClose}>
          <Trans>Close</Trans>
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <Card size="sm">
          <CardHeader>
            <CardTitle>
              <Trans>Overview</Trans>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <dl
              className="grid grid-cols-2 gap-4"
              aria-label={t`Import overview`}
            >
              <Fact label={t`Status`}>
                <Badge variant={statusVariant}>
                  {t(STATUS_LABEL[job.status])}
                </Badge>
              </Fact>
              <Fact label={t`Source`}>
                {SOURCE_LABEL[job.source_type] ?? job.source_type}
              </Fact>
              <Fact label={t`Created`}>{dateTime(job.created_at)}</Fact>
              <Fact label={t`Finished`}>{dateTime(job.completed_at)}</Fact>
              <Fact label={t`Progress`}>
                {job.total_items > 0
                  ? t`${formatNumber(job.processed_items)} of ${formatNumber(job.total_items)} items`
                  : `${Math.round(job.progress)}%`}
              </Fact>
              <Fact label={t`Warnings`}>
                {plural(warningCount, {
                  one: `${formatNumber(warningCount)} warning`,
                  other: `${formatNumber(warningCount)} warnings`,
                })}
              </Fact>
            </dl>
          </CardContent>
        </Card>

        <Card size="sm">
          <CardHeader>
            <CardTitle>
              <Trans>What was imported</Trans>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {contentStats.length > 0 ? (
              <dl
                className="grid grid-cols-2 gap-4"
                aria-label={t`Import contents`}
              >
                {contentStats.map((stat) => (
                  <Fact key={stat.key} label={t(stat.label)}>
                    {stat.text(stat.count, formatNumber(stat.count))}
                  </Fact>
                ))}
              </dl>
            ) : (
              <p className="jv-caption">
                <Trans>
                  Category totals are available after the import finishes.
                </Trans>
              </p>
            )}
          </CardContent>
        </Card>

        {warningCount > 0 ? (
          <Card size="sm">
            <CardHeader>
              <CardTitle>
                <Trans>Warnings</Trans>
              </CardTitle>
            </CardHeader>
            <CardContent>
              {categoryEntries.length > 0 ? (
                <ul className="jv-backup-warnings__categories">
                  {categoryEntries.map(([label, count]) => (
                    <li key={label}>
                      {label} — {formatNumber(count)}
                    </li>
                  ))}
                </ul>
              ) : null}
              {uniqueMessages.length > 0 ? (
                <ul className="jv-backup-warnings__messages">
                  {uniqueMessages.slice(0, 100).map((message) => (
                    <li key={message}>{message}</li>
                  ))}
                  {uniqueMessages.length > 100 ? (
                    <li className="jv-caption">
                      <Trans>
                        … and {formatNumber(uniqueMessages.length - 100)} more.
                      </Trans>
                    </li>
                  ) : null}
                </ul>
              ) : null}
            </CardContent>
          </Card>
        ) : null}
      </div>
    </AppAdaptiveDialog>
  );
}
