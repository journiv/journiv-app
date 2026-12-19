import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import {
  Anchor,
  Baby,
  Bike,
  BookMarked,
  BookOpen,
  Brain,
  Briefcase,
  CalendarHeart,
  Camera,
  Cat,
  Coffee,
  Compass,
  Dog,
  Dumbbell,
  Feather,
  Flower,
  Footprints,
  Globe,
  GraduationCap,
  Heart,
  HeartPulse,
  House,
  Leaf,
  Lightbulb,
  type LucideIcon,
  MapPin,
  Moon,
  Mountain,
  Music,
  NotebookPen,
  Palette,
  PenLine,
  Plane,
  Sparkles,
  Sprout,
  Star,
  Sun,
  Target,
  Tent,
  TreePine,
  Users,
  Utensils,
  Waves,
} from "lucide-react";

/**
 * A journal may carry an icon, rendered tinted with the journal's own colour by
 * `JournalDot`. The stored value is one of these keys — a small curated subset
 * of the Lucide set the app already bundles, never an arbitrary lookup.
 *
 * The Flutter client stores Material Symbols names in the same backend field, so
 * a value written there will not match a key here. That is expected: an
 * unrecognised value falls back to the plain colour dot on both clients. See
 * DESIGN.md.
 */
export const JOURNAL_ICONS: ReadonlyArray<{
  key: string;
  /** Translate where it is shown: `t(label)`. */
  label: MessageDescriptor;
  Icon: LucideIcon;
}> = [
  { key: "book-open", label: msg`Open book`, Icon: BookOpen },
  { key: "book-marked", label: msg`Bookmarked book`, Icon: BookMarked },
  { key: "pen-line", label: msg`Pen`, Icon: PenLine },
  { key: "notebook-pen", label: msg`Notebook`, Icon: NotebookPen },
  { key: "feather", label: msg`Feather`, Icon: Feather },
  { key: "heart", label: msg`Heart`, Icon: Heart },
  { key: "heart-pulse", label: msg`Heartbeat`, Icon: HeartPulse },
  { key: "calendar-heart", label: msg`Calendar heart`, Icon: CalendarHeart },
  { key: "sparkles", label: msg`Sparkles`, Icon: Sparkles },
  { key: "star", label: msg`Star`, Icon: Star },
  { key: "sun", label: msg`Sun`, Icon: Sun },
  { key: "moon", label: msg`Moon`, Icon: Moon },
  { key: "brain", label: msg`Brain`, Icon: Brain },
  { key: "lightbulb", label: msg`Lightbulb`, Icon: Lightbulb },
  { key: "target", label: msg`Target`, Icon: Target },
  { key: "briefcase", label: msg`Briefcase`, Icon: Briefcase },
  { key: "graduation-cap", label: msg`Graduation cap`, Icon: GraduationCap },
  { key: "house", label: msg`House`, Icon: House },
  { key: "users", label: msg`People`, Icon: Users },
  { key: "baby", label: msg`Baby`, Icon: Baby },
  { key: "dog", label: msg`Dog`, Icon: Dog },
  { key: "cat", label: msg`Cat`, Icon: Cat },
  { key: "plane", label: msg`Plane`, Icon: Plane },
  { key: "compass", label: msg`Compass`, Icon: Compass },
  { key: "globe", label: msg`Globe`, Icon: Globe },
  { key: "map-pin", label: msg`Map pin`, Icon: MapPin },
  { key: "mountain", label: msg`Mountain`, Icon: Mountain },
  { key: "tent", label: msg`Tent`, Icon: Tent },
  { key: "tree-pine", label: msg`Pine tree`, Icon: TreePine },
  { key: "leaf", label: msg`Leaf`, Icon: Leaf },
  { key: "sprout", label: msg`Sprout`, Icon: Sprout },
  { key: "flower", label: msg`Flower`, Icon: Flower },
  { key: "waves", label: msg`Waves`, Icon: Waves },
  { key: "anchor", label: msg`Anchor`, Icon: Anchor },
  { key: "dumbbell", label: msg`Dumbbell`, Icon: Dumbbell },
  { key: "bike", label: msg`Bicycle`, Icon: Bike },
  { key: "footprints", label: msg`Footprints`, Icon: Footprints },
  { key: "camera", label: msg`Camera`, Icon: Camera },
  { key: "music", label: msg`Music note`, Icon: Music },
  { key: "palette", label: msg`Palette`, Icon: Palette },
  { key: "coffee", label: msg`Coffee`, Icon: Coffee },
  { key: "utensils", label: msg`Utensils`, Icon: Utensils },
];

const BY_KEY = new Map(JOURNAL_ICONS.map((entry) => [entry.key, entry.Icon]));

/**
 * Resolve a stored icon value to a renderable component, or `null` when it is
 * empty or not one of our keys (e.g. a Material Symbols name from Flutter).
 */
export function resolveJournalIcon(value?: string | null): LucideIcon | null {
  if (!value) return null;
  return BY_KEY.get(value) ?? null;
}
