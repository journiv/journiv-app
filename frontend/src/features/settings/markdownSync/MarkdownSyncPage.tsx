import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ExportType,
  SyncDeletionMode,
  SyncMediaMode,
  SyncRunResponse,
  SyncSchedule,
  SyncTargetResponse,
} from "../../../api/generated/types.gen";
import { api } from "../../../api/client/api";
import { ApiError } from "../../../api/client/errors";
import { queryKeys } from "../../../api/query/keys";
import {
  instanceConfigQuery,
  journalsQuery,
  syncRunsQuery,
  syncStatusQuery,
  syncTargetsQuery,
} from "../../../api/query/options";
import { AppConfirmDialog } from "../../../components/journiv/AppConfirmDialog";
import {
  StatusPill,
  type StatusPillTone,
} from "../../../components/journiv/StatusPill";
import { StatusView } from "../../../components/journiv/StatusView";
import { Alert, AlertDescription } from "../../../components/ui/alert";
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
import { NativeSelect } from "../../../components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "../../../components/ui/radio-group";
import { Skeleton } from "../../../components/ui/skeleton";
import { Switch } from "../../../components/ui/switch";
import { formatBytes } from "../../../lib/formatBytes";
import { groupJournals } from "../../../lib/journalOrder";
import { useSettingsForm } from "../SettingsModal";
import { SettingsRow, SettingsSection } from "../SettingsSection";
import { JobProgress } from "../backup/JobProgress";
import "./markdownSync.css";
import { RootedPathField } from "./RootedPathField";
import { SyncRunsTable } from "./SyncRunsTable";
import { validateSyncRelativePath } from "./pathValidation";

const SCHEDULE_OPTIONS: { value: SyncSchedule; label: string }[] = [
  { value: "manual", label: "Manual only" },
  { value: "every_5_min", label: "Every 5 minutes" },
  { value: "every_15_min", label: "Every 15 minutes" },
  { value: "hourly", label: "Hourly" },
  { value: "every_6_hours", label: "Every 6 hours" },
  { value: "daily", label: "Daily" },
];

type FormState = {
  relativePath: string;
  enabled: boolean;
  schedule: SyncSchedule;
  scope: ExportType;
  journalIds: Set<string>;
  includeDrafts: boolean;
  includeArchived: boolean;
  includeEntryless: boolean;
  mediaMode: SyncMediaMode;
  deletionMode: SyncDeletionMode;
  generateStubs: boolean;
  generateBase: boolean;
  generateReadme: boolean;
};

function seedFrom(target: SyncTargetResponse | undefined): FormState {
  return {
    relativePath: target?.relative_path ?? "",
    enabled: target?.enabled ?? true,
    schedule: target?.schedule ?? "manual",
    scope: target?.scope ?? "full",
    journalIds: new Set(target?.journal_ids ?? []),
    includeDrafts: target?.include_drafts ?? true,
    includeArchived: target?.include_archived ?? true,
    includeEntryless: target?.include_entryless ?? true,
    mediaMode: target?.media_mode ?? "copy",
    deletionMode: target?.deletion_mode ?? "delete",
    generateStubs: target?.generate_stubs ?? true,
    generateBase: target?.generate_base ?? true,
    generateReadme: target?.generate_readme ?? true,
  };
}

function snapshot(form: FormState) {
  return JSON.stringify({
    ...form,
    journalIds: [...form.journalIds].sort(),
  });
}

function isActive(status: SyncRunResponse["status"] | undefined) {
  return status === "pending" || status === "running";
}

/** The API's own reason for a refusal (a 400 or 409), else `fallback`. */
function refusalMessage(error: unknown, fallback: string) {
  if (
    error instanceof ApiError &&
    (error.status === 400 || error.status === 409) &&
    error.message
  ) {
    return error.message;
  }
  return fallback;
}

function resolveStatusPill(
  target: SyncTargetResponse,
  currentRun: SyncRunResponse | undefined,
  lastRun: SyncRunResponse | undefined,
): { label: string; tone: StatusPillTone } {
  if (!target.enabled) return { label: "Disabled", tone: "muted" };
  if (currentRun && isActive(currentRun.status)) {
    return {
      label:
        currentRun.total_items > 0
          ? `Syncing · ${currentRun.processed_items.toLocaleString()} of ${currentRun.total_items.toLocaleString()}`
          : "Syncing",
      tone: "ok",
    };
  }
  if (target.last_error) return { label: "Attention needed", tone: "warn" };
  if (!target.last_success_at)
    return { label: "Not yet synced", tone: "muted" };
  if (target.settings_pending_sync)
    return { label: "Settings changed", tone: "warn" };
  if (lastRun?.status === "partial")
    return { label: "Synced with warnings", tone: "warn" };
  return { label: "Synced", tone: "ok" };
}

/**
 * Settings ▸ Data & backup ▸ Markdown sync. One config form (destination, schedule, scope, media, deletion,
 * vault extras), saved as a batch through the modal's fixed action bar, plus
 * a separate Activity section for the account's own settled actions
 * (Sync now / Verify vault / Rebuild vault) and its run history.
 */
export function MarkdownSyncPage() {
  const queryClient = useQueryClient();
  const [config, targets, journals] = useQueries({
    queries: [instanceConfigQuery(), syncTargetsQuery(), journalsQuery()],
  });

  const existingTarget = targets.data?.[0];
  const [form, setForm] = useState<FormState>(() => seedFrom(existingTarget));
  const [disableConfirmOpen, setDisableConfirmOpen] = useState(false);
  const [rebuildConfirmOpen, setRebuildConfirmOpen] = useState(false);
  const [pathTouched, setPathTouched] = useState(false);

  // Re-seed only when the target's identity changes (none -> created, or a
  // fresh mount) — not on a background refetch that would otherwise discard
  // a pending edit (ImmichConnectForm's precedent for the same problem). A
  // target this form just created was already taken in by the save, which
  // kept any edit made while it was saving; don't seed over that.
  const seededId = useRef<string | undefined>(existingTarget?.id);
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on identity by design.
  useEffect(() => {
    if (existingTarget?.id === seededId.current) return;
    seededId.current = existingTarget?.id;
    setForm(seedFrom(existingTarget));
  }, [existingTarget?.id]);

  const status = useQuery({
    ...syncStatusQuery(existingTarget?.id ?? ""),
    enabled: Boolean(existingTarget),
  });
  const runs = useQuery({
    ...syncRunsQuery(existingTarget?.id ?? ""),
    enabled: Boolean(existingTarget),
  });

  // A finished run changes the target too (last synced, counts, errors):
  // refresh it when the run stops, not only when an action starts one.
  // Keyed on the last finished run, so a run that started and ended between
  // two polls (a scheduled one, or a quick one) still counts.
  const lastRunKey = status.data?.last_run
    ? `${status.data.last_run.id}:${status.data.last_run.status}`
    : null;
  const seenLastRun = useRef(lastRunKey);
  useEffect(() => {
    if (lastRunKey !== seenLastRun.current) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.syncTargets });
      if (existingTarget) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.syncRuns(existingTarget.id),
        });
      }
    }
    seenLastRun.current = lastRunKey;
  }, [lastRunKey, existingTarget, queryClient]);

  const snapshotRef = useRef("");
  snapshotRef.current = snapshot(form);
  const pathError = validateSyncRelativePath(form.relativePath);
  const journalGroups = useMemo(
    () => groupJournals(journals.data ?? []),
    [journals.data],
  );
  const dirty = snapshot(form) !== snapshot(seedFrom(existingTarget));
  const valid =
    !pathError && (form.scope === "full" || form.journalIds.size > 0);

  const invalidateTarget = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.syncTargets }),
      existingTarget
        ? queryClient.invalidateQueries({
            queryKey: queryKeys.syncStatus(existingTarget.id),
          })
        : Promise.resolve(),
      existingTarget
        ? queryClient.invalidateQueries({
            queryKey: queryKeys.syncRuns(existingTarget.id),
          })
        : Promise.resolve(),
    ]);

  const save = useMutation({
    mutationFn: () => {
      const body = {
        relative_path: form.relativePath.trim(),
        enabled: form.enabled,
        schedule: form.schedule,
        scope: form.scope,
        journal_ids:
          form.scope === "journal" ? [...form.journalIds] : undefined,
        include_drafts: form.includeDrafts,
        include_archived: form.includeArchived,
        include_entryless: form.includeEntryless,
        media_mode: form.mediaMode,
        deletion_mode: form.deletionMode,
        generate_stubs: form.generateStubs,
        generate_base: form.generateBase,
        generate_readme: form.generateReadme,
      };
      return existingTarget
        ? api.updateSyncTarget(existingTarget.id, body)
        : api.createSyncTarget(body);
    },
    onMutate: () => ({ submitted: snapshot(form) }),
    onSuccess: (saved, _variables, context) => {
      // Take the saved values (a trimmed folder, say), unless the form was
      // edited again while saving.
      seededId.current = saved.id;
      if (context && snapshotRef.current === context.submitted) {
        setForm(seedFrom(saved));
      }
      return invalidateTarget();
    },
  });

  useSettingsForm({
    dirty,
    pending: save.isPending,
    canSave: valid && dirty && !save.isPending,
    onSave: () => save.mutate(),
    label: existingTarget ? "Save changes" : "Turn on Markdown sync",
  });

  // Only the latest action's failure is shown; starting another clears it.
  const [actionError, setActionError] = useState<unknown>(null);
  const actionHandlers = {
    onMutate: () => setActionError(null),
    onError: (error: unknown) => setActionError(error),
  };
  const syncNow = useMutation({
    mutationFn: () => api.syncNow(existingTarget?.id ?? ""),
    ...actionHandlers,
    onSuccess: () => invalidateTarget(),
  });
  const verifyVault = useMutation({
    mutationFn: () => api.verifyVault(existingTarget?.id ?? ""),
    ...actionHandlers,
    onSuccess: () => invalidateTarget(),
  });
  const rebuildVault = useMutation({
    mutationFn: () => api.rebuildVault(existingTarget?.id ?? ""),
    onSuccess: () => {
      setRebuildConfirmOpen(false);
      return invalidateTarget();
    },
  });
  const cancelRun = useMutation({
    mutationFn: () => api.cancelSyncRun(existingTarget?.id ?? ""),
    onSuccess: () => invalidateTarget(),
    // "Nothing in progress": the run ended meanwhile; show how it ended.
    onError: () => invalidateTarget(),
  });

  if (config.isLoading || targets.isLoading) {
    return <Skeleton className="jv-settings__skeleton" />;
  }

  if (config.isError || targets.isError) {
    return (
      <StatusView
        title="Markdown sync couldn’t be loaded"
        description="Check your connection and try again."
        action={
          <Button
            variant="secondary"
            onClick={() => {
              void config.refetch();
              void targets.refetch();
            }}
          >
            Try again
          </Button>
        }
      />
    );
  }

  if (!config.data?.markdown_sync_available) {
    return (
      <StatusView
        title="Markdown sync isn’t enabled on this instance"
        description="An administrator has not mounted a sync destination for this instance."
      />
    );
  }

  const currentRun = status.data?.current_run ?? undefined;
  const runActive = isActive(currentRun?.status);
  const syncOff = existingTarget ? !existingTarget.enabled : false;
  const pill = existingTarget
    ? resolveStatusPill(
        existingTarget,
        currentRun,
        status.data?.last_run ?? undefined,
      )
    : null;
  const startError = actionError;
  const stopping = cancelRun.isPending || currentRun?.cancel_requested === true;

  return (
    <div className="jv-settings__body">
      <SettingsSection
        title="Markdown sync"
        intro="Keep a plain-Markdown copy of every Moment in a folder you can open as an Obsidian vault."
        action={
          pill ? <StatusPill tone={pill.tone} label={pill.label} /> : null
        }
      >
        <SettingsRow
          label="Destination"
          htmlFor="sync-path"
          description="Journiv owns everything under this folder and nothing outside it."
        >
          <RootedPathField
            id="sync-path"
            value={form.relativePath}
            onChange={(value) =>
              setForm((prev) => ({ ...prev, relativePath: value }))
            }
            onBlur={() => setPathTouched(true)}
            error={pathError}
            touched={pathTouched}
          />
        </SettingsRow>

        <SettingsRow label="Enabled" htmlFor="sync-enabled" inline>
          <Switch
            id="sync-enabled"
            checked={form.enabled}
            onCheckedChange={(checked) => {
              if (checked === false && form.enabled) {
                setDisableConfirmOpen(true);
              } else {
                setForm((prev) => ({ ...prev, enabled: true }));
              }
            }}
          />
        </SettingsRow>

        <SettingsRow label="Schedule" htmlFor="sync-schedule">
          <NativeSelect
            id="sync-schedule"
            value={form.schedule}
            onChange={(event) =>
              setForm((prev) => ({
                ...prev,
                schedule: event.target.value as SyncSchedule,
              }))
            }
          >
            {SCHEDULE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </NativeSelect>
        </SettingsRow>

        <SettingsRow label="What to sync">
          <FieldSet>
            <RadioGroup
              name="sync-scope"
              value={form.scope}
              onValueChange={(next) =>
                setForm((prev) => ({ ...prev, scope: next as ExportType }))
              }
            >
              <FieldLabel htmlFor="sync-scope-full">
                <Field orientation="horizontal">
                  <RadioGroupItem id="sync-scope-full" value="full" />
                  <FieldContent>
                    <FieldTitle>Everything</FieldTitle>
                    <FieldDescription>
                      Every journal, entry, and its metadata.
                    </FieldDescription>
                  </FieldContent>
                </Field>
              </FieldLabel>
              <FieldLabel htmlFor="sync-scope-journal">
                <Field orientation="horizontal">
                  <RadioGroupItem id="sync-scope-journal" value="journal" />
                  <FieldContent>
                    <FieldTitle>Choose journals</FieldTitle>
                    <FieldDescription>
                      Sync only the journals you select.
                    </FieldDescription>
                  </FieldContent>
                </Field>
              </FieldLabel>
            </RadioGroup>
          </FieldSet>

          {form.scope === "journal" ? (
            journals.isLoading ? (
              <p className="jv-caption">Loading journals…</p>
            ) : journals.isError && !journals.data ? (
              <div className="jv-settings__alert" role="alert">
                <p className="m-0">Your journals couldn’t be loaded.</p>
                <Button
                  variant="secondary"
                  onClick={() => void journals.refetch()}
                >
                  Try again
                </Button>
              </div>
            ) : journalGroups.active.length + journalGroups.archived.length ===
              0 ? (
              <p className="jv-caption">You have no journals to sync.</p>
            ) : (
              <FieldSet className="jv-sync-journals">
                {[...journalGroups.active, ...journalGroups.archived].map(
                  (journal) => (
                    <FieldLabel
                      key={journal.id}
                      htmlFor={`sync-journal-${journal.id}`}
                    >
                      <Field orientation="horizontal">
                        <Checkbox
                          id={`sync-journal-${journal.id}`}
                          checked={form.journalIds.has(journal.id)}
                          onCheckedChange={(on) =>
                            setForm((prev) => {
                              const next = new Set(prev.journalIds);
                              if (on === true) next.add(journal.id);
                              else next.delete(journal.id);
                              return { ...prev, journalIds: next };
                            })
                          }
                        />
                        <FieldContent>
                          <FieldTitle>
                            {journal.title}
                            {journal.is_archived ? (
                              <span className="jv-sync-journals__archived">
                                {" "}
                                · Archived
                              </span>
                            ) : null}
                          </FieldTitle>
                        </FieldContent>
                      </Field>
                    </FieldLabel>
                  ),
                )}
              </FieldSet>
            )
          ) : null}
        </SettingsRow>

        <SettingsRow label="Include drafts" htmlFor="sync-drafts" inline>
          <Switch
            id="sync-drafts"
            checked={form.includeDrafts}
            onCheckedChange={(checked) =>
              setForm((prev) => ({ ...prev, includeDrafts: checked === true }))
            }
          />
        </SettingsRow>

        <SettingsRow
          label="Include archived journals"
          htmlFor="sync-archived"
          inline
        >
          <Switch
            id="sync-archived"
            checked={form.includeArchived}
            onCheckedChange={(checked) =>
              setForm((prev) => ({
                ...prev,
                includeArchived: checked === true,
              }))
            }
          />
        </SettingsRow>

        <SettingsRow
          label="Include Moments without an entry"
          htmlFor="sync-entryless"
          inline
        >
          <Switch
            id="sync-entryless"
            checked={form.includeEntryless}
            onCheckedChange={(checked) =>
              setForm((prev) => ({
                ...prev,
                includeEntryless: checked === true,
              }))
            }
          />
        </SettingsRow>

        <SettingsRow label="Media">
          <FieldSet>
            <RadioGroup
              name="sync-media-mode"
              value={form.mediaMode}
              onValueChange={(next) =>
                setForm((prev) => ({
                  ...prev,
                  mediaMode: next as SyncMediaMode,
                }))
              }
            >
              <FieldLabel htmlFor="sync-media-copy">
                <Field orientation="horizontal">
                  <RadioGroupItem id="sync-media-copy" value="copy" />
                  <FieldContent>
                    <FieldTitle>Copy into the vault</FieldTitle>
                    <FieldDescription>
                      Independent files — editing or deleting one in the vault
                      never touches Journiv’s media.
                    </FieldDescription>
                  </FieldContent>
                </Field>
              </FieldLabel>
              <FieldLabel htmlFor="sync-media-link">
                <Field orientation="horizontal">
                  <RadioGroupItem id="sync-media-link" value="link_or_copy" />
                  <FieldContent>
                    <FieldTitle>Link when possible</FieldTitle>
                    <FieldDescription>
                      Saves space on the same device; falls back to copying
                      across devices. A linked photo is the same file as
                      Journiv’s, so editing it in the vault changes it in
                      Journiv too. Switching back to Copy replaces the links.
                    </FieldDescription>
                  </FieldContent>
                </Field>
              </FieldLabel>
              <FieldLabel htmlFor="sync-media-none">
                <Field orientation="horizontal">
                  <RadioGroupItem id="sync-media-none" value="none" />
                  <FieldContent>
                    <FieldTitle>Don’t include</FieldTitle>
                    <FieldDescription>
                      Notes only — no media in the vault.
                    </FieldDescription>
                  </FieldContent>
                </Field>
              </FieldLabel>
            </RadioGroup>
          </FieldSet>
        </SettingsRow>

        <SettingsRow label="When a Moment is deleted in Journiv">
          <FieldSet>
            <RadioGroup
              name="sync-deletion-mode"
              value={form.deletionMode}
              onValueChange={(next) =>
                setForm((prev) => ({
                  ...prev,
                  deletionMode: next as SyncDeletionMode,
                }))
              }
            >
              <FieldLabel htmlFor="sync-deletion-delete">
                <Field orientation="horizontal">
                  <RadioGroupItem id="sync-deletion-delete" value="delete" />
                  <FieldContent>
                    <FieldTitle>Delete the Markdown copy</FieldTitle>
                  </FieldContent>
                </Field>
              </FieldLabel>
              <FieldLabel htmlFor="sync-deletion-archive">
                <Field orientation="horizontal">
                  <RadioGroupItem id="sync-deletion-archive" value="archive" />
                  <FieldContent>
                    <FieldTitle>Move it to Deleted/</FieldTitle>
                  </FieldContent>
                </Field>
              </FieldLabel>
            </RadioGroup>
          </FieldSet>
        </SettingsRow>

        <SettingsRow
          label="People, Tags and Journal notes"
          htmlFor="sync-stubs"
          description="Stub notes so wikilinks in a Moment note resolve to something."
          inline
        >
          <Switch
            id="sync-stubs"
            checked={form.generateStubs}
            onCheckedChange={(checked) =>
              setForm((prev) => ({ ...prev, generateStubs: checked === true }))
            }
          />
        </SettingsRow>

        <SettingsRow label="Journiv.base" htmlFor="sync-base" inline>
          <Switch
            id="sync-base"
            checked={form.generateBase}
            onCheckedChange={(checked) =>
              setForm((prev) => ({ ...prev, generateBase: checked === true }))
            }
          />
        </SettingsRow>

        <SettingsRow label="README" htmlFor="sync-readme" inline>
          <Switch
            id="sync-readme"
            checked={form.generateReadme}
            onCheckedChange={(checked) =>
              setForm((prev) => ({
                ...prev,
                generateReadme: checked === true,
              }))
            }
          />
        </SettingsRow>
      </SettingsSection>

      {save.isError ? (
        <p className="jv-settings__alert" role="alert">
          {refusalMessage(
            save.error,
            "Markdown sync couldn’t be saved. Your changes are still here.",
          )}
        </p>
      ) : null}

      {existingTarget ? (
        <SettingsSection
          title="Activity"
          footer={
            <>
              <Button
                variant="ghost"
                disabled={syncOff || runActive || syncNow.isPending}
                onClick={() => syncNow.mutate()}
              >
                {syncNow.isPending ? "Starting…" : "Sync now"}
              </Button>
              <Button
                variant="ghost"
                disabled={syncOff || runActive || verifyVault.isPending}
                onClick={() => verifyVault.mutate()}
              >
                {verifyVault.isPending ? "Starting…" : "Verify vault"}
              </Button>
              {/* Expensive but not destructive — outline, not destructive
                  (DESIGN.md, "An expensive-but-safe action is not
                  destructive"): the cost lives in the confirm text. */}
              <Button
                variant="outline"
                disabled={syncOff || runActive || rebuildVault.isPending}
                onClick={() => setRebuildConfirmOpen(true)}
              >
                Rebuild vault
              </Button>
            </>
          }
        >
          {runActive && currentRun ? (
            <div className="jv-sync-progress">
              <JobProgress
                label={
                  currentRun.mode === "full"
                    ? "Rebuilding vault"
                    : currentRun.mode === "verify"
                      ? "Verifying vault"
                      : "Syncing"
                }
                progress={currentRun.progress}
                processed={currentRun.processed_items}
                total={currentRun.total_items}
              />
              <Button
                variant="secondary"
                disabled={stopping}
                onClick={() => cancelRun.mutate()}
              >
                {stopping ? "Stopping…" : "Cancel"}
              </Button>
            </div>
          ) : null}

          <div className="jv-sync-activity__summary">
            <p className="jv-body m-0">
              {existingTarget.last_success_at
                ? `Last synced ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(existingTarget.last_success_at))}`
                : "Not yet synced"}
            </p>
            {existingTarget.settings_pending_sync ? (
              <p className="jv-caption m-0">
                Your settings changed since then. They apply at the next sync.
              </p>
            ) : null}
            <p className="jv-sync-activity__meta jv-caption">
              <span>
                {existingTarget.note_count.toLocaleString()}{" "}
                {existingTarget.note_count === 1 ? "note" : "notes"}
              </span>
              <span>{formatBytes(existingTarget.media_bytes)} media</span>
            </p>
          </div>

          {existingTarget.last_error && !runActive ? (
            <Alert role="alert">
              <AlertDescription>
                The last run failed: {existingTarget.last_error}
              </AlertDescription>
            </Alert>
          ) : null}

          {cancelRun.error && !stopping ? (
            <p className="jv-settings__alert" role="alert">
              {refusalMessage(
                cancelRun.error,
                "The sync couldn’t be cancelled. Try again.",
              )}
            </p>
          ) : null}

          {syncOff ? (
            <p className="jv-caption m-0">
              Markdown sync is turned off. Turn it on above to sync.
            </p>
          ) : null}

          {startError ? (
            <p className="jv-settings__alert" role="alert">
              {refusalMessage(
                startError,
                "That couldn’t be started. Try again.",
              )}
            </p>
          ) : null}

          <SyncRunsTable runs={runs.data?.items ?? []} />
        </SettingsSection>
      ) : null}

      <AppConfirmDialog
        open={disableConfirmOpen}
        onOpenChange={setDisableConfirmOpen}
        title="Turn off Markdown sync?"
        description="No automatic or manual sync runs until you turn this back on. Files already written to the vault are left exactly as they are."
        confirmLabel="Turn off"
        onConfirm={() => {
          setForm((prev) => ({ ...prev, enabled: false }));
          setDisableConfirmOpen(false);
        }}
      />

      <AppConfirmDialog
        open={rebuildConfirmOpen}
        onOpenChange={(open) => {
          if (!rebuildVault.isPending) setRebuildConfirmOpen(open);
        }}
        title="Rebuild the vault?"
        description={`This rewrites all ${existingTarget?.note_count.toLocaleString() ?? ""} notes and may take a while.`}
        confirmLabel="Rebuild vault"
        pending={rebuildVault.isPending}
        onConfirm={() => rebuildVault.mutate()}
      >
        {rebuildVault.error ? (
          <p className="jv-settings__alert" role="alert">
            {refusalMessage(
              rebuildVault.error,
              "The rebuild couldn’t be started. Try again.",
            )}
          </p>
        ) : null}
      </AppConfirmDialog>
    </div>
  );
}
