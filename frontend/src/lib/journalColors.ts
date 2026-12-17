import type { MessageDescriptor } from "@lingui/core";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { JournalColor } from "../api/generated/types.gen";

/**
 * The journal colour palette. These are **API contract values**, not design
 * tokens: they mirror the backend `JournalColor` enum
 * (journiv-backend/app/models/enums.py) exactly, so the picker can only offer
 * what `POST /journals` will accept. Like a mood's colour, a journal's colour
 * is API-provided data that `JournalDot` passes straight to `--journal-accent`;
 * it never enters a stylesheet. See DESIGN.md.
 */
export const JOURNAL_COLORS: ReadonlyArray<{
  value: JournalColor;
  /** Translate where it is shown: `t(label)`. */
  label: MessageDescriptor;
}> = [
  { value: "#EF4444", label: msg`Red` },
  { value: "#F97316", label: msg`Orange` },
  { value: "#F59E0B", label: msg`Amber` },
  { value: "#EAB308", label: msg`Yellow` },
  { value: "#84CC16", label: msg`Lime` },
  { value: "#22C55E", label: msg`Green` },
  { value: "#10B981", label: msg`Emerald` },
  { value: "#14B8A6", label: msg`Teal` },
  { value: "#06B6D4", label: msg`Cyan` },
  { value: "#0EA5E9", label: msg`Sky blue` },
  { value: "#3B82F6", label: msg`Blue` },
  { value: "#6366F1", label: msg`Indigo` },
  { value: "#8B5CF6", label: msg`Violet` },
  { value: "#A855F7", label: msg`Purple` },
  { value: "#D946EF", label: msg`Fuchsia` },
  { value: "#EC4899", label: msg`Pink` },
  { value: "#F43F5E", label: msg`Rose` },
  { value: "#64748B", label: msg`Slate` },
  { value: "#6B7280", label: msg`Gray` },
  { value: "#71717A", label: msg`Zinc` },
  { value: "#737373", label: msg`Neutral` },
  { value: "#78716C", label: msg`Stone` },
];

const LABELS = new Map<string, MessageDescriptor>(
  JOURNAL_COLORS.map((c) => [c.value, c.label]),
);

export function journalColorLabel(value?: string | null): string | null {
  const label = value ? LABELS.get(value) : undefined;
  return label ? i18n._(label) : null;
}
