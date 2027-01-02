import { Trans, useLingui } from "@lingui/react/macro";
import { useCallback, useEffect, useState } from "react";
import { ApiError } from "../../../api/client/errors";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Input } from "../../../components/ui/input";
import { Switch } from "../../../components/ui/switch";
import { nativePlatform } from "../../../platform/env";
import {
  getReminder,
  mayNotify,
  type Reminder,
  type ReminderKind,
  saveReminder,
} from "../../../platform/reminder";
import { SettingsRow, SettingsSection } from "../SettingsSection";

/** Settings → Reminders, in the mobile app only. */
export function ReminderPage() {
  const { t } = useLingui();
  /** The phone keeps the app's notifications to itself. */
  const [blocked, setBlocked] = useState(false);

  const check = useCallback(async () => {
    if (document.visibilityState !== "visible") return;
    try {
      const allowed = await mayNotify();
      const wanted = await Promise.all([
        getReminder("daily"),
        getReminder("onThisDay"),
      ]);
      setBlocked(!allowed && wanted.some(({ enabled }) => enabled));
    } catch {
      // As it was.
    }
  }, []);

  useEffect(() => {
    // Someone may come back from allowing or stopping them in the phone's
    // settings.
    const checkAgain = () => void check();
    checkAgain();
    document.addEventListener("visibilitychange", checkAgain);
    return () => document.removeEventListener("visibilitychange", checkAgain);
  }, [check]);

  return (
    <div className="jv-settings__body">
      <ReminderSection
        kind="daily"
        title={t`Daily reminder`}
        intro={t`A notification from this phone, once a day. It shows nothing from your journal.`}
        label={t`Remind me to write`}
        onSaved={(refused) => (refused ? setBlocked(true) : void check())}
      />
      <ReminderSection
        kind="onThisDay"
        title={t`On this day`}
        intro={t`A notification on days when you wrote an entry in an earlier year. It shows nothing from your journal. Open Journiv at least once a month to keep getting them.`}
        label={t`Remind me of earlier entries`}
        onSaved={(refused) => (refused ? setBlocked(true) : void check())}
      />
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
    </div>
  );
}

function ReminderSection({
  kind,
  title,
  intro,
  label,
  onSaved,
}: {
  kind: ReminderKind;
  title: string;
  intro: string;
  label: string;
  /** Says whether the phone refused to show them. */
  onSaved: (refused: boolean) => void;
}) {
  const { t } = useLingui();
  const [reminder, setReminder] = useState<Reminder>();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<"" | "failed" | "oldServer">("");

  useEffect(() => {
    let left = false;
    getReminder(kind).then(
      (saved) => !left && setReminder(saved),
      () => !left && setFailed("failed"),
    );
    return () => {
      left = true;
    };
  }, [kind]);

  async function save(wanted: Reminder) {
    setReminder(wanted);
    setPending(true);
    setFailed("");
    try {
      const saved = await saveReminder(kind, wanted);
      onSaved(wanted.enabled && !saved.enabled);
      // Not the time: a newer one may be on its way.
      setReminder((now) => now && { ...now, enabled: saved.enabled });
    } catch (error) {
      // Not the one before: that may have failed too.
      setReminder(await getReminder(kind));
      const unknown = error instanceof ApiError && error.status === 404;
      setFailed(unknown ? "oldServer" : "failed");
    } finally {
      setPending(false);
    }
  }

  return (
    <SettingsSection title={title} intro={intro}>
      {reminder && (
        <>
          <SettingsRow label={label} htmlFor={`${kind}-enabled`} inline>
            <Switch
              id={`${kind}-enabled`}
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
              htmlFor={`${kind}-time`}
              description={
                nativePlatform() === "android"
                  ? t`Android can show it up to an hour later, to save battery.`
                  : undefined
              }
              inline
            >
              <Input
                id={`${kind}-time`}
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
      {failed && (
        <p className="jv-settings__alert" role="alert">
          {failed === "oldServer" ? (
            <Trans>
              Your Journiv server doesn’t know this yet. Update the server, then
              try again.
            </Trans>
          ) : (
            <Trans>The reminder couldn’t be changed. Try again.</Trans>
          )}
        </p>
      )}
    </SettingsSection>
  );
}
