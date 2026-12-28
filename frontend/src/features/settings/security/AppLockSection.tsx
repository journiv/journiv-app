import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { Switch } from "../../../components/ui/switch";
import { getAppLock, setAppLock } from "../../../platform/appLock";
import type { AppLock } from "../../../platform/nativePlugins";
import { SettingsRow, SettingsSection } from "../SettingsSection";

/** For this phone, not the account. In the mobile app only. */
export function AppLockSection() {
  const { t } = useLingui();
  const [lock, setLock] = useState<AppLock>();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let left = false;
    const read = () =>
      getAppLock().then(
        (current) => !left && setLock(current),
        (error) => console.warn("The app lock couldn't be read", error),
      );
    // Someone may come back from setting up a passcode.
    const returned = () => {
      if (document.visibilityState === "visible") void read();
    };
    void read();
    document.addEventListener("visibilitychange", returned);
    return () => {
      left = true;
      document.removeEventListener("visibilitychange", returned);
    };
  }, []);

  if (!lock) return null;

  async function change(enabled: boolean) {
    setPending(true);
    setFailed(false);
    try {
      setLock(await setAppLock(enabled));
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <SettingsSection
      title={t`App lock`}
      intro={t`Keeps your journal closed to anyone else who picks up this phone.`}
    >
      <SettingsRow
        label={t`Lock Journiv`}
        htmlFor="app-lock"
        description={
          lock.available
            ? t`Asks for your face, fingerprint or the phone’s passcode each time you open Journiv.`
            : t`Set up a passcode or screen lock in this phone’s settings first.`
        }
        inline
      >
        <Switch
          id="app-lock"
          checked={lock.available && lock.enabled}
          disabled={!lock.available || pending}
          onCheckedChange={(checked) => void change(checked === true)}
        />
      </SettingsRow>
      {failed && (
        <p className="jv-settings__alert" role="alert">
          {t`App lock couldn’t be changed. Try again.`}
        </p>
      )}
    </SettingsSection>
  );
}
