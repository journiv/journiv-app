import { Trans, useLingui } from "@lingui/react/macro";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { api } from "../../../api/client/api";
import { ApiError } from "../../../api/client/errors";
import type {
  ExportJobStatusResponse,
  ExportFormat,
  ExportType,
} from "../../../api/generated/types.gen";
import { queryKeys } from "../../../api/query/keys";
import {
  exportDownloadQuery,
  exportJobQuery,
  exportJobsQuery,
  journalsQuery,
} from "../../../api/query/options";
import { AppConfirmDialog } from "../../../components/journiv/AppConfirmDialog";
import { Button } from "../../../components/ui/button";
import { Checkbox } from "../../../components/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldSet,
  FieldTitle,
} from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { RadioGroup, RadioGroupItem } from "../../../components/ui/radio-group";
import { Spinner } from "../../../components/ui/spinner";
import { Switch } from "../../../components/ui/switch";
import { formatBytes } from "../../../lib/formatBytes";
import { groupJournals } from "../../../lib/journalOrder";
import { isNativeApp } from "../../../platform/env";
import { canExportFrom } from "../../sharing/permissions";
import { SettingsRow, SettingsSection } from "../SettingsSection";
import { ExportDetailsDialog } from "./ExportDetailsDialog";
import { downloadExport, exportDownloadUrl } from "./downloadExport";
import { exportDownloadLabel } from "./exportLabels";
import { JobProgress } from "./JobProgress";
import { RecentJobsTable } from "./RecentJobsTable";
import "./backup.css";
import { plural } from "@lingui/core/macro";
import { formatNumber } from "../../../app/i18n/i18n";

function num(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Structured API `detail` string for a refusal or unavailable worker, else `null`. */
function exportErrorDetail(error: unknown): string | null {
  if (
    !(error instanceof ApiError) ||
    (error.status !== 400 && error.status !== 503)
  ) {
    return null;
  }
  const body = error.body;
  if (body && typeof body === "object" && "detail" in body) {
    const detail = (body as { detail: unknown }).detail;
    if (typeof detail === "string" && detail.trim()) {
      return detail.trim();
    }
  }
  return null;
}

/** The mobile app has no download link to follow: it saves the file itself. */
function SaveExportButton({ job }: { job: ExportJobStatusResponse }) {
  const save = useMutation({ mutationFn: downloadExport });
  return (
    <>
      <Button
        variant="default"
        disabled={save.isPending}
        onClick={() => save.mutate(job)}
      >
        {save.isPending && <Spinner data-icon="inline-start" aria-hidden />}
        {exportDownloadLabel(job)}
      </Button>
      {save.isError && (
        <p className="jv-settings__alert" role="alert">
          <Trans>The export couldn’t be downloaded. Try again.</Trans>
        </p>
      )}
    </>
  );
}

export function ExportPage() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [format, setFormat] = useState<ExportFormat>("journiv");
  const [scope, setScope] = useState<ExportType>("full");
  const [journalIds, setJournalIds] = useState<Set<string>>(new Set());
  const [includeMedia, setIncludeMedia] = useState(true);
  const [includeEntryless, setIncludeEntryless] = useState(false);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [jobId, setJobId] = useState("");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);

  const journals = useQuery(journalsQuery());
  const history = useInfiniteQuery(exportJobsQuery());

  // A job may already be running from an earlier visit or another tab; the
  // history list is the source of truth for "is an export in flight".
  const historyJobs = (history.data?.pages ?? []).flatMap((page) => page.items);
  const runningFromHistory = historyJobs.find(
    (job) => job.status === "pending" || job.status === "running",
  );
  const trackedId = jobId || runningFromHistory?.id || "";
  const tracked = useQuery({
    ...exportJobQuery(trackedId),
    enabled: Boolean(trackedId),
  });

  const status = tracked.data?.status;
  const inProgress = status === "pending" || status === "running";
  const ready = status === "completed" || status === "partial";
  const failed = status === "failed";
  const cancelled = status === "cancelled";
  // Disable "Create export" while any export job is still in flight — the one
  // this session started, or one already running from an earlier visit.
  const anotherRunning = Boolean(
    runningFromHistory && runningFromHistory.id !== jobId,
  );
  const busy = inProgress || anotherRunning;

  const groups = useMemo(
    () => groupJournals((journals.data ?? []).filter(canExportFrom)),
    [journals.data],
  );

  // A chosen journal may since have become one you can only view, or left.
  const chosenJournalIds = [...groups.active, ...groups.archived]
    .map((journal) => journal.id)
    .filter((id) => journalIds.has(id));

  const offersDateRange = format === "pdf";
  const invalidDateRange =
    offersDateRange &&
    Boolean(startDate) &&
    Boolean(endDate) &&
    startDate > endDate;
  const valid =
    (scope === "full" || chosenJournalIds.length > 0) && !invalidDateRange;
  // Moments without an entry belong to no journal, so a PDF export has
  // somewhere to put them only when the scope is everything.
  const offersEntryless = format === "pdf" && scope === "full";

  const create = useMutation({
    mutationFn: () =>
      api.createExport({
        export_type: scope,
        export_format: format,
        include_media: includeMedia,
        ...(scope === "journal" ? { journal_ids: chosenJournalIds } : {}),
        ...(offersEntryless && includeEntryless
          ? { include_entryless: true }
          : {}),
        ...(offersDateRange && startDate ? { start_date: startDate } : {}),
        ...(offersDateRange && endDate ? { end_date: endDate } : {}),
      }),
    onSuccess: async (job) => {
      setJobId(job.id);
      await queryClient.invalidateQueries({ queryKey: queryKeys.exportJobs });
    },
  });

  const cancel = useMutation({
    mutationFn: () => api.cancelExport(trackedId),
    onSuccess: async (job) => {
      setConfirmingCancel(false);
      // Adopt a job that was only being tracked from history so the cancelled
      // notice below has something to show.
      setJobId(job.id);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.exportJob(job.id),
        }),
        queryClient.invalidateQueries({ queryKey: queryKeys.exportJobs }),
      ]);
    },
  });

  // Only sign a download for a job the user started this session; older
  // completed exports are re-downloaded from the history table.
  const link = useQuery({
    ...exportDownloadQuery(jobId),
    enabled: Boolean(jobId) && ready && !isNativeApp(),
  });

  const stats = tracked.data?.result_data ?? undefined;
  const entryCount = num(stats?.entry_count);
  const mediaCount = num(stats?.media_count);
  const journalCount = num(stats?.journal_count);
  // A Markdown vault records moments and linked notes instead of entries.
  const momentCount = num(stats?.moment_count);
  const stubCount = num(stats?.stub_count);
  const missingMedia = num(stats?.missing_media_count);
  // A partial job still has a file; its warnings say what was left out.
  const resultWarnings = [...new Set(tracked.data?.warnings ?? [])];

  function toggleJournal(id: string, on: boolean) {
    setJournalIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  return (
    <div className="jv-settings__body">
      <SettingsSection
        title={t`Export`}
        intro={t`Create a portable archive in the background. Nothing downloads until you choose the download action.`}
        footer={
          jobId && !failed && !cancelled && !ready ? undefined : (
            <Button
              // Once an export is ready, downloading it is the main action.
              variant={ready ? "outline" : "default"}
              // Hold the action until history loads: only then is it known
              // whether an export is already running from another visit or tab.
              disabled={create.isPending || busy || !valid || history.isLoading}
              onClick={() => {
                setJobId("");
                create.mutate();
              }}
            >
              {create.isPending ? (
                <Spinner aria-hidden="true" data-icon="inline-start" />
              ) : null}
              {create.isPending ? t`Starting…` : t`Create export`}
            </Button>
          )
        }
      >
        <SettingsRow label={t`Format`}>
          <FieldSet>
            <RadioGroup
              name="export-format"
              value={format}
              onValueChange={(next) => setFormat(next as ExportFormat)}
              disabled={create.isPending || busy}
            >
              <FieldLabel htmlFor="export-format-journiv">
                <Field orientation="horizontal">
                  <RadioGroupItem id="export-format-journiv" value="journiv" />
                  <FieldContent>
                    <FieldTitle>
                      <Trans>Journiv archive (.zip)</Trans>
                    </FieldTitle>
                    <FieldDescription>
                      <Trans>
                        Complete data.json plus media. Re-importable into
                        Journiv.
                      </Trans>
                    </FieldDescription>
                  </FieldContent>
                </Field>
              </FieldLabel>
              <FieldLabel htmlFor="export-format-markdown">
                <Field orientation="horizontal">
                  <RadioGroupItem
                    id="export-format-markdown"
                    value="markdown_vault"
                  />
                  <FieldContent>
                    <FieldTitle>
                      <Trans>Markdown vault (.zip)</Trans>
                    </FieldTitle>
                    <FieldDescription>
                      <Trans>
                        One Markdown file per Moment with media. Open it as an
                        Obsidian vault.
                      </Trans>
                    </FieldDescription>
                  </FieldContent>
                </Field>
              </FieldLabel>
              <FieldLabel htmlFor="export-format-pdf">
                <Field orientation="horizontal">
                  <RadioGroupItem id="export-format-pdf" value="pdf" />
                  <FieldContent>
                    <FieldTitle>
                      <Trans>PDF</Trans>
                    </FieldTitle>
                    <FieldDescription>
                      <Trans>
                        A readable, printable document with a cover and every
                        entry, one PDF per journal. Several journals download as
                        a .zip. Very large journals may be skipped, and the
                        export will tell you which.
                      </Trans>
                    </FieldDescription>
                  </FieldContent>
                </Field>
              </FieldLabel>
            </RadioGroup>
          </FieldSet>
        </SettingsRow>

        <SettingsRow label={t`Scope`}>
          <FieldSet>
            <RadioGroup
              name="export-scope"
              value={scope}
              onValueChange={(next) => setScope(next as ExportType)}
              disabled={create.isPending || busy}
            >
              <FieldLabel htmlFor="export-scope-full">
                <Field orientation="horizontal">
                  <RadioGroupItem id="export-scope-full" value="full" />
                  <FieldContent>
                    <FieldTitle>
                      <Trans>Everything</Trans>
                    </FieldTitle>
                    <FieldDescription>
                      <Trans>Every journal, entry, and its metadata.</Trans>
                    </FieldDescription>
                  </FieldContent>
                </Field>
              </FieldLabel>
              <FieldLabel htmlFor="export-scope-journal">
                <Field orientation="horizontal">
                  <RadioGroupItem id="export-scope-journal" value="journal" />
                  <FieldContent>
                    <FieldTitle>
                      <Trans>Choose journals</Trans>
                    </FieldTitle>
                    <FieldDescription>
                      <Trans>Export only the journals you select.</Trans>
                    </FieldDescription>
                  </FieldContent>
                </Field>
              </FieldLabel>
            </RadioGroup>
          </FieldSet>

          {scope === "journal" ? (
            journals.isLoading ? (
              <p className="jv-caption">
                <Trans>Loading journals…</Trans>
              </p>
            ) : groups.active.length + groups.archived.length === 0 ? (
              <p className="jv-caption">
                <Trans>You have no journals to export.</Trans>
              </p>
            ) : (
              <FieldSet className="jv-backup-journals">
                {[...groups.active, ...groups.archived].map((journal) => (
                  <FieldLabel
                    key={journal.id}
                    htmlFor={`export-journal-${journal.id}`}
                  >
                    <Field orientation="horizontal">
                      <Checkbox
                        id={`export-journal-${journal.id}`}
                        checked={journalIds.has(journal.id)}
                        disabled={create.isPending || busy}
                        onCheckedChange={(on) =>
                          toggleJournal(journal.id, on === true)
                        }
                      />
                      <FieldContent>
                        <FieldTitle>
                          {journal.title}
                          {journal.is_archived ? (
                            <span className="jv-backup-journals__archived">
                              {" · "}
                              <Trans>Archived</Trans>
                            </span>
                          ) : null}
                        </FieldTitle>
                      </FieldContent>
                    </Field>
                  </FieldLabel>
                ))}
              </FieldSet>
            )
          ) : null}
        </SettingsRow>

        {offersDateRange ? (
          <SettingsRow
            label={t`Date range`}
            description={t`Optional. Leave blank to export all dates. Both dates are included.`}
          >
            <div className="jv-backup-daterange">
              <Field>
                <FieldLabel htmlFor="export-start-date">
                  <Trans>From</Trans>
                </FieldLabel>
                <Input
                  id="export-start-date"
                  type="date"
                  value={startDate}
                  max={endDate || undefined}
                  aria-invalid={invalidDateRange || undefined}
                  disabled={create.isPending || busy}
                  onChange={(event) => setStartDate(event.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="export-end-date">
                  <Trans>To</Trans>
                </FieldLabel>
                <Input
                  id="export-end-date"
                  type="date"
                  value={endDate}
                  min={startDate || undefined}
                  aria-invalid={invalidDateRange || undefined}
                  disabled={create.isPending || busy}
                  onChange={(event) => setEndDate(event.target.value)}
                />
              </Field>
            </div>
            {startDate || endDate ? (
              <div className="jv-backup-daterange__actions">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={create.isPending || busy}
                  onClick={() => {
                    setStartDate("");
                    setEndDate("");
                  }}
                >
                  <Trans>Clear dates</Trans>
                </Button>
              </div>
            ) : null}
            {invalidDateRange ? (
              <p className="jv-settings__alert" role="alert">
                <Trans>Start date must be on or before the end date.</Trans>
              </p>
            ) : null}
          </SettingsRow>
        ) : null}

        <SettingsRow
          label={t`Include media`}
          htmlFor="export-media"
          description={
            format === "pdf"
              ? t`Embeds photos in the PDF. Turn off for a smaller, text-only document.`
              : t`Adds original photos and files to the archive.`
          }
          inline
        >
          <Switch
            id="export-media"
            checked={includeMedia}
            onCheckedChange={(checked) => setIncludeMedia(checked === true)}
            disabled={create.isPending || busy}
          />
        </SettingsRow>

        {offersEntryless ? (
          <SettingsRow
            label={t`Include Moments without an entry`}
            htmlFor="export-entryless"
            description={t`Adds a separate PDF of Moments you logged without writing an entry.`}
            inline
          >
            <Switch
              id="export-entryless"
              checked={includeEntryless}
              onCheckedChange={(checked) =>
                setIncludeEntryless(checked === true)
              }
              disabled={create.isPending || busy}
            />
          </SettingsRow>
        ) : null}
      </SettingsSection>

      {create.isError ? (
        <p className="jv-settings__alert" role="alert">
          {exportErrorDetail(create.error) ?? (
            <Trans>
              The export couldn’t be started. Use Create export to try again.
            </Trans>
          )}
        </p>
      ) : null}

      {trackedId && inProgress && tracked.data ? (
        <div className="jv-backup-jobpanel">
          <JobProgress
            label={t`Preparing export`}
            progress={tracked.data.progress}
            processed={tracked.data.processed_items}
            total={tracked.data.total_items}
          />
          <Button
            variant="secondary"
            disabled={cancel.isPending}
            onClick={() => setConfirmingCancel(true)}
          >
            {cancel.isPending ? t`Cancelling…` : t`Cancel`}
          </Button>
        </div>
      ) : null}

      <AppConfirmDialog
        open={confirmingCancel}
        onOpenChange={(open) => {
          if (!open && !cancel.isPending) {
            setConfirmingCancel(false);
            cancel.reset();
          }
        }}
        title={t`Cancel this export?`}
        description={t`The job stops and no archive is produced.`}
        confirmLabel={t`Cancel job`}
        pending={cancel.isPending}
        onConfirm={() => cancel.mutate()}
      >
        {cancel.isError ? (
          <p className="jv-settings__alert" role="alert">
            <Trans>It couldn’t be cancelled. Try again.</Trans>
          </p>
        ) : undefined}
      </AppConfirmDialog>

      {jobId && ready ? (
        <div className="jv-backup-result" role="status">
          <p className="jv-backup-result__headline">
            {status === "partial"
              ? t`Your export is ready — some items were skipped.`
              : t`Your export is ready.`}
          </p>
          <ul className="jv-backup-result__stats">
            {journalCount != null ? (
              <li>
                {plural(journalCount, {
                  one: `${formatNumber(journalCount)} journal`,
                  other: `${formatNumber(journalCount)} journals`,
                })}
              </li>
            ) : null}
            {entryCount != null ? (
              <li>
                {plural(entryCount, {
                  one: `${formatNumber(entryCount)} entry`,
                  other: `${formatNumber(entryCount)} entries`,
                })}
              </li>
            ) : null}
            {momentCount != null ? (
              <li>
                {plural(momentCount, {
                  one: `${formatNumber(momentCount)} moment`,
                  other: `${formatNumber(momentCount)} moments`,
                })}
              </li>
            ) : null}
            {stubCount != null ? (
              <li>
                {plural(stubCount, {
                  one: `${formatNumber(stubCount)} linked note`,
                  other: `${formatNumber(stubCount)} linked notes`,
                })}
              </li>
            ) : null}
            {tracked.data?.include_media && mediaCount != null ? (
              <li>
                {plural(mediaCount, {
                  one: `${formatNumber(mediaCount)} media file`,
                  other: `${formatNumber(mediaCount)} media files`,
                })}
              </li>
            ) : null}
            {tracked.data?.file_size ? (
              <li>{formatBytes(tracked.data.file_size)}</li>
            ) : null}
            {missingMedia != null && missingMedia > 0 ? (
              <li className="jv-backup-result__warn">
                <Trans>{formatNumber(missingMedia)} media missing</Trans>
              </li>
            ) : null}
          </ul>
          {resultWarnings.length > 0 ? (
            <ul
              className="jv-backup-result__notes"
              aria-label={t`Export warnings`}
            >
              {resultWarnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          ) : null}
          {isNativeApp() && tracked.data ? (
            <SaveExportButton job={tracked.data} />
          ) : link.data?.signed_url ? (
            <Button
              variant="default"
              nativeButton={false}
              render={<a href={exportDownloadUrl(link.data.signed_url)} />}
            >
              {tracked.data
                ? exportDownloadLabel(tracked.data)
                : t`Download archive`}
            </Button>
          ) : link.isError ? (
            <p className="jv-settings__alert" role="alert">
              <Trans>The download link couldn’t be prepared.</Trans>{" "}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void link.refetch()}
              >
                <Trans>Try again</Trans>
              </Button>
            </p>
          ) : (
            <p className="jv-caption">
              <Trans>Preparing download…</Trans>
            </p>
          )}
        </div>
      ) : null}

      {jobId && failed ? (
        <p className="jv-settings__alert" role="alert">
          <Trans>The export couldn’t be completed.</Trans>{" "}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setDetailsOpen(true)}
          >
            <Trans>View details</Trans>
          </Button>{" "}
          <Button variant="ghost" size="sm" onClick={() => setJobId("")}>
            <Trans>Create a new export</Trans>
          </Button>
        </p>
      ) : null}

      {jobId && cancelled ? (
        <p className="jv-caption" role="status">
          <Trans>Export cancelled.</Trans>{" "}
          <Button variant="ghost" size="sm" onClick={() => setJobId("")}>
            <Trans>Create a new export</Trans>
          </Button>
        </p>
      ) : null}

      {!jobId && runningFromHistory && tracked.data && inProgress ? (
        <p className="jv-caption" role="status">
          <Trans>
            An export is already running. It will appear below when it finishes.
          </Trans>
        </p>
      ) : null}

      <ExportDetailsDialog
        job={detailsOpen ? (tracked.data ?? null) : null}
        onClose={() => setDetailsOpen(false)}
      />

      <RecentJobsTable kind="export" />
    </div>
  );
}
