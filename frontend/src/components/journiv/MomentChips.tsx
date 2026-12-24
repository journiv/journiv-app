import { useQuery } from "@tanstack/react-query";
import { useLingui } from "@lingui/react/macro";
import type {
  ActivityResponse,
  MomentResponse,
} from "../../api/generated/types.gen";
import { activityGroupsQuery } from "../../api/query/options";
import { cx } from "../../lib/cx";
import { ActivityChip, PersonChip, TagChip } from "./PersonChip";

/**
 * People, activities and tags for a Moment, rendered identically in the
 * reader and the editor so that reading and writing show the same metadata
 * the same way.
 *
 * People, activities and tags are deliberately NOT `MomentMeta`
 * (docs/domain/moments.md): a person has a face and a name, an activity has a
 * Library-assigned icon and colour, a tag is a word, and they never share a
 * chip. This component only displays them — editing lives in the editor's
 * Details popover.
 *
 * Renders nothing when the Moment has none of the three, so callers can drop
 * it in unconditionally.
 */
export function MomentChips({
  moment,
  className,
  scopeLinks = false,
}: {
  moment: MomentResponse | undefined;
  className?: string;
  /** Render each chip as a link to the Timeline scoped to that person, activity,
   *  or tag (docs/features/library.md). The reader sets this; the editor never
   *  does — a chip you are editing is not a navigation target. */
  scopeLinks?: boolean;
}) {
  const { t } = useLingui();
  const activityGroups = useQuery({
    ...activityGroupsQuery(),
    enabled: (moment?.mood_activity?.length ?? 0) > 0,
  });
  const groupPositions = new Map(
    (activityGroups.data ?? [])
      .toSorted(
        (a, b) =>
          (a.position ?? 0) - (b.position ?? 0) || a.name.localeCompare(b.name),
      )
      .map((group, position) => [group.id, position]),
  );
  const people = moment?.people ?? [];
  const tags = moment?.tags ?? [];
  // `mood_activity` can hold more than one link per activity (a Daylio-import
  // mood pairing sits alongside the plain activity-only row this app writes),
  // so the chip list is deduplicated by activity id.
  const activities = Array.from(
    new Map(
      (moment?.mood_activity ?? [])
        .map((link) => link.activity)
        .filter((activity): activity is ActivityResponse => Boolean(activity))
        .map((activity) => [activity.id, activity] as const),
    ).values(),
  ).sort((a, b) => {
    const aGroupPosition = a.group_id
      ? (groupPositions.get(a.group_id) ?? groupPositions.size)
      : groupPositions.size + 1;
    const bGroupPosition = b.group_id
      ? (groupPositions.get(b.group_id) ?? groupPositions.size)
      : groupPositions.size + 1;
    const group =
      aGroupPosition - bGroupPosition ||
      (a.group_id ?? "\uffff").localeCompare(b.group_id ?? "\uffff");
    const position = (a.position ?? 0) - (b.position ?? 0);
    return group || position || a.name.localeCompare(b.name);
  });
  // Another member's tags, people and activities are theirs: shown, but your
  // Timeline can't filter by them.
  const linked =
    scopeLinks &&
    ![...people, ...tags, ...(moment?.mood_activity ?? [])].some(
      (item) => item.is_mine === false,
    );
  if (!people.length && !activities.length && !tags.length) return null;

  return (
    <div className={cx("jv-moment-chips", className)}>
      {people.length > 0 && (
        <section className="jv-moment-chips__row" aria-label={t`People`}>
          {people.map((person) => (
            <PersonChip
              key={person.id}
              person={person}
              to={linked ? { person: person.id } : undefined}
            />
          ))}
        </section>
      )}
      {activities.length > 0 && (
        <section className="jv-moment-chips__row" aria-label={t`Activities`}>
          {activities.map((activity) => (
            <ActivityChip
              key={activity.id}
              activity={activity}
              to={linked ? { activity: activity.id } : undefined}
            />
          ))}
        </section>
      )}
      {tags.length > 0 && (
        <section className="jv-moment-chips__row" aria-label={t`Tags`}>
          {tags.map((tag) => (
            <TagChip
              key={tag.id}
              name={tag.name}
              to={linked ? { tag: tag.id } : undefined}
            />
          ))}
        </section>
      )}
    </div>
  );
}
