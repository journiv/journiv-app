import type { MessageDescriptor } from "@lingui/core";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
/**
 * Mood insight charts group logs by the backend's three mood *categories*, not
 * by a mood's identity colour (mood colours are identity, not valence —
 * docs/features/library.md). Each category maps to an existing semantic token so
 * no new global palette role is introduced: positive → the documented `success`
 * role, neutral → `muted-foreground`, negative → the `destructive` danger role.
 * One source of truth for the trend area, the distribution bars and any legend.
 */
export type MoodCategory = "positive" | "neutral" | "negative";

export const MOOD_CATEGORY_ORDER: readonly MoodCategory[] = [
  "positive",
  "neutral",
  "negative",
];

export const MOOD_CATEGORY_META: Record<
  MoodCategory,
  { label: MessageDescriptor; cssVar: string }
> = {
  positive: { label: msg`Positive`, cssVar: "var(--success)" },
  neutral: { label: msg`Neutral`, cssVar: "var(--muted-foreground)" },
  negative: { label: msg`Negative`, cssVar: "var(--destructive)" },
};

/** A backend category string that is not one of the three known ones still gets
 *  a readable label and the neutral colour rather than breaking the chart. */
export function moodCategoryMeta(category: string): {
  label: string;
  cssVar: string;
} {
  const known = MOOD_CATEGORY_META[category as MoodCategory];
  if (known) return { label: i18n._(known.label), cssVar: known.cssVar };
  return {
    label: category
      ? category[0].toUpperCase() + category.slice(1)
      : i18n._(msg`Other`),
    cssVar: "var(--muted-foreground)",
  };
}
