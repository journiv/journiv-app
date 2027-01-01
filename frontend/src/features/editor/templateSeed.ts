import type {
  JournalResponse,
  QuillDelta,
} from "../../api/generated/types.gen";
import { prependPromptHeading } from "../prompts/promptSeed";
import { EMPTY_DELTA } from "./deltaProfile";

/**
 * Journal entry templates (docs/features/journals.md, docs/features/editor.md).
 *
 * A journal may carry `entry_template`: plain text — typically a few fixed
 * questions — that pre-fills the body of every NEW entry written in it. Like
 * Quick Log's seeded note it is plain paragraphs, never headings, so it reads
 * as the start of the writer's own page. Each template line becomes one line
 * of the document; blank lines are kept so the writer controls the spacing.
 *
 * The template is a starting point, not a stored link: once seeded it is
 * ordinary prose, and editing the journal's template later never touches
 * entries already written.
 */

/** The entry template of `journalId` among `journals`, or `null` without one. */
export function entryTemplateOf(
  journals: readonly JournalResponse[],
  journalId: string,
): string | null {
  const journal = journals.find((candidate) => candidate.id === journalId);
  return (
    (journal?.entry_template ?? "").replace(/\r\n?/g, "\n").trimEnd() || null
  );
}

/**
 * The document a new entry opens on: the template's lines, under the heading of
 * the prompt it was started from, or a blank page with neither.
 */
export function newEntrySeed(
  template: string | null,
  promptText: string | undefined,
): QuillDelta {
  // A document delta always ends in a newline; one insert carrying the
  // template's own line breaks is a valid plain-paragraph document.
  const body = template ? { ops: [{ insert: `${template}\n` }] } : EMPTY_DELTA;
  return promptText ? prependPromptHeading(body, promptText) : body;
}
