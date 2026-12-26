import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { sessionStore, signOut } from "../../../api/auth/session";
import { AppAdaptiveDialog } from "../../../components/journiv/AppAdaptiveDialog";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Checkbox } from "../../../components/ui/checkbox";
import { Field, FieldLabel } from "../../../components/ui/field";
import { Spinner } from "../../../components/ui/spinner";
import {
  purgeOfflineCacheOrKeep,
  resumeOfflineCache,
} from "../../../app/offline/offlineCache";
import { STORAGE_TIMEOUT_MS, withTimeout } from "../../../lib/withTimeout";
import { openPageAfresh } from "../../../platform/openPage";
import { getServerUrl } from "../../../platform/serverUrl";
import { connectionSecurity } from "../../connect/checkServer";
import {
  countUnsavedWriting,
  deleteUnsavedWriting,
} from "../../editor/unsavedWriting";
import { SettingsRow, SettingsSection } from "../SettingsSection";

/** Settings → Server & offline, in the mobile app only. */
export function ConnectedServerSection() {
  const { t } = useLingui();
  const serverUrl = getServerUrl();
  const [open, setOpen] = useState(false);
  const [unsaved, setUnsaved] = useState(0);
  const [deleteUnsaved, setDeleteUnsaved] = useState(false);
  // The count doesn't include the app's second copies, so after a failure
  // something can be left when it says there is nothing.
  const [deletionFailed, setDeletionFailed] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<"unsaved" | "offline">();
  if (!serverUrl) return null;

  async function ask() {
    const userId = sessionStore.getUserId();
    setDeleteUnsaved(false);
    setDeletionFailed(false);
    setFailed(undefined);
    setUnsaved((userId && (await countUnsavedWriting(userId))) || 0);
    setOpen(true);
  }

  async function switchServer() {
    const userId = sessionStore.getUserId();
    setPending(true);
    setFailed(undefined);
    let step: typeof failed = "offline";
    try {
      // signOut() does this too, but can't say when it failed.
      await purgeOfflineCacheOrKeep(userId);
      step = "unsaved";
      // Last, because it can't be undone: nothing after it can fail.
      if (deleteUnsaved && userId)
        await withTimeout(deleteUnsavedWriting(userId), STORAGE_TIMEOUT_MS);
    } catch {
      // First, so storage that never answers can't lock the dialog.
      setFailed(step);
      setPending(false);
      if (step === "unsaved" && userId) {
        setDeletionFailed(true);
        void resumeOfflineCache();
        // Some of it may be gone.
        const remaining = await countUnsavedWriting(userId);
        if (remaining !== undefined) setUnsaved(remaining);
      }
      return;
    }
    await signOut();
    openPageAfresh("/connect");
  }

  return (
    <SettingsSection
      title={t`Server`}
      intro={t`The Journiv server this app is connected to.`}
    >
      <SettingsRow label={t`Connected server`} description={serverUrl}>
        {connectionSecurity(serverUrl) === "encrypted" ? (
          <Badge variant="secondary">
            <Trans>Encrypted connection</Trans>
          </Badge>
        ) : (
          <Badge variant="destructive">
            <Trans>Unencrypted connection</Trans>
          </Badge>
        )}
        <Button variant="outline" onClick={() => void ask()}>
          <Trans>Switch server</Trans>
        </Button>
      </SettingsRow>

      <AppAdaptiveDialog
        open={open}
        onOpenChange={setOpen}
        title={t`Switch to another server?`}
        description={t`You’ll be signed out, and entries kept for offline reading are removed from this device. Nothing changes on the server.`}
        size="sm"
        dismissible={!pending}
        footer={
          <>
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() => setOpen(false)}
            >
              <Trans>Cancel</Trans>
            </Button>
            <Button
              variant="default"
              disabled={pending}
              onClick={() => void switchServer()}
            >
              {pending && <Spinner data-icon="inline-start" aria-hidden />}
              <Trans>Sign out and switch</Trans>
            </Button>
          </>
        }
      >
        {unsaved > 0 && (
          <p className="jv-body">
            {plural(unsaved, {
              one: "# unsaved draft or recording stays on this device for this account.",
              other:
                "# unsaved drafts and recordings stay on this device for this account.",
            })}
          </p>
        )}
        {(unsaved > 0 || deletionFailed) && (
          <Field orientation="horizontal">
            <Checkbox
              id="delete-unsaved"
              checked={deleteUnsaved}
              disabled={pending}
              onCheckedChange={(checked) => setDeleteUnsaved(checked === true)}
            />
            <FieldLabel htmlFor="delete-unsaved">
              <Trans>Delete unsaved writing from this device</Trans>
            </FieldLabel>
          </Field>
        )}
        {failed && (
          <p className="jv-settings__alert" role="alert">
            {failed === "unsaved" ? (
              <Trans>The unsaved writing couldn’t be deleted. Try again.</Trans>
            ) : (
              <Trans>
                Entries kept for offline reading couldn’t be deleted. Try again.
              </Trans>
            )}
          </p>
        )}
      </AppAdaptiveDialog>
    </SettingsSection>
  );
}
