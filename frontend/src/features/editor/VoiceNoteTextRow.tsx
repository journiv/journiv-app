import { Trans, useLingui } from "@lingui/react/macro";
import { Loader2, TriangleAlert, X } from "lucide-react";
import { useMemo } from "react";
import { formatLocale } from "../../app/i18n/i18n";
import { Button } from "../../components/ui/button";
import { IconButton } from "../../components/ui/icon-button";
import { NativeSelect } from "../../components/ui/native-select";
import type { useVoiceNoteText, VoiceNoteText } from "./useVoiceNoteText";

/**
 * One voice note as text, from the wait for it to the choice what to do with it
 * (docs/features/editor.md, Voice notes). Changing the language tries again.
 */
export function VoiceNoteTextRow({
  item,
  spokenText,
  disabled,
}: {
  item: VoiceNoteText;
  spokenText: ReturnType<typeof useVoiceNoteText>;
  /** While the entry is being saved, text added now would be lost. */
  disabled: boolean;
}) {
  const { t } = useLingui();
  const { state, text } = item;
  const names = useMemo(
    () => new Intl.DisplayNames(formatLocale(), { type: "language" }),
    [],
  );
  const languages = useMemo(
    () =>
      spokenText.languages
        .map((code) => ({ code, name: names.of(code) ?? code }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [names, spokenText.languages],
  );
  const language = names.of(item.language) ?? item.language;
  const busy = state === "working" || state === "downloading";
  const problem = state === "failed" || state === "downloadFailed";
  const asks = state === "needsDownload" || state === "downloadFailed";

  return (
    <div className="jv-dictation__row">
      {busy && <Loader2 className="jv-spin" aria-hidden="true" size={16} />}
      {problem && <TriangleAlert aria-hidden="true" size={16} />}
      <span role="status">
        {state === "working" && (
          <Trans>Turning your voice note into text…</Trans>
        )}
        {state === "downloading" && <Trans>Downloading {language}…</Trans>}
        {state === "needsDownload" && (
          <Trans>
            To turn voice notes into text, this phone first has to download{" "}
            {language} from Apple. The download can be large. Your recordings
            are never sent to Apple.
          </Trans>
        )}
        {state === "downloadFailed" && (
          <Trans>
            {language} couldn’t be downloaded. Check your connection and try
            again.
          </Trans>
        )}
        {state === "failed" && (
          <Trans>
            This voice note couldn’t be turned into text. The recording isn’t
            affected.
          </Trans>
        )}
        {state === "done" &&
          (text ? (
            <Trans>Your voice note as text</Trans>
          ) : (
            <Trans>
              No words were recognised in this voice note. Is the language
              right?
            </Trans>
          ))}
      </span>
      {!asks && (
        <IconButton
          label={t`Dismiss`}
          size="sm"
          onClick={() => spokenText.dismiss(item.id)}
        >
          <X aria-hidden="true" size={15} />
        </IconButton>
      )}

      {state === "done" && text && (
        <div className="jv-dictation__text">{text}</div>
      )}

      {!busy && (
        <span className="jv-dictation__actions">
          {!asks && languages.length > 1 && (
            <NativeSelect
              size="sm"
              className="jv-dictation__language"
              aria-label={t`Language of the voice note`}
              value={item.language}
              disabled={disabled}
              onChange={(event) =>
                void spokenText.changeLanguage(item, event.target.value)
              }
            >
              {languages.map(({ code, name }) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </NativeSelect>
          )}
          {state === "done" && text && (
            <Button
              variant="secondary"
              size="sm"
              disabled={disabled}
              onClick={() => spokenText.addToEntry(item)}
            >
              <Trans>Add to entry</Trans>
            </Button>
          )}
          {asks && (
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void spokenText.download(item)}
              >
                {state === "downloadFailed" ? t`Try again` : t`Download`}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => spokenText.decline(item)}
              >
                <Trans>Not now</Trans>
              </Button>
            </>
          )}
        </span>
      )}
    </div>
  );
}
