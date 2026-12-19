import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { type ReactNode, useState } from "react";
import type { SyncRunResponse } from "../../../api/generated/types.gen";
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

const STATUS_LABEL = {
  pending: msg`Queued`,
  running: msg`Running`,
  completed: msg`Completed`,
  partial: msg`Completed with warnings`,
  failed: msg`Failed`,
  cancelled: msg`Cancelled`,
} as const;

const TRIGGER_LABEL = {
  scheduled: msg`Scheduled`,
  manual: msg`Sync now`,
  rebuild: msg`Rebuild vault`,
  verify: msg`Verify vault`,
  config_change: msg`Configuration change`,
} as const;

const MODE_LABEL = {
  incremental: msg`Incremental`,
  full: msg`Full rebuild`,
  verify: msg`Verify`,
} as const;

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
 * One SyncRun's full record — mirrors `ExportDetailsDialog`, the established
 * shape for a job's details overlay (docs/features/settings.md).
 */
export function SyncRunDetailsDialog({
  run: incoming,
  onClose,
}: {
  run: SyncRunResponse | null;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const [run, setRun] = useState(incoming);
  if (incoming && incoming !== run) setRun(incoming);
  const open = incoming !== null;

  if (!run) return null;

  const warnings = run.warnings ?? [];
  const errors = run.errors ?? [];
  const statusVariant = run.status === "failed" ? "destructive" : "secondary";

  return (
    <AppAdaptiveDialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={t`Sync run details`}
      description={t`What this run did and reported.`}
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
            <dl className="grid grid-cols-2 gap-4" aria-label={t`Run overview`}>
              <Fact label={t`Status`}>
                <Badge variant={statusVariant}>
                  {t(STATUS_LABEL[run.status])}
                </Badge>
              </Fact>
              <Fact label={t`Triggered by`}>
                {t(TRIGGER_LABEL[run.trigger])}
              </Fact>
              <Fact label={t`Mode`}>{t(MODE_LABEL[run.mode])}</Fact>
              <Fact label={t`Started`}>{dateTime(run.started_at)}</Fact>
              <Fact label={t`Finished`}>{dateTime(run.completed_at)}</Fact>
              <Fact label={t`Progress`}>
                {run.total_items > 0
                  ? t`${formatNumber(run.processed_items)} of ${formatNumber(run.total_items)} items`
                  : `${Math.round(run.progress)}%`}
              </Fact>
            </dl>
          </CardContent>
        </Card>

        <Card size="sm">
          <CardHeader>
            <CardTitle>
              <Trans>Changes</Trans>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-2 gap-4" aria-label={t`Run changes`}>
              <Fact label={t`Notes written`}>
                {formatNumber(run.notes_written)}
              </Fact>
              <Fact label={t`Notes skipped`}>
                {formatNumber(run.notes_skipped)}
              </Fact>
              <Fact label={t`Notes moved`}>
                {formatNumber(run.notes_moved)}
              </Fact>
              <Fact label={t`Notes deleted`}>
                {formatNumber(run.notes_deleted)}
              </Fact>
              <Fact label={t`Media copied`}>
                {formatNumber(run.media_copied)}
              </Fact>
              <Fact label={t`Media linked`}>
                {formatNumber(run.media_linked)}
              </Fact>
            </dl>
          </CardContent>
        </Card>

        {warnings.length > 0 || errors.length > 0 ? (
          <Card size="sm">
            <CardHeader>
              <CardTitle>
                {errors.length > 0 ? t`Errors` : t`Warnings`}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="jv-body m-0 flex list-disc flex-col gap-1 pl-4">
                {errors.map((message) => (
                  <li key={message} className="text-destructive">
                    {message}
                  </li>
                ))}
                {warnings.map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            </CardContent>
          </Card>
        ) : null}
      </div>
    </AppAdaptiveDialog>
  );
}
