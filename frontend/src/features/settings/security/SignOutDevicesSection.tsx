import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { signOut } from "../../../api/auth/session";
import { api } from "../../../api/client/api";
import { AppConfirmDialog } from "../../../components/journiv/AppConfirmDialog";
import { Button } from "../../../components/ui/button";
import { openPageAfresh } from "../../../platform/openPage";
import { SettingsSection } from "../SettingsSection";

/** Ends every session of this account, for example after losing a phone. */
export function SignOutDevicesSection() {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function signOutEverywhere() {
    setPending(true);
    setFailed(false);
    try {
      await api.revokeAllSessions();
    } catch {
      setFailed(true);
      setPending(false);
      return;
    }
    await signOut();
    openPageAfresh("/login");
  }

  return (
    <SettingsSection
      title={t`Signed-in devices`}
      intro={t`Lost a device, or signed in somewhere you shouldn’t have? End every session of this account at once.`}
      footer={
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setFailed(false);
            setOpen(true);
          }}
        >
          <Trans>Sign out all devices</Trans>
        </Button>
      }
    >
      <AppConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t`Sign out all devices?`}
        description={t`This signs you out everywhere, including here. Other devices may keep access for up to 15 minutes.`}
        confirmLabel={t`Sign out all devices`}
        pending={pending}
        onConfirm={signOutEverywhere}
      >
        {failed && (
          <p className="jv-settings__alert" role="alert">
            <Trans>
              Your devices couldn’t be signed out. Check your connection and try
              again.
            </Trans>
          </p>
        )}
      </AppConfirmDialog>
    </SettingsSection>
  );
}
