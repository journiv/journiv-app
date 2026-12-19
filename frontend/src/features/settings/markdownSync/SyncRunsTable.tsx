import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { InfoIcon } from "lucide-react";
import { useState } from "react";
import type { SyncRunResponse } from "../../../api/generated/types.gen";
import { formatLocale, formatNumber } from "../../../app/i18n/i18n";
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
  pending: msg`Queued`,
  running: msg`Running`,
  completed: msg`Completed`,
  partial: msg`Partial`,
  failed: msg`Failed`,
  cancelled: msg`Cancelled`,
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
  scheduled: msg`Scheduled`,
  manual: msg`Sync now`,
  rebuild: msg`Rebuild`,
  verify: msg`Verify`,
  config_change: msg`Config change`,
} as const;

function dateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(formatLocale(), {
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
  const { t } = useLingui();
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
            <TableHead>
              <Trans>Started</Trans>
            </TableHead>
            <TableHead>
              <Trans>Trigger</Trans>
            </TableHead>
            <TableHead>
              <Trans>Notes</Trans>
            </TableHead>
            <TableHead>
              <Trans>Status</Trans>
            </TableHead>
            <TableHead className="text-right">
              <Trans>Actions</Trans>
            </TableHead>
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
                <TableCell>{t(TRIGGER_LABEL[run.trigger])}</TableCell>
                <TableCell>{formatNumber(run.notes_written)}</TableCell>
                <TableCell>
                  <span className={`jv-sync-status ${STATUS_TONE[run.status]}`}>
                    {active ? (
                      <Spinner aria-hidden="true" className="size-3.5" />
                    ) : null}
                    {t(STATUS_LABEL[run.status])}
                    {active && run.progress > 0
                      ? ` · ${Math.round(run.progress)}%`
                      : ""}
                  </span>
                </TableCell>
                <TableCell className="jv-sync-table__actions">
                  <IconButton
                    label={t`View sync run details`}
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
