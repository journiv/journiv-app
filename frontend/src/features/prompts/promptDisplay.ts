import { i18n, type MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { PromptResponse } from "../../api/generated/types.gen";

/**
 * Display helpers for journaling prompts (docs/features/prompts.md).
 *
 * The backend gives a prompt only a raw `category` string (one of the
 * `PromptCategory` enum values), an integer `difficulty_level` (1–5) and an
 * optional `estimated_time_minutes`. None of those carry a human label, an
 * icon, or a colour, and DESIGN.md reserves the palette for real data roles —
 * so every label here is frontend presentation, kept in one place rather than
 * scattered through the components.
 */

/** Known `PromptCategory` values, in the backend's grouping order, each with a
 *  display label. An unknown value still renders via `categoryLabel`'s
 *  title-case fallback. */
export const PROMPT_CATEGORIES: ReadonlyArray<{
  value: string;
  /** Translate where it is shown. */
  label: MessageDescriptor;
}> = [
  { value: "gratitude", label: msg`Gratitude` },
  { value: "reflection", label: msg`Reflection` },
  { value: "emotions", label: msg`Emotions` },
  { value: "mindfulness", label: msg`Mindfulness` },
  { value: "self_discovery", label: msg`Self-discovery` },
  { value: "goals", label: msg`Goals` },
  { value: "productivity", label: msg`Productivity` },
  { value: "growth", label: msg`Growth` },
  { value: "relationships", label: msg`Relationships` },
  { value: "family", label: msg`Family` },
  { value: "love", label: msg`Love` },
  { value: "social", label: msg`Social` },
  { value: "creativity", label: msg`Creativity` },
  { value: "dreams", label: msg`Dreams` },
  { value: "memories", label: msg`Memories` },
  { value: "self_care", label: msg`Self-care` },
  { value: "health", label: msg`Health` },
  { value: "spirituality", label: msg`Spirituality` },
  { value: "general", label: msg`General` },
];

const CATEGORY_LABELS = new Map(
  PROMPT_CATEGORIES.map((entry) => [entry.value, entry.label]),
);

/** Human label for a prompt category. Unknown or missing values fall back to a
 *  title-cased form of the raw string ("uncategorised" when absent). */
export function categoryLabel(value: string | null | undefined): string {
  if (!value) return i18n._(msg`Uncategorised`);
  const known = CATEGORY_LABELS.get(value);
  if (known) return i18n._(known);
  return value
    .split(/[_\s]+/u)
    .filter(Boolean)
    .map((word) => word[0]?.toUpperCase() + word.slice(1))
    .join(" ");
}

/**
 * Depth labels for `difficulty_level`. The backend only guarantees 1–5 and
 * ships no labels; the seed library today uses 1–3. These names read as an
 * invitation, not a warning — a "deep" prompt is not a harder one to get
 * wrong, just one that asks for more.
 */
export const DIFFICULTY_LABELS: Record<number, MessageDescriptor> = {
  1: msg`Gentle`,
  2: msg`Thoughtful`,
  3: msg`Deep`,
  4: msg`Searching`,
  5: msg`Profound`,
};

export function difficultyLabel(level: number | null | undefined): string {
  if (level == null) return "";
  const known = DIFFICULTY_LABELS[level];
  return known ? i18n._(known) : i18n._(msg`Level ${level}`);
}

/** "Level 2 · Thoughtful" — the paired form shown on cards. */
export function difficultyMeta(level: number | null | undefined): string {
  if (level == null) return "";
  const known = DIFFICULTY_LABELS[level];
  return known
    ? i18n._(msg`Level ${level} · ${i18n._(known)}`)
    : i18n._(msg`Level ${level}`);
}

export function formatEstimatedTime(
  minutes: number | null | undefined,
): string | null {
  if (!minutes || minutes <= 0) return null;
  return i18n._(msg`~${minutes} min`);
}

/**
 * Duration filter buckets. Each maps directly to the list endpoint's inclusive
 * estimated-minute bounds, so the whole matching result can be paginated.
 */
export const DURATION_BUCKETS: ReadonlyArray<{
  value: string;
  /** Translate where it is shown. */
  label: MessageDescriptor;
  min_minutes: number;
  max_minutes?: number;
}> = [
  {
    value: "short",
    label: msg`5 min or less`,
    min_minutes: 1,
    max_minutes: 5,
  },
  {
    value: "medium",
    label: msg`About 10 min`,
    min_minutes: 6,
    max_minutes: 10,
  },
  {
    value: "long",
    label: msg`About 15 min`,
    min_minutes: 11,
    max_minutes: 15,
  },
  {
    value: "deep",
    label: msg`20 min or more`,
    min_minutes: 20,
  },
];

const DURATION_BY_VALUE = new Map(
  DURATION_BUCKETS.map((bucket) => [bucket.value, bucket]),
);

/** API bounds for the named duration bucket, if it is recognised. */
export function durationBounds(
  bucketValue: string | null,
): { min_minutes: number; max_minutes?: number } | undefined {
  if (!bucketValue) return undefined;
  const bucket = DURATION_BY_VALUE.get(bucketValue);
  if (!bucket) return undefined;
  return {
    min_minutes: bucket.min_minutes,
    ...(bucket.max_minutes !== undefined
      ? { max_minutes: bucket.max_minutes }
      : {}),
  };
}

/** The meta pieces shown under a prompt: category, depth, estimate. Empty
 *  segments are dropped so the separator never floats. */
export function promptMetaParts(prompt: PromptResponse): string[] {
  return [
    categoryLabel(prompt.category),
    difficultyMeta(prompt.difficulty_level),
    formatEstimatedTime(prompt.estimated_time_minutes) ?? "",
  ].filter(Boolean);
}
