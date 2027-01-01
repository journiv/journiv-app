import { Trans, useLingui } from "@lingui/react/macro";
import type { CSSProperties } from "react";
import { useEffect, useId, useState } from "react";
import type {
  JournalColor,
  JournalResponse,
} from "../../api/generated/types.gen";
import {
  AppAdaptiveDialog,
  useOverlayAutoFocus,
} from "../../components/journiv/AppAdaptiveDialog";
import { Button } from "../../components/ui/button";
import { FieldDescription } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Textarea } from "../../components/ui/textarea";
import { JOURNAL_COLORS } from "../../lib/journalColors";
import { JOURNAL_ICONS } from "../../lib/journalIcons";

export type JournalFormValues = {
  title: string;
  description: string | null;
  color: JournalColor | null;
  icon: string | null;
  entry_template: string | null;
};

/**
 * Create or edit a journal. `journal` undefined ⇒ create. The parent owns the
 * mutation and passes `onSubmit`; this dialog only collects and validates.
 */
export function JournalFormDialog({
  open,
  onOpenChange,
  journal,
  onSubmit,
  submitting,
  failed,
  first = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  journal?: JournalResponse;
  onSubmit: (values: JournalFormValues) => Promise<unknown>;
  submitting: boolean;
  failed: boolean;
  /** The first journal, made on the way to writing: it starts with a name, so
   *  one tap is enough, and says what comes next. */
  first?: boolean;
}) {
  const { t } = useLingui();
  const editing = Boolean(journal);
  const autoFocusTitle = useOverlayAutoFocus();
  const suggestedTitle = t`My journal`;
  const formId = useId();
  const titleId = useId();
  const descId = useId();
  const templateId = useId();
  const colorName = useId();
  const iconName = useId();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [color, setColor] = useState<JournalColor | "">("");
  const [icon, setIcon] = useState("");
  const [entryTemplate, setEntryTemplate] = useState("");
  const [touched, setTouched] = useState(false);

  // Seed from the journal each time the dialog opens.
  useEffect(() => {
    if (!open) return;
    setTitle(journal?.title ?? (first ? suggestedTitle : ""));
    setDescription(journal?.description ?? "");
    setColor((journal?.color as JournalColor | undefined) ?? "");
    setIcon(journal?.icon ?? "");
    setEntryTemplate(journal?.entry_template ?? "");
    setTouched(false);
  }, [open, journal, first, suggestedTitle]);

  const trimmed = title.trim();
  const invalid = trimmed.length === 0;
  const swatchTint = (value: string): CSSProperties =>
    ({ "--journal-accent": value }) as CSSProperties;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (invalid || submitting) return;
    await onSubmit({
      title: trimmed,
      description: description.trim() || null,
      color: color || null,
      icon: icon || null,
      // Leading spaces and blank lines are the writer's layout; only trailing
      // whitespace goes. Blank means no template (the backend agrees).
      entry_template: entryTemplate.trimEnd() || null,
    });
  }

  return (
    <AppAdaptiveDialog
      open={open}
      onOpenChange={onOpenChange}
      title={
        editing
          ? t`Edit journal`
          : first
            ? t`Create your first journal`
            : t`New journal`
      }
      description={
        editing
          ? t`Change the name, description, template or appearance.`
          : first
            ? t`Every entry lives in a journal. Name this one, then start writing.`
            : t`Journals group the moments you write.`
      }
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="default"
            disabled={submitting}
          >
            {submitting
              ? t`Saving…`
              : editing
                ? t`Save changes`
                : t`Create journal`}
          </Button>
        </>
      }
    >
      <form id={formId} className="jv-jform" onSubmit={submit}>
        <Label htmlFor={titleId}>
          <Trans>Title</Trans>
        </Label>
        <Input
          id={titleId}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={200}
          autoFocus={autoFocusTitle}
          aria-invalid={touched && invalid}
          aria-describedby={touched && invalid ? `${titleId}-error` : undefined}
        />
        {touched && invalid && (
          <p
            className="text-sm text-destructive"
            id={`${titleId}-error`}
            role="alert"
          >
            <Trans>Give the journal a title.</Trans>
          </p>
        )}

        <Label htmlFor={descId}>
          <Trans>Description</Trans>
        </Label>
        <Textarea
          id={descId}
          className="jv-jform__textarea"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={1000}
          rows={2}
        />

        <Label htmlFor={templateId}>
          <Trans>Entry template</Trans>
        </Label>
        <Textarea
          id={templateId}
          className="jv-jform__textarea"
          value={entryTemplate}
          onChange={(e) => setEntryTemplate(e.target.value)}
          maxLength={5000}
          rows={4}
          placeholder={[
            t`How am I feeling?`,
            t`One win today:`,
            t`What’s on my mind?`,
          ].join("\n")}
          aria-describedby={`${templateId}-hint`}
        />
        <FieldDescription id={`${templateId}-hint`}>
          <Trans>Every new entry in this journal starts with this text.</Trans>
        </FieldDescription>

        <fieldset className="jv-jform__group">
          <legend>
            <Trans>Color</Trans>
          </legend>
          <div className="jv-jform__swatches">
            <label className="jv-jform__swatch jv-jform__swatch--none">
              <input
                type="radio"
                name={colorName}
                className="sr-only"
                checked={color === ""}
                onChange={() => setColor("")}
              />
              <span className="sr-only">
                <Trans>No color</Trans>
              </span>
            </label>
            {JOURNAL_COLORS.map((option) => (
              <label
                key={option.value}
                className="jv-jform__swatch"
                style={swatchTint(option.value)}
              >
                <input
                  type="radio"
                  name={colorName}
                  className="sr-only"
                  checked={color === option.value}
                  onChange={() => setColor(option.value)}
                />
                <span className="sr-only">{t(option.label)}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="jv-jform__group">
          <legend>
            <Trans>Icon</Trans>
          </legend>
          <div className="jv-jform__icons">
            <label className="jv-jform__icon jv-jform__icon--none">
              <input
                type="radio"
                name={iconName}
                className="sr-only"
                checked={icon === ""}
                onChange={() => setIcon("")}
              />
              <Trans>None</Trans>
            </label>
            {JOURNAL_ICONS.map(({ key, label, Icon }) => (
              <label
                key={key}
                className="jv-jform__icon"
                style={color ? swatchTint(color) : undefined}
              >
                <input
                  type="radio"
                  name={iconName}
                  className="sr-only"
                  checked={icon === key}
                  onChange={() => setIcon(key)}
                />
                <span className="sr-only">{t(label)}</span>
                <Icon size={17} aria-hidden="true" />
              </label>
            ))}
          </div>
        </fieldset>

        {failed && (
          <p className="text-sm text-destructive" role="alert">
            {editing
              ? t`The change couldn’t be saved. Try again.`
              : t`The journal couldn’t be created. Try again.`}
          </p>
        )}
      </form>
    </AppAdaptiveDialog>
  );
}
