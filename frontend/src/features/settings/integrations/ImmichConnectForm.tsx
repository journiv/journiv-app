import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../../../api/client/api";
import type {
  ImportMode,
  IntegrationStatusResponse,
} from "../../../api/generated/types.gen";
import { queryKeys } from "../../../api/query/keys";
import { AppConfirmDialog } from "../../../components/journiv/AppConfirmDialog";
import { Button } from "../../../components/ui/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { RadioGroup, RadioGroupItem } from "../../../components/ui/radio-group";
import { useSettingsDirty } from "../SettingsModal";
import { SettingsRow, SettingsSection } from "../SettingsSection";
import { immichConnectionState } from "./immichStatus";
import "./integrations.css";
import { formatLocale } from "../../../app/i18n/i18n";
import { Alert, AlertDescription } from "../../../components/ui/alert";

const MODE_OPTIONS: {
  value: ImportMode;
  label: MessageDescriptor;
  description: MessageDescriptor;
}[] = [
  {
    value: "link_only",
    label: msg`Link originals`,
    description: msg`Journiv stores a reference. Photos and videos stay in Immich and are streamed on demand.`,
  },
  {
    value: "copy",
    label: msg`Copy into Journiv`,
    description: msg`Journiv downloads a copy of each attached file into its own storage.`,
  },
];

export function ImmichConnectForm({
  baseUrl,
  status,
}: {
  baseUrl: string;
  status: IntegrationStatusResponse;
}) {
  const { t } = useLingui();
  const qc = useQueryClient();
  const state = immichConnectionState(status);
  const [apiKey, setApiKey] = useState("");
  const [mode, setMode] = useState<ImportMode>(state.mode);
  const [disconnectOpen, setDisconnectOpen] = useState(false);

  // Re-seed the mode from the server only when the connection identity changes
  // (connect, disconnect, reconnect) — not on a background status refetch that
  // would otherwise discard a pending edit.
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on identity by design.
  useEffect(() => {
    setMode(state.mode);
    setApiKey("");
  }, [state.identity]);

  const trimmedApiKey = apiKey.trim();
  const dirty = state.connected
    ? mode !== state.mode || (state.hasError && trimmedApiKey.length > 0)
    : trimmedApiKey.length > 0;
  useSettingsDirty(dirty);

  const refreshStatus = () =>
    qc.invalidateQueries({
      queryKey: queryKeys.integrationStatus("immich"),
    });

  const save = useMutation({
    mutationFn: async () => {
      if (state.connected && !state.hasError) {
        await api.updateImmich({ import_mode: mode });
      } else {
        await api.connectImmich({ api_key: trimmedApiKey }, mode);
      }
    },
    onSuccess: async () => {
      setApiKey("");
      await refreshStatus();
    },
  });

  const disconnect = useMutation({
    mutationFn: api.disconnectImmich,
    onSuccess: async () => {
      setDisconnectOpen(false);
      await refreshStatus();
    },
  });

  const sync = useMutation({
    mutationFn: api.syncImmich,
    onSuccess: () => refreshStatus(),
  });

  const showKeyField = !state.connected || state.hasError;

  return (
    <div className="jv-settings__body">
      <SettingsSection
        title={t`Immich`}
        intro={t`Connect Journiv to the Immich server this instance provides. Once connected you can attach photos and videos from your Immich library while writing.`}
        footer={
          <>
            {state.connected && (
              <Button
                variant="ghost"
                onClick={() => sync.mutate()}
                disabled={sync.isPending || !state.active}
              >
                {sync.isPending ? t`Syncing…` : t`Sync now`}
              </Button>
            )}
            {state.connected && (
              <Button variant="ghost" onClick={() => setDisconnectOpen(true)}>
                <Trans>Disconnect</Trans>
              </Button>
            )}
            <Button
              variant="default"
              disabled={
                save.isPending ||
                (state.connected
                  ? !dirty || (state.hasError && trimmedApiKey.length === 0)
                  : trimmedApiKey.length === 0)
              }
              onClick={() => save.mutate()}
            >
              {save.isPending
                ? state.connected
                  ? t`Saving…`
                  : t`Connecting…`
                : state.connected
                  ? t`Save settings`
                  : t`Connect`}
            </Button>
          </>
        }
      >
        <SettingsRow label={t`Server`}>
          <p className="jv-settings-row__readonly">{baseUrl}</p>
        </SettingsRow>

        <SettingsRow label={t`Status`}>
          <p className="jv-settings-row__readonly">
            {state.connected
              ? state.active
                ? t`Connected`
                : t`Connected (paused)`
              : t`Not connected`}
          </p>
          {state.connected && status.external_user_id && (
            <p className="jv-caption">
              <Trans>Immich user {status.external_user_id}</Trans>
            </p>
          )}
          {status.last_synced_at && (
            <p className="jv-caption">
              <Trans>
                Last synced{" "}
                {new Date(status.last_synced_at).toLocaleString(formatLocale())}
              </Trans>
            </p>
          )}
        </SettingsRow>

        {showKeyField && (
          <SettingsRow
            label={t`API key`}
            htmlFor="immich-key"
            description={
              state.hasError
                ? t`Re-enter an Immich API key to restore the connection.`
                : t`Create a key in Immich under Account Settings → API Keys.`
            }
          >
            <Input
              id="immich-key"
              type="password"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
            />
          </SettingsRow>
        )}

        <SettingsRow label={t`Import mode`}>
          {/* A generic exclusive choice with descriptions: the registry's own
              `RadioGroup` inside a `FieldSet`, not a hand-skinned native
              radio (docs/architecture/frontend.md, composition table). */}
          <FieldSet>
            <FieldLegend className="sr-only">
              <Trans>Import mode</Trans>
            </FieldLegend>
            <RadioGroup
              name="immich-import-mode"
              value={mode}
              onValueChange={(next) =>
                setMode(next as (typeof MODE_OPTIONS)[number]["value"])
              }
            >
              {MODE_OPTIONS.map((option) => (
                <FieldLabel
                  key={option.value}
                  htmlFor={`immich-${option.value}`}
                >
                  <Field orientation="horizontal">
                    <RadioGroupItem
                      id={`immich-${option.value}`}
                      value={option.value}
                    />
                    <FieldContent>
                      <FieldTitle>{t(option.label)}</FieldTitle>
                      <FieldDescription>
                        {t(option.description)}
                      </FieldDescription>
                    </FieldContent>
                  </Field>
                </FieldLabel>
              ))}
            </RadioGroup>
          </FieldSet>
          {status.album_error && (
            <p className="jv-caption jv-immich-mode__album-error">
              <Trans>Immich album for linked media couldn’t be prepared:</Trans>{" "}
              {status.album_error}
            </p>
          )}
        </SettingsRow>
      </SettingsSection>

      {state.hasError && (
        <p className="jv-settings__alert" role="alert">
          <Trans>
            Immich reported a connection problem. Re-enter your API key and
            reconnect.
          </Trans>
        </p>
      )}
      {save.isError && (
        <p className="jv-settings__alert" role="alert">
          <Trans>
            The Immich connection couldn’t be saved. Your entered value is still
            here.
          </Trans>
        </p>
      )}
      {sync.isError && (
        <p className="jv-settings__alert" role="alert">
          <Trans>Couldn’t start a sync. Try again.</Trans>
        </p>
      )}
      {sync.isSuccess && !sync.isPending && (
        <Alert role="status">
          <AlertDescription>
            <Trans>Sync started. New Immich items appear as it runs.</Trans>
          </AlertDescription>
        </Alert>
      )}

      <AppConfirmDialog
        open={disconnectOpen}
        onOpenChange={setDisconnectOpen}
        title={t`Disconnect Immich?`}
        description={t`Journiv will stop accessing this provider. Entries that already link Immich media keep working; copied media is unaffected.`}
        confirmLabel={t`Disconnect`}
        destructive
        pending={disconnect.isPending}
        onConfirm={() => disconnect.mutateAsync()}
      >
        {disconnect.isError && (
          <p className="jv-settings__alert" role="alert">
            <Trans>Immich couldn’t be disconnected. Try again.</Trans>
          </p>
        )}
      </AppConfirmDialog>
    </div>
  );
}
