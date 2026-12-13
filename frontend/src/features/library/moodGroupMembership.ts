import { api } from "../../api/client/api";

/** A chosen group was deleted elsewhere. Nothing was changed. */
export class MissingMoodGroupError extends Error {
  constructor() {
    super("A chosen mood group no longer exists");
    this.name = "MissingMoodGroupError";
  }
}

/**
 * Put a mood in exactly the given groups.
 *
 * The groups are read fresh because the server files every new mood in the
 * starter group. Each write names only this mood, so it can't undo a change
 * made to the group's other moods at the same time.
 */
export async function setMoodGroups(moodId: string, groupIds: string[]) {
  const groups = await api.moodGroups();
  const wanted = new Set(groupIds);
  const existing = new Set(groups.map((group) => group.id));
  if (groupIds.some((id) => !existing.has(id)))
    throw new MissingMoodGroupError();

  for (const group of groups) {
    const isMember = (group.moods ?? []).some((mood) => mood.id === moodId);
    if (isMember === wanted.has(group.id)) continue;
    await api.updateMoodGroup(
      group.id,
      isMember ? { remove_mood_ids: [moodId] } : { add_mood_ids: [moodId] },
    );
  }
}
