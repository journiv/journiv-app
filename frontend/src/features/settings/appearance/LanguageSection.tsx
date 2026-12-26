import { Trans, useLingui } from "@lingui/react/macro";
import { useRef, useState } from "react";
import { NativeSelect } from "../../../components/ui/native-select";
import { setLanguageChoice, useLanguageChoice } from "../../../app/i18n/i18n";
import { availableLanguages } from "../../../app/i18n/languages";
import { isNativeApp } from "../../../platform/env";
import { SettingsRow, SettingsSection } from "../SettingsSection";

/**
 * The interface language (docs/architecture/i18n.md). Per device and applied
 * at once, like the sidebar theme control, so it isn't part of the account
 * form and its Save. Hidden while English is the only language on offer.
 */
export function LanguageSection() {
  const { t } = useLingui();
  // The choice that loaded comes from the language runtime, so a picker that
  // mounts while a switch is loading still shows its result when it lands.
  // `pending` is a selection made here that hasn't loaded yet.
  const confirmed = useLanguageChoice();
  const [pending, setPending] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  // An older selection that settles late must not show an error or move the
  // select once a newer one was made.
  const latestRequest = useRef(0);
  const languages = availableLanguages();
  if (languages.length < 2) return null;

  return (
    <SettingsSection
      title={t`Language`}
      intro={t`Applies to this device only. Untranslated text shows in English.`}
    >
      <SettingsRow label={t`Interface language`} htmlFor="interface-language">
        <NativeSelect
          id="interface-language"
          value={pending ?? confirmed}
          onChange={(event) => {
            const next = event.target.value;
            const request = ++latestRequest.current;
            setPending(next);
            setFailed(false);
            const settle = (didFail: boolean) => {
              if (request !== latestRequest.current) return;
              // On failure the interface stays as it was, so the select goes
              // back too, and picking the language again retries it.
              setPending(null);
              setFailed(didFail);
            };
            setLanguageChoice(next).then(
              () => settle(false),
              () => settle(true),
            );
          }}
        >
          <option value="">
            {isNativeApp() ? t`Same as this device` : t`Same as this browser`}
          </option>
          {languages.map((language) => (
            <option key={language.code} value={language.code}>
              {language.name}
            </option>
          ))}
        </NativeSelect>
      </SettingsRow>
      {failed && (
        <p className="jv-settings__alert" role="alert">
          <Trans>
            That language couldn’t be loaded. Reload the page, then choose it
            again.
          </Trans>
        </p>
      )}
    </SettingsSection>
  );
}
