import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { type CSSProperties, useEffect, useId, useState } from "react";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { NativeSelect } from "../../../components/ui/native-select";
import { Switch } from "../../../components/ui/switch";
import { Textarea } from "../../../components/ui/textarea";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "../../../components/ui/toggle-group";
import {
  ACCENT_PRESETS,
  accentSwatch,
  isAccentActive,
} from "../../theme/accent";
import { exportThemeCss } from "../../theme/exportThemeCss";
import { FONT_OPTIONS } from "../../theme/fonts";
import { parseThemeCss, ThemeParseError } from "../../theme/parseThemeCss";
import type { BundledFont, TitleSize } from "../../theme/types";
import { usePersonalization } from "../../theme/usePersonalization";
import {
  photoExifSuggestionsEnabled,
  setPhotoExifSuggestionsEnabled,
} from "../../../lib/photoExifPreference";
import { usePhone } from "../../../lib/usePhone";
import { SettingsRow, SettingsSection } from "../SettingsSection";

const SIZE_STEPS = [0.92, 0.96, 1, 1.08, 1.18];

const TITLE_SIZE_OPTIONS: { value: TitleSize; label: MessageDescriptor }[] = [
  { value: "compact", label: msg`Compact` },
  { value: "default", label: msg`Default` },
  { value: "large", label: msg`Large` },
];

type ImportNote = { notes: MessageDescriptor[] };

function importNoteText(
  { notes }: ImportNote,
  t: (descriptor: MessageDescriptor) => string,
): string {
  if (!notes.length) return t(msg`Theme applied.`);
  const skipped = notes.map((note) => t(note)).join(" ");
  return plural(notes.length, {
    one: `Applied. # declaration skipped: ${skipped}`,
    other: `Applied. # declarations skipped: ${skipped}`,
  });
}

export function PersonalizeSection() {
  const { t } = useLingui();
  const p = usePersonalization();
  // Pasting a theme means having its code at hand, which nobody does on a phone.
  const phone = usePhone();
  const accentId = useId();
  const [accentText, setAccentText] = useState(p.theme.light.brand ?? "");
  // Feedback is kept as messages and translated when rendered, so it follows
  // a language switch while it is on screen.
  const [accentError, setAccentError] = useState<MessageDescriptor | null>(
    null,
  );
  const [importText, setImportText] = useState("");
  const [importNote, setImportNote] = useState<ImportNote | null>(null);
  const [importError, setImportError] = useState<MessageDescriptor | null>(
    null,
  );

  const [exifSuggestions, setExifSuggestions] = useState(
    photoExifSuggestionsEnabled,
  );
  const [exifSettingsError, setExifSettingsError] = useState(false);

  useEffect(() => {
    setAccentText(p.theme.light.brand ?? "");
    setAccentError(null);
  }, [p.theme.light.brand]);

  const currentScale = p.theme.editorFontScale ?? 1;
  const currentTitleSize = p.theme.titleSize ?? "default";

  const applyImport = () => {
    setImportError(null);
    setImportNote(null);
    try {
      const { light, dark, notes } = parseThemeCss(importText);
      p.importTheme({ light, dark });
      setImportNote({ notes });
    } catch (err) {
      setImportError(
        err instanceof ThemeParseError
          ? err.description
          : msg`That theme couldn’t be read.`,
      );
    }
  };

  return (
    <SettingsSection
      title={t`Personalize`}
      intro={
        phone
          ? t`Color, fonts and reading size for this device.`
          : t`Color, fonts and reading size for this device. Import a shadcn or tweakcn theme, or reset to the Journiv defaults.`
      }
    >
      <SettingsRow
        label={t`Accent color`}
        htmlFor={accentId}
        description={t`Used for the brand button, the selection rail, the focus ring and links in prose. Light and dark get different lightnesses of the same hue so text on the accent stays readable in both.`}
      >
        <div className="jv-personalize__swatches">
          {ACCENT_PRESETS.map((preset) => (
            <button
              key={preset.light.brand}
              type="button"
              className="jv-personalize__swatch"
              style={
                { "--entity-accent": accentSwatch(preset) } as CSSProperties
              }
              aria-label={t(preset.label)}
              aria-pressed={isAccentActive(p.theme, preset)}
              onClick={() => {
                setAccentError(null);
                setAccentText(preset.light.brand ?? "");
                p.setAccentPair(preset);
              }}
            />
          ))}
        </div>
        <Input
          id={accentId}
          placeholder={t`oklch(0.55 0.19 269) or #4a5bd6`}
          value={accentText}
          aria-invalid={accentError != null}
          onChange={(event) => setAccentText(event.target.value)}
          onBlur={() => {
            const value = accentText.trim();
            if (!value) {
              setAccentError(msg`Enter an accent color.`);
              return;
            }
            // A colour we cannot measure is refused rather than applied: this
            // one token is a link colour and a focus ring, so an unreadable
            // value is a real accessibility failure, not a taste question.
            setAccentError(
              p.setAccent(value)
                ? null
                : msg`Use an oklch() color, an rgb() color or a hex value like #4a5bd6.`,
            );
          }}
        />
        {accentError && (
          <p className="jv-settings__alert" role="alert">
            {t(accentError)}
          </p>
        )}
      </SettingsRow>

      <SettingsRow label={t`System font`} htmlFor="personalize-system-font">
        <NativeSelect
          id="personalize-system-font"
          value={p.theme.systemFont ?? "dm-sans"}
          onChange={(event) =>
            p.setSystemFont(event.target.value as BundledFont)
          }
        >
          {FONT_OPTIONS.map((font) => (
            <option key={font.value} value={font.value}>
              {font.label}
            </option>
          ))}
        </NativeSelect>
      </SettingsRow>

      <SettingsRow
        label={t`Editor font`}
        htmlFor="personalize-editor-font"
        description={t`Used in the reader and editor. May differ from the system font.`}
      >
        <NativeSelect
          id="personalize-editor-font"
          value={p.theme.editorFont ?? "dm-sans"}
          onChange={(event) =>
            p.setEditorFont(event.target.value as BundledFont)
          }
        >
          {FONT_OPTIONS.map((font) => (
            <option key={font.value} value={font.value}>
              {font.label}
            </option>
          ))}
        </NativeSelect>
      </SettingsRow>

      <SettingsRow
        label={t`Suggest photo date and location`}
        htmlFor="photo-exif-suggestions"
        description={t`Read photo metadata on this device while writing. It is not uploaded separately, and nothing changes until you accept a suggestion.`}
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
        {exifSettingsError && (
          <p className="jv-settings__alert" role="alert">
            <Trans>This preference couldn’t be saved on this device.</Trans>
          </p>
        )}
      </SettingsRow>
      <SettingsRow
        label={t`Text size`}
        description={t`Reader and editor prose only.`}
      >
        <ToggleGroup
          spacing={0}
          variant="outline"
          size="sm"
          aria-label={t`Text size`}
          value={SIZE_STEPS.filter(
            (scale) => Math.abs(currentScale - scale) < 0.001,
          ).map(String)}
          onValueChange={([next]) => {
            if (next) p.setEditorFontScale(Number(next));
          }}
        >
          {SIZE_STEPS.map((scale) => (
            <ToggleGroupItem key={scale} value={String(scale)}>
              {Math.round(scale * 100)}%
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </SettingsRow>

      <SettingsRow
        label={t`Title size`}
        description={t`Entry title in the reader and editor.`}
      >
        <ToggleGroup
          spacing={0}
          variant="outline"
          size="sm"
          aria-label={t`Title size`}
          value={[currentTitleSize]}
          onValueChange={([next]) => {
            if (next) p.setTitleSize(next as TitleSize);
          }}
        >
          {TITLE_SIZE_OPTIONS.map((option) => (
            <ToggleGroupItem key={option.value} value={option.value}>
              {t(option.label)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </SettingsRow>

      {phone && p.hasImportedTheme && (
        <SettingsRow
          label={t`Imported theme`}
          description={t`This device uses colors from a theme that was imported here. Removing it brings back Journiv’s own colors. Fonts and sizes stay.`}
        >
          <Button variant="secondary" onClick={p.removeColors}>
            <Trans>Remove theme</Trans>
          </Button>
        </SettingsRow>
      )}

      {!phone && (
        <>
          <SettingsRow
            label={t`Import theme`}
            htmlFor="personalize-import"
            description={t`Paste a shadcn / tweakcn theme. Only :root and .dark color variables are read; fonts stay controlled above.`}
          >
            <Textarea
              id="personalize-import"
              rows={4}
              value={importText}
              placeholder={t`:root { --primary: oklch(…); } .dark { … }`}
              onChange={(event) => setImportText(event.target.value)}
            />
            <div className="jv-personalize__import-actions">
              <Button
                variant="secondary"
                disabled={!importText.trim()}
                onClick={applyImport}
              >
                <Trans>Apply theme</Trans>
              </Button>
            </div>
            {importError && (
              <p className="jv-settings__alert" role="alert">
                {t(importError)}
              </p>
            )}
            {importNote && (
              <p className="jv-caption">{importNoteText(importNote, t)}</p>
            )}
          </SettingsRow>

          <SettingsRow
            label={t`Export theme`}
            description={t`Copy the current colors as a shadcn / tweakcn block.`}
          >
            <Textarea
              readOnly
              rows={4}
              value={exportThemeCss(p.theme) || t`No custom colors yet.`}
            />
          </SettingsRow>
        </>
      )}

      <SettingsRow label={t`Reset`}>
        <Button variant="ghost" onClick={p.reset}>
          <Trans>Reset to Journiv default</Trans>
        </Button>
      </SettingsRow>
    </SettingsSection>
  );
}
