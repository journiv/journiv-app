import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Input } from "../../../components/ui/input";
import { Switch } from "../../../components/ui/switch";
import { nativePlatform } from "../../../platform/env";
import {
  getReminder,
  mayNotify,
  type Reminder,
  saveReminder,
} from "../../../platform/reminder";
import { SettingsRow, SettingsSection } from "../SettingsSection";

/** Settings → Daily reminder, in the mobile app only. */
export function ReminderPage() {
  const { t } = useLingui();
  const [reminder, setReminder] = useState<Reminder>();
  /** The phone keeps the app's notifications to itself. */
  const [blocked, setBlocked] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let left = false;
    getReminder().then(
      (saved) => !left && setReminder(saved),
      () => !left && setFailed(true),
    );
    // Someone may come back from allowing or stopping them in the phone's
    // settings.
    const check = () => {
      if (document.visibilityState !== "visible") return;
      mayNotify().then(
        (allowed) => {
          if (left) return;
          if (allowed) setBlocked(false);
          else void getReminder().then((r) => !left && setBlocked(r.enabled));
        },
        () => {},
      );
    };
    check();
    document.addEventListener("visibilitychange", check);
    return () => {
      left = true;
      document.removeEventListener("visibilitychange", check);
    };
  }, []);

  async function save(wanted: Reminder) {
    const before = reminder;
    setReminder(wanted);
    setPending(true);
    setFailed(false);
    try {
      const saved = await saveReminder(wanted);
      setBlocked(wanted.enabled && !saved.enabled);
      // Not the time: a newer one may be on its way.
      setReminder((now) => now && { ...now, enabled: saved.enabled });
    } catch {
      setReminder(before);
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="jv-settings__body">
      <SettingsSection
        title={t`Daily reminder`}
        intro={t`A notification from this phone, once a day. It shows nothing from your journal.`}
      >
        {reminder && (
          <>
            <SettingsRow
              label={t`Remind me to write`}
              htmlFor="reminder-enabled"
              inline
            >
              <Switch
                id="reminder-enabled"
                checked={reminder.enabled}
                disabled={pending}
                onCheckedChange={(checked) =>
                  void save({ ...reminder, enabled: checked === true })
                }
              />
            </SettingsRow>
            {reminder.enabled && (
              <SettingsRow
                label={t`Time`}
                htmlFor="reminder-time"
                description={
                  nativePlatform() === "android"
                    ? t`Android can show it up to an hour later, to save battery.`
                    : undefined
                }
                inline
              >
                <Input
                  id="reminder-time"
                  type="time"
                  className="w-32"
                  value={reminder.time}
                  onChange={(event) => {
                    const time = event.target.value;
                    if (time) void save({ enabled: true, time });
                  }}
                />
              </SettingsRow>
            )}
          </>
        )}
      </SettingsSection>
      {blocked && (
        <Alert role="status">
          <AlertDescription>
            <Trans>
              This phone doesn’t show notifications from Journiv. Allow them in
              the phone’s settings, then come back here.
            </Trans>
          </AlertDescription>
        </Alert>
      )}
      {failed && (
        <p className="jv-settings__alert" role="alert">
          <Trans>The reminder couldn’t be changed. Try again.</Trans>
        </p>
      )}
    </div>
  );
}
