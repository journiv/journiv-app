import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { sessionStore } from "../../../api/auth/session";
import {
  isOfflineReadingEnabled,
  purgeOfflineCache,
  setOfflineReadingEnabled,
} from "../../../app/offline/offlineCache";
import {
  hasDeferredInstallPrompt,
  isIosSafari,
  isStandalone,
  promptInstall,
  subscribeToInstallPrompt,
} from "../../../app/pwa/installPrompt";
import { AppConfirmDialog } from "../../../components/journiv/AppConfirmDialog";
import { Button } from "../../../components/ui/button";
import { Switch } from "../../../components/ui/switch";
import { formatBytes } from "../../../lib/formatBytes";
import {
  photoExifSuggestionsEnabled,
  setPhotoExifSuggestionsEnabled,
} from "../../../lib/photoExifPreference";
import { SettingsRow, SettingsSection } from "../SettingsSection";

function useInstallAvailability() {
  const [standalone, setStandalone] = useState(isStandalone);
  const [canPrompt, setCanPrompt] = useState(hasDeferredInstallPrompt);

  useEffect(
    () =>
      subscribeToInstallPrompt(() => {
        setCanPrompt(hasDeferredInstallPrompt());
        setStandalone(isStandalone());
      }),
    [],
  );

  return { standalone, canPrompt };
}

function useStorageEstimate() {
  const [usageBytes, setUsageBytes] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (typeof navigator === "undefined" || !navigator.storage?.estimate) {
      return;
    }
    void navigator.storage.estimate().then((estimate) => {
      if (!cancelled) setUsageBytes(estimate.usage ?? 0);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Ask the browser to protect this device's storage from eviction under
  // pressure -- but only once there is something worth protecting.
  // Unprompted on a blank app is a bad first impression, and browsers weigh
  // the prompt's context.
  useEffect(() => {
    if (
      usageBytes &&
      usageBytes > 0 &&
      typeof navigator !== "undefined" &&
      navigator.storage?.persist
    ) {
      void navigator.storage.persist();
    }
  }, [usageBytes]);

  return usageBytes;
}

/**
 * Settings â†’ Install & offline (docs/features/pwa.md). Install is a one-time
 * setup action, never an unsolicited banner or interstitial (DESIGN.md
 * product character) -- this page is the only place it appears.
 */
export function AppSettingsPage() {
  const { t } = useLingui();
  const { standalone, canPrompt } = useInstallAvailability();
  const [prompting, setPrompting] = useState(false);
  const [readingEnabled, setReadingEnabled] = useState(isOfflineReadingEnabled);
  const [exifSuggestions, setExifSuggestions] = useState(
    photoExifSuggestionsEnabled,
  );
  const [exifSettingsError, setExifSettingsError] = useState(false);
  const [updatingReading, setUpdatingReading] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const usageBytes = useStorageEstimate();
  const ios = isIosSafari();
  const secureContext =
    typeof window !== "undefined" ? window.isSecureContext : true;

  async function install() {
    setPrompting(true);
    try {
      await promptInstall();
    } finally {
      setPrompting(false);
    }
  }

  async function toggleReading(checked: boolean) {
    const previous = readingEnabled;
    setReadingEnabled(checked);
    setUpdatingReading(true);
    setStorageError(null);
    try {
      await setOfflineReadingEnabled(checked);
    } catch {
      setReadingEnabled(previous);
      setStorageError(
        checked
          ? t`Offline reading couldnâ€™t be enabled. Check that this browser allows site storage, then try again.`
          : t`Offline reading couldnâ€™t be disabled. Check that this browser allows site storage, then try again.`,
      );
    } finally {
      setUpdatingReading(false);
    }
  }

  async function clearOfflineData() {
    setClearing(true);
    setStorageError(null);
    try {
      await purgeOfflineCache(sessionStore.readHint()?.userId);
      setClearOpen(false);
    } catch {
      setStorageError(
        t`Offline data couldnâ€™t be cleared. Check that this browser allows site storage, then try again.`,
      );
    } finally {
      setClearing(false);
    }
  }

  const installDescription = standalone
    ? t`Journiv is installed on this device.`
    : ios
      ? secureContext
        ? t`On iPhone or iPad: tap Share, then Add to Home Screen.`
        : t`On iPhone or iPad: tap Share, then Add to Home Screen. This connection isn't secure because it doesn't use HTTPS, so the installed app won't work offline â€” only the online-only shortcut.`
      : canPrompt
        ? t`Add Journiv to this device's home screen or app list for a faster launch and no browser chrome.`
        : secureContext
          ? t`This browser doesn't currently offer installing Journiv.`
          : t`Installing needs a secure (HTTPS) connection to this Journiv instance.`;

  return (
    <div className="jv-settings__body">
      <SettingsSection
        title={t`Install & offline`}
        intro={t`Add Journiv to this device for a faster launch, its own icon, and no browser chrome.`}
      >
        <SettingsRow label={t`Install`} description={installDescription}>
          {!standalone && !ios && canPrompt ? (
            <Button
              variant="default"
              disabled={prompting}
              onClick={() => void install()}
            >
              <Trans>Install Journiv</Trans>
            </Button>
          ) : null}
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        title={t`Offline reading`}
        intro={t`Recently viewed entries are kept on this device so you can read them without a connection. Turning this off erases them.`}
      >
        <SettingsRow
          label={t`Offline reading`}
          htmlFor="offline-reading"
          inline
        >
          <Switch
            id="offline-reading"
            checked={readingEnabled}
            disabled={updatingReading}
            onCheckedChange={(checked) => void toggleReading(checked === true)}
          />
        </SettingsRow>
        <SettingsRow
          label={t`Storage used`}
          description={
            usageBytes === null
              ? t`This browser doesn't report storage usage.`
              : formatBytes(usageBytes)
          }
        >
          <Button
            variant="destructive"
            disabled={!readingEnabled}
            onClick={() => setClearOpen(true)}
          >
            <Trans>Clear offline data</Trans>
          </Button>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        title="Photo metadata"
        intro="Read capture dates and GPS coordinates from uploaded photos on this device. Nothing is recorded until you choose to use a suggestion."
      >
        <SettingsRow
          label="Suggest photo date and location"
          htmlFor="photo-exif-suggestions"
          description="Photo metadata is read in your browser and is not uploaded separately."
          inline
        >
          <Switch
            id="photo-exif-suggestions"
            checked={exifSuggestions}
            onCheckedChange={(checked) => {
              const enabled = checked === true;
              try {
                setPhotoExifSuggestionsEnabled(enabled);
                setExifSuggestions(enabled);
                setExifSettingsError(false);
              } catch {
                setExifSettingsError(true);
              }
            }}
          />
        </SettingsRow>
        {exifSettingsError && (
          <p className="jv-settings__alert" role="alert">
            This preference couldnâ€™t be saved in this browser.
          </p>
        )}
      </SettingsSection>

      {storageError && (
        <p className="jv-settings__alert" role="alert">
          {storageError}
        </p>
      )}

      <AppConfirmDialog
        open={clearOpen}
        onOpenChange={setClearOpen}
        title={t`Clear offline data?`}
        description={t`Removes every entry cached on this device for offline reading. This does not affect your journal on the server.`}
        confirmLabel={t`Clear`}
        destructive
        pending={clearing}
        onConfirm={clearOfflineData}
      >
        {storageError && (
          <p className="jv-settings__alert" role="alert">
            {storageError}
          </p>
        )}
      </AppConfirmDialog>
    </div>
  );
}
