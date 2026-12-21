import { i18n, type MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useState } from "react";
import type { ExportJobStatusResponse } from "../../../api/generated/types.gen";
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
import { formatBytes } from "../../../lib/formatBytes";
import { exportFormatLabel } from "./exportLabels";

type ExportStat = {
  key: string;
  label: MessageDescriptor;
  /** A whole plural message per kind; `n` is the count, formatted. */
  text: (count: number, n: string) => string;
};

const CONTENT_STATS: readonly ExportStat[] = [
  {
    key: "journal_count",
    label: msg`Journals`,
    text: (count, n) =>
      plural(count, { one: `${n} journal`, other: `${n} journals` }),
  },
  {
    key: "entry_count",
    label: msg`Entries`,
    text: (count, n) =>
      plural(count, { one: `${n} entry`, other: `${n} entries` }),
  },
  // A Markdown vault has one note per moment, including moments without an entry.
  {
    key: "moment_count",
    label: msg`Moments`,
    text: (count, n) =>
      plural(count, { one: `${n} moment`, other: `${n} moments` }),
  },
  {
    key: "stub_count",
    label: msg`Linked notes`,
    text: (count, n) =>
      plural(count, { one: `${n} linked note`, other: `${n} linked notes` }),
  },
  {
    key: "media_count",
    label: msg`Media files`,
    text: (count, n) =>
      plural(count, { one: `${n} media file`, other: `${n} media files` }),
  },
  {
    key: "missing_media_count",
    label: msg`Missing media`,
    text: (count, n) =>
      plural(count, {
        one: `${n} media file missing`,
        other: `${n} media files missing`,
      }),
  },
  {
    key: "people_count",
    label: msg`People`,
    text: (count, n) =>
      plural(count, { one: `${n} person`, other: `${n} people` }),
  },
  {
    key: "person_group_count",
    label: msg`People groups`,
    text: (count, n) =>
      plural(count, { one: `${n} people group`, other: `${n} people groups` }),
  },
  {
    key: "mood_count",
    label: msg`Moods`,
    text: (count, n) =>
      plural(count, { one: `${n} mood`, other: `${n} moods` }),
  },
  {
    key: "mood_group_count",
    label: msg`Mood groups`,
    text: (count, n) =>
      plural(count, { one: `${n} mood group`, other: `${n} mood groups` }),
  },
  {
    key: "activity_count",
    label: msg`Activities`,
    text: (count, n) =>
      plural(count, { one: `${n} activity`, other: `${n} activities` }),
  },
  {
    key: "activity_group_count",
    label: msg`Activity groups`,
    text: (count, n) =>
      plural(count, {
        one: `${n} activity group`,
        other: `${n} activity groups`,
      }),
  },
  {
    key: "goal_count",
    label: msg`Goals`,
    text: (count, n) =>
      plural(count, { one: `${n} goal`, other: `${n} goals` }),
  },
  {
    key: "goal_category_count",
    label: msg`Goal categories`,
    text: (count, n) =>
      plural(count, {
        one: `${n} goal category`,
        other: `${n} goal categories`,
      }),
  },
  {
    key: "goal_log_count",
    label: msg`Goal logs`,
    text: (count, n) =>
      plural(count, { one: `${n} goal log`, other: `${n} goal logs` }),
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

function calendarDate(value: string): string {
  const parts = value.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    return value;
  }
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(formatLocale(), {
    dateStyle: "medium",
    timeZone: "UTC",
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

/** The messages the job recorded, verbatim — what was skipped or why it stopped. */
function NoteList({ title, notes }: { title: string; notes: string[] }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <ul
          aria-label={title}
          className="jv-body m-0 flex list-disc flex-col gap-2 pl-5"
        >
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

export function ExportDetailsDialog({
  job: incoming,
  onClose,
}: {
  job: ExportJobStatusResponse | null;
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
  // Only surface totals the export actually recorded a non-zero value for — a
  // finished export reports every category, and a wall of "0 moods / 0 goals"
  // rows buries the counts that matter.
  const contentStats = CONTENT_STATS.flatMap((stat) => {
    const count = numberValue(resultData[stat.key]);
    return count == null || count === 0 ? [] : [{ ...stat, count }];
  });
  const resultSize = numberValue(resultData.file_size);
  const fileSize = job.file_size ?? resultSize;
  const warnings = [...new Set(job.warnings ?? [])];
  const errors = job.errors ?? [];
  const warningCount = warnings.length;
  const statusVariant = job.status === "failed" ? "destructive" : "secondary";

  return (
    <AppAdaptiveDialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={t`Export details`}
      description={t`The contents and settings recorded for this export.`}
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
              aria-label={t`Export overview`}
            >
              <Fact label={t`Status`}>
                <Badge variant={statusVariant}>
                  {t(STATUS_LABEL[job.status])}
                </Badge>
              </Fact>
              <Fact label={t`Scope`}>
                {job.export_type === "journal"
                  ? t`Selected journals`
                  : t`Everything`}
              </Fact>
              <Fact label={t`Format`}>
                {exportFormatLabel(job.export_format)}
              </Fact>
              {job.start_date || job.end_date ? (
                <Fact label={t`Date range`}>
                  {job.start_date && job.end_date
                    ? job.start_date === job.end_date
                      ? calendarDate(job.start_date)
                      : `${calendarDate(job.start_date)} – ${calendarDate(job.end_date)}`
                    : job.start_date
                      ? t`From ${calendarDate(job.start_date)}`
                      : t`Through ${calendarDate(job.end_date as string)}`}
                </Fact>
              ) : null}
              <Fact label={t`Created`}>{dateTime(job.created_at)}</Fact>
              <Fact label={t`Finished`}>{dateTime(job.completed_at)}</Fact>
              <Fact label={t`Media`}>
                {job.include_media ? t`Included` : t`Not included`}
              </Fact>
              <Fact label={t`File size`}>
                {fileSize == null ? t`Not available` : formatBytes(fileSize)}
              </Fact>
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

        {errors.length > 0 ? (
          <NoteList title={t`Errors`} notes={errors} />
        ) : null}
        {warnings.length > 0 ? (
          <NoteList title={t`Warnings`} notes={warnings} />
        ) : null}

        <Card size="sm">
          <CardHeader>
            <CardTitle>
              <Trans>Contents</Trans>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {contentStats.length > 0 ? (
              <dl
                className="grid grid-cols-2 gap-4"
                aria-label={t`Export contents`}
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
                  Content totals are available after the export finishes.
                </Trans>
              </p>
            )}
          </CardContent>
        </Card>
      </div>
    </AppAdaptiveDialog>
  );
}
