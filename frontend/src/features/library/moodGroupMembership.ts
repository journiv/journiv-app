import { api } from "../../api/client/api";

/**
 * Put a mood in exactly the given groups.
 *
 * The API has no groups field on a mood: membership is written one group at a
 * time, as that group's full mood list. The lists are read fresh rather than
 * from the query cache because the server files every new mood in the starter
 * group, and because writing a stale list would undo someone else's change.
 */
export async function setMoodGroups(moodId: string, groupIds: string[]) {
  const wanted = new Set(groupIds);
  for (const group of await api.moodGroups()) {
    const members = (group.moods ?? []).map((mood) => mood.id);
    const isMember = members.includes(moodId);
    if (isMember === wanted.has(group.id)) continue;
    await api.updateMoodGroup(group.id, {
      mood_ids: isMember
        ? members.filter((id) => id !== moodId)
        : [...members, moodId],
    });
  }
}
