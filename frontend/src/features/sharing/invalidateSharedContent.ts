import type { QueryClient } from "@tanstack/react-query";
import { queryKeys } from "../../api/query/keys";

/**
 * Drop everything that depends on which journals you can see. Called after
 * any change to membership: accepting or declining an invitation, cancelling
 * one, leaving, being removed (seen as a 404 on a journal you had), a role
 * change, an ownership transfer and stopping sharing (sharing plan §5.11).
 *
 * The moments prefix covers the timeline, search, favourites and the map;
 * calendars, media, single moments, entries and tag previews have their own
 * prefixes.
 */
export function invalidateSharedContent(qc: QueryClient, journalId?: string) {
  const keys: ReadonlyArray<readonly unknown[]> = [
    queryKeys.journals,
    queryKeys.invitations,
    queryKeys.allMoments,
    queryKeys.allMomentCalendars,
    queryKeys.allMediaLibraries,
    ["moment"],
    ["entry"],
    queryKeys.drafts,
    queryKeys.tags,
    queryKeys.insights,
    journalId ? queryKeys.journalSharing(journalId) : ["journal-sharing"],
  ];
  return Promise.all(
    keys.map((queryKey) => qc.invalidateQueries({ queryKey })),
  );
}
