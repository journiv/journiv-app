import { Trans, useLingui } from "@lingui/react/macro";
import { StatusView } from "../../../components/journiv/StatusView";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import { NativeSelect } from "../../../components/ui/native-select";
import { Skeleton } from "../../../components/ui/skeleton";
import { usePhone } from "../../../lib/usePhone";
import { normalizeTemperatureUnit } from "../../../lib/weather";
import { useSettingsForm } from "../SettingsModal";
import { SettingsRow, SettingsSection } from "../SettingsSection";
import { LanguageSection } from "./LanguageSection";
import { PersonalizeSection } from "./PersonalizeSection";
import { useAppearanceForm } from "./useAppearanceForm";

export function AppearancePage() {
  const { t } = useLingui();
  const phone = usePhone();
  const form = useAppearanceForm();
  useSettingsForm({
    dirty: form.dirty,
    pending: form.mutation.isPending,
    canSave: form.dirty && !form.mutation.isPending,
    onSave: () => form.mutation.mutate(),
  });
  // The language is stored on this device, not the account, so its section
  // stays usable while the account's appearance settings load or fail. The
  // same key in every branch keeps it mounted when loading finishes.
  if (form.query.isLoading)
    return (
      <div className="jv-settings__body">
        <Skeleton className="jv-settings__skeleton" />
        <LanguageSection key="language" />
      </div>
    );
  if (form.query.isError)
    return (
      <div className="jv-settings__body">
        <StatusView
          title={t`Appearance couldn’t be loaded`}
          description={t`Check your connection and try again.`}
          action={
            <Button variant="secondary" onClick={() => form.query.refetch()}>
              <Trans>Try again</Trans>
            </Button>
          }
        />
        <LanguageSection key="language" />
      </div>
    );
  return (
    <div className="jv-settings__body">
      <SettingsSection
        title={t`Appearance`}
        intro={
          phone
            ? t`These are account defaults. Appearance in the More tab changes the theme on this device.`
            : t`These are account defaults. The sidebar theme control remains a per-device override.`
        }
      >
        <SettingsRow label={t`Account theme`} htmlFor="account-theme">
          <NativeSelect
            id="account-theme"
            value={form.theme}
            onChange={(event) => form.setTheme(event.target.value)}
          >
            <option value="system">{t`System`}</option>
            <option value="light">{t`Light`}</option>
            <option value="dark">{t`Dark`}</option>
          </NativeSelect>
        </SettingsRow>
        <SettingsRow label={t`Time format`} htmlFor="time-format">
          <NativeSelect
            id="time-format"
            value={form.timeFormat}
            onChange={(event) => form.setTimeFormat(event.target.value)}
          >
            <option value="system">{t`System`}</option>
            <option value="twelve_hour">{t`12-hour`}</option>
            <option value="twenty_four_hour">{t`24-hour`}</option>
          </NativeSelect>
        </SettingsRow>
        <SettingsRow label={t`Week starts on`} htmlFor="week-start">
          <NativeSelect
            id="week-start"
            value={form.weekStart}
            onChange={(event) => form.setWeekStart(Number(event.target.value))}
          >
            <option value={0}>{t`Monday`}</option>
            <option value={1}>{t`Tuesday`}</option>
            <option value={2}>{t`Wednesday`}</option>
            <option value={3}>{t`Thursday`}</option>
            <option value={4}>{t`Friday`}</option>
            <option value={5}>{t`Saturday`}</option>
            <option value={6}>{t`Sunday`}</option>
          </NativeSelect>
        </SettingsRow>
        <SettingsRow label={t`Temperature unit`} htmlFor="temperature-unit">
          <NativeSelect
            id="temperature-unit"
            value={form.temperatureUnit}
            onChange={(event) =>
              form.setTemperatureUnit(
                normalizeTemperatureUnit(event.target.value),
              )
            }
          >
            <option value="celsius">{t`Celsius (°C)`}</option>
            <option value="fahrenheit">{t`Fahrenheit (°F)`}</option>
          </NativeSelect>
        </SettingsRow>
      </SettingsSection>
      {form.mutation.isError && (
        <p className="jv-settings__alert" role="alert">
          <Trans>
            Appearance settings couldn’t be saved. Your changes are still here.
          </Trans>
        </p>
      )}
      {form.mutation.isSuccess && !form.dirty && (
        <Alert role="status">
          <AlertDescription>
            <Trans>Appearance saved.</Trans>
          </AlertDescription>
        </Alert>
      )}
      <LanguageSection key="language" />
      <PersonalizeSection />
      {/* UiExperimentSection is intentionally unmounted — the UI-feel A/B
          framework (src/features/theme/uiExperiment.ts) is kept wired at boot
          for future use but hidden from Settings. Re-add <UiExperimentSection />
          here to run another round. */}
    </div>
  );
}
