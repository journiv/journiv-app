import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { AppAdaptiveDialog } from "../../components/journiv/AppAdaptiveDialog";

type MarkdownHelpDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/**
 * A quiet reference for the markdown input shortcuts the writing surface
 * understands (markdownShortcuts.ts). It is informational only — no settings,
 * nothing to save — so it uses the shared adaptive overlay (Drawer on compact,
 * Dialog otherwise) rather than a bespoke surface, and carries no footer.
 */
const SHORTCUTS: ReadonlyArray<{
  syntax: string;
  meaning: MessageDescriptor;
}> = [
  { syntax: "# ", meaning: msg`Heading (## and ### for smaller headings)` },
  { syntax: "- ", meaning: msg`Bulleted list (* also works)` },
  { syntax: "1. ", meaning: msg`Numbered list (start with 1.)` },
  { syntax: "[ ] ", meaning: msg`Checklist item` },
  { syntax: "[x] ", meaning: msg`Checked-off item` },
  {
    syntax: "Tab",
    meaning: msg`Nest a list item; Shift+Tab moves it back out`,
  },
  { syntax: "> ", meaning: msg`Quote` },
  { syntax: "**bold**", meaning: msg`Bold (__bold__ also works)` },
  { syntax: "*italic*", meaning: msg`Italic (_italic_ also works)` },
  { syntax: "~~strike~~", meaning: msg`Strikethrough` },
  { syntax: "[text](https://…)", meaning: msg`Link` },
];

export function MarkdownHelpDialog({
  open,
  onOpenChange,
}: MarkdownHelpDialogProps) {
  const { t } = useLingui();
  return (
    <AppAdaptiveDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t`Markdown shortcuts`}
      description={t`Type these while writing and Journiv formats the text for you. Undo once to get the characters back.`}
      size="sm"
    >
      <dl className="jv-markdown-help">
        {SHORTCUTS.map((item) => (
          <div className="jv-markdown-help__row" key={item.syntax}>
            <dt>
              <code>{item.syntax}</code>
            </dt>
            <dd>{t(item.meaning)}</dd>
          </div>
        ))}
      </dl>
    </AppAdaptiveDialog>
  );
}
