import { InfoIcon } from "lucide-react";
import { useState } from "react";
import type { SyncRunResponse } from "../../../api/generated/types.gen";
import { IconButton } from "../../../components/ui/icon-button";
import { Spinner } from "../../../components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../../components/ui/table";
import { SyncRunDetailsDialog } from "./SyncRunDetailsDialog";

const STATUS_LABEL = {
  pending: "Queued",
  running: "Running",
  completed: "Completed",
  partial: "Partial",
  failed: "Failed",
  cancelled: "Cancelled",
} as const;

const STATUS_TONE = {
  pending: "jv-sync-status--warn",
  running: "jv-sync-status--warn",
  completed: "jv-sync-status--ok",
  partial: "jv-sync-status--warn",
  failed: "jv-sync-status--bad",
  cancelled: "jv-sync-status--bad",
} as const;

const TRIGGER_LABEL = {
  scheduled: "Scheduled",
  manual: "Sync now",
  rebuild: "Rebuild",
  verify: "Verify",
  config_change: "Config change",
} as const;

function dateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function isActive(status: SyncRunResponse["status"]) {
  return status === "pending" || status === "running";
}

/** The Activity section's recent-runs history — newest first, capped at
 *  `limit` (no keyset pagination yet; the backend caps this endpoint). */
export function SyncRunsTable({ runs }: { runs: SyncRunResponse[] }) {
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const detailsRun = detailsId
    ? (runs.find((run) => run.id === detailsId) ?? null)
    : null;

  if (runs.length === 0) return null;

  return (
    <>
      <Table className="jv-sync-table">
        <TableHeader>
          <TableRow>
            <TableHead>Started</TableHead>
            <TableHead>Trigger</TableHead>
            <TableHead>Notes</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {runs.map((run) => {
            const active = isActive(run.status);
            return (
              <TableRow key={run.id}>
                <TableCell>
                  {/* A queued run, or one that never started, has no start
                      time yet: show when it was queued. */}
                  {dateTime(run.started_at ?? run.created_at)}
                </TableCell>
                <TableCell>{TRIGGER_LABEL[run.trigger]}</TableCell>
                <TableCell>{run.notes_written.toLocaleString()}</TableCell>
                <TableCell>
                  <span className={`jv-sync-status ${STATUS_TONE[run.status]}`}>
                    {active ? (
                      <Spinner aria-hidden="true" className="size-3.5" />
                    ) : null}
                    {STATUS_LABEL[run.status]}
                    {active && run.progress > 0
                      ? ` · ${Math.round(run.progress)}%`
                      : ""}
                  </span>
                </TableCell>
                <TableCell className="jv-sync-table__actions">
                  <IconButton
                    label="View sync run details"
                    size="sm"
                    onClick={() => setDetailsId(run.id)}
                  >
                    <InfoIcon aria-hidden="true" />
                  </IconButton>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      <SyncRunDetailsDialog
        run={detailsRun}
        onClose={() => setDetailsId(null)}
      />
    </>
  );
}
