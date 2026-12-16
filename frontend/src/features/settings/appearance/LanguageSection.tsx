import { Trans, useLingui } from "@lingui/react/macro";
import { useRef, useState } from "react";
import { NativeSelect } from "../../../components/ui/native-select";
import { readLanguageChoice, setLanguageChoice } from "../../../app/i18n/i18n";
import { availableLanguages } from "../../../app/i18n/languages";
import { SettingsRow, SettingsSection } from "../SettingsSection";

/**
 * The interface language (docs/architecture/i18n.md). Per device and applied
 * at once, like the sidebar theme control, so it isn't part of the account
 * form and its Save. Hidden while English is the only language on offer.
 */
export function LanguageSection() {
  const { t } = useLingui();
  const [choice, setChoice] = useState(readLanguageChoice);
  const [failed, setFailed] = useState(false);
  // The last choice that actually loaded, to go back to on failure, and the
  // latest request: an older selection that settles late must not show an
  // error or move the select once a newer one was made.
  const confirmed = useRef(choice);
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
          value={choice}
          onChange={(event) => {
            const next = event.target.value;
            const request = ++latestRequest.current;
            setChoice(next);
            setFailed(false);
            setLanguageChoice(next).then(
              (applied) => {
                if (applied && request === latestRequest.current)
                  confirmed.current = next;
              },
              () => {
                if (request !== latestRequest.current) return;
                // The interface stays as it was, so the select goes back
                // too, and picking the language again retries it.
                setChoice(confirmed.current);
                setFailed(true);
              },
            );
          }}
        >
          <option value="">{t`Same as this browser`}</option>
          {languages.map((language) => (
            <option key={language.code} value={language.code}>
              {language.name}
            </option>
          ))}
        </NativeSelect>
      </SettingsRow>
      {failed && (
        <p className="jv-settings__alert" role="alert">
          <Trans>That language couldn’t be loaded. Try again.</Trans>
        </p>
      )}
    </SettingsSection>
  );
}
