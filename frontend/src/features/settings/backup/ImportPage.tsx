import { plural } from "@lingui/core/macro";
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
import { queryKeys } from "../../../api/query/keys";
import {
  importJobQuery,
  importJobsQuery,
  instanceConfigQuery,
} from "../../../api/query/options";
import { AppConfirmDialog } from "../../../components/journiv/AppConfirmDialog";
import { Button } from "../../../components/ui/button";
import { Dropzone } from "../../../components/ui/dropzone";
import { NativeSelect } from "../../../components/ui/native-select";
import { Spinner } from "../../../components/ui/spinner";
import { formatBytes } from "../../../lib/formatBytes";
import { SettingsRow, SettingsSection } from "../SettingsSection";
import { ImportResultSummary } from "./ImportResultSummary";
import { IMPORT_SOURCES, type ImportSourceOption } from "./importSources";
import { JobProgress } from "./JobProgress";
import { RecentJobsTable } from "./RecentJobsTable";
import "./backup.css";
import { formatNumber } from "../../../app/i18n/i18n";

const ACCEPT = ".zip,.daylio,application/zip";

/** Structured API `detail` string for a refusal or unavailable worker, else `null`. */
function uploadErrorDetail(error: unknown): string | null {
  if (
    !(error instanceof ApiError) ||
    (error.status !== 400 && error.status !== 413 && error.status !== 503)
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

export function ImportPage() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [source, setSource] = useState<ImportSourceOption["value"]>("journiv");
  const [file, setFile] = useState<File | null>(null);
  const [jobId, setJobId] = useState("");
  const [confirmingCancel, setConfirmingCancel] = useState(false);

  const config = useQuery(instanceConfigQuery());
  const history = useInfiniteQuery(importJobsQuery());

  const historyJobs = (history.data?.pages ?? []).flatMap((page) => page.items);
  const runningFromHistory = historyJobs.find(
    (job) => job.status === "pending" || job.status === "running",
  );
  const trackedId = jobId || runningFromHistory?.id || "";
  const tracked = useQuery({
    ...importJobQuery(trackedId),
    enabled: Boolean(trackedId),
  });

  const status = tracked.data?.status;
  const inProgress = status === "pending" || status === "running";
  const done = status === "completed" || status === "partial";
  const failed = status === "failed";
  const cancelled = status === "cancelled";
  // A failed or cancelled job is done with — its id lingers only so the notice
  // below has something to show. Treat it as "nothing tracked" so the form
  // reopens for another attempt without a separate reset click.
  const settled = failed || cancelled;
  const anotherRunning = Boolean(
    runningFromHistory && runningFromHistory.id !== jobId,
  );
  const busy = inProgress || anotherRunning;

  const maxBytes =
    (config.data?.import_export_max_file_size_mb ?? 0) * 1024 * 1024;
  const sourceHint = useMemo(() => {
    const hint = IMPORT_SOURCES.find((item) => item.value === source)?.hint;
    return hint ? t(hint) : "";
  }, [source, t]);

  const tooLarge = Boolean(file && maxBytes > 0 && file.size > maxBytes);
  const badExtension = Boolean(
    file &&
      !/\.(zip|daylio)$/i.test(file.name) &&
      file.type !== "application/zip",
  );
  const fileSize = formatBytes(file?.size);
  const maxMegabytes = formatNumber(
    config.data?.import_export_max_file_size_mb ?? 0,
  );
  const fileError = tooLarge
    ? t`That file is ${fileSize}. The maximum is ${maxMegabytes} MB.`
    : badExtension
      ? t`Choose a .zip archive (or a .daylio file for Daylio).`
      : null;

  const upload = useMutation({
    mutationFn: () => api.uploadImport(file as File, source),
    onSuccess: async (job) => {
      setJobId(job.id);
      setFile(null);
      await queryClient.invalidateQueries({ queryKey: queryKeys.importJobs });
    },
  });

  const cancel = useMutation({
    mutationFn: () => api.cancelImport(trackedId),
    onSuccess: async (job) => {
      setConfirmingCancel(false);
      // Adopt a job that was only being tracked from history so the cancelled
      // notice below has something to show.
      setJobId(job.id);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.importJob(job.id),
        }),
        queryClient.invalidateQueries({ queryKey: queryKeys.importJobs }),
      ]);
    },
  });

  const canStart =
    Boolean(file) &&
    !fileError &&
    !busy &&
    !upload.isPending &&
    // Don't start an upload whose size we can't check yet — `maxBytes` is 0
    // until the instance config resolves, which would skip the limit silently.
    Boolean(config.data) &&
    // Until history loads it's unknown whether an import is already running
    // from another visit or tab.
    !history.isLoading &&
    (!jobId || settled);

  return (
    <div className="jv-settings__body">
      <SettingsSection
        title={t`Import`}
        intro={t`Bring in an export from Journiv or another journalling app. The import runs as a background job and reports item progress.`}
        footer={
          jobId && !failed && !cancelled ? undefined : (
            <Button
              variant="default"
              disabled={!canStart}
              onClick={() => {
                setJobId("");
                upload.mutate();
              }}
            >
              {upload.isPending ? (
                <Spinner aria-hidden="true" data-icon="inline-start" />
              ) : null}
              {upload.isPending ? t`Uploading…` : t`Start import`}
            </Button>
          )
        }
      >
        <SettingsRow
          label={t`Source`}
          htmlFor="import-source"
          description={sourceHint}
        >
          <NativeSelect
            id="import-source"
            value={source}
            disabled={(Boolean(jobId) && !settled) || busy}
            onChange={(event) =>
              setSource(event.target.value as ImportSourceOption["value"])
            }
          >
            {IMPORT_SOURCES.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </NativeSelect>
        </SettingsRow>

        <SettingsRow
          label={t`Archive file`}
          description={
            config.data?.import_export_max_file_size_mb
              ? t`A .zip archive, up to ${config.data.import_export_max_file_size_mb} MB.`
              : t`A .zip archive for the selected source.`
          }
        >
          <Dropzone
            label={t`Import archive`}
            value={file}
            onValueChange={setFile}
            accept={ACCEPT}
            disabled={(Boolean(jobId) && !settled) || busy}
            aria-invalid={Boolean(fileError)}
            aria-describedby={fileError ? "import-file-error" : undefined}
            hint={t`ZIP archive`}
          />
          {fileError ? (
            <p
              id="import-file-error"
              className="jv-settings__alert"
              role="alert"
            >
              {fileError}
            </p>
          ) : null}
        </SettingsRow>
      </SettingsSection>

      {upload.isError ? (
        <p className="jv-settings__alert" role="alert">
          {uploadErrorDetail(upload.error) ?? (
            <Trans>
              The import couldn’t be started. Check the file and use Start
              import to try again.
            </Trans>
          )}
        </p>
      ) : null}

      {trackedId && inProgress && tracked.data ? (
        <div className="jv-backup-jobpanel">
          <JobProgress
            label={t`Importing`}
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
        title={t`Cancel this import?`}
        description={t`The job stops at its next checkpoint. Anything already imported is kept.`}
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

      {jobId && done && tracked.data ? (
        <ImportResultSummary
          status={tracked.data.status}
          resultData={tracked.data.result_data ?? undefined}
          warnings={tracked.data.warnings ?? undefined}
          processed={tracked.data.processed_items}
          total={tracked.data.total_items}
        />
      ) : null}

      {jobId && failed ? (
        <p className="jv-settings__alert" role="alert">
          {tracked.data ? (
            <Trans>
              The import couldn’t be completed after{" "}
              {formatNumber(tracked.data.processed_items)} of{" "}
              {formatNumber(tracked.data.total_items)} items. Your existing
              journal data was not removed.
            </Trans>
          ) : (
            <Trans>
              The import couldn’t be completed. Your existing journal data was
              not removed.
            </Trans>
          )}{" "}
          <Button variant="ghost" size="sm" onClick={() => setJobId("")}>
            <Trans>Start another import</Trans>
          </Button>
        </p>
      ) : null}

      {jobId && cancelled ? (
        <p className="jv-caption" role="status">
          {tracked.data && tracked.data.processed_items > 0
            ? plural(tracked.data.processed_items, {
                one: `Import cancelled. ${formatNumber(tracked.data.processed_items)} item was already imported before it stopped and was kept — review it in your journals.`,
                other: `Import cancelled. ${formatNumber(tracked.data.processed_items)} items were already imported before it stopped and were kept — review them in your journals.`,
              })
            : t`Import cancelled before anything was imported.`}{" "}
          <Button variant="ghost" size="sm" onClick={() => setJobId("")}>
            <Trans>Start another import</Trans>
          </Button>
        </p>
      ) : null}

      {!jobId && anotherRunning ? (
        <p className="jv-caption" role="status">
          <Trans>
            An import is already running. It will appear below when it finishes.
          </Trans>
        </p>
      ) : null}

      <RecentJobsTable kind="import" />
    </div>
  );
}
