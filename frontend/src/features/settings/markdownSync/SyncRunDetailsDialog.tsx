import { type ReactNode, useState } from "react";
import type { SyncRunResponse } from "../../../api/generated/types.gen";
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
  pending: "Queued",
  running: "Running",
  completed: "Completed",
  partial: "Completed with warnings",
  failed: "Failed",
  cancelled: "Cancelled",
} as const;

const TRIGGER_LABEL = {
  scheduled: "Scheduled",
  manual: "Sync now",
  rebuild: "Rebuild vault",
  verify: "Verify vault",
  config_change: "Configuration change",
} as const;

const MODE_LABEL = {
  incremental: "Incremental",
  full: "Full rebuild",
  verify: "Verify",
} as const;

function dateTime(value: string | null | undefined): string {
  if (!value) return "Not finished";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not available";
  return new Intl.DateTimeFormat(undefined, {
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
      title="Sync run details"
      description="What this run did and reported."
      size="md"
      footer={
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <Card size="sm">
          <CardHeader>
            <CardTitle>Overview</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-2 gap-4" aria-label="Run overview">
              <Fact label="Status">
                <Badge variant={statusVariant}>
                  {STATUS_LABEL[run.status]}
                </Badge>
              </Fact>
              <Fact label="Triggered by">{TRIGGER_LABEL[run.trigger]}</Fact>
              <Fact label="Mode">{MODE_LABEL[run.mode]}</Fact>
              <Fact label="Started">{dateTime(run.started_at)}</Fact>
              <Fact label="Finished">{dateTime(run.completed_at)}</Fact>
              <Fact label="Progress">
                {run.total_items > 0
                  ? `${run.processed_items.toLocaleString()} of ${run.total_items.toLocaleString()} items`
                  : `${Math.round(run.progress)}%`}
              </Fact>
            </dl>
          </CardContent>
        </Card>

        <Card size="sm">
          <CardHeader>
            <CardTitle>Changes</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-2 gap-4" aria-label="Run changes">
              <Fact label="Notes written">
                {run.notes_written.toLocaleString()}
              </Fact>
              <Fact label="Notes skipped">
                {run.notes_skipped.toLocaleString()}
              </Fact>
              <Fact label="Notes moved">
                {run.notes_moved.toLocaleString()}
              </Fact>
              <Fact label="Notes deleted">
                {run.notes_deleted.toLocaleString()}
              </Fact>
              <Fact label="Media copied">
                {run.media_copied.toLocaleString()}
              </Fact>
              <Fact label="Media linked">
                {run.media_linked.toLocaleString()}
              </Fact>
            </dl>
          </CardContent>
        </Card>

        {warnings.length > 0 || errors.length > 0 ? (
          <Card size="sm">
            <CardHeader>
              <CardTitle>{errors.length > 0 ? "Errors" : "Warnings"}</CardTitle>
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
