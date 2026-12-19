/** A cluster that only splits beyond this zoom is one spot (a home, a cafe), so
 *  clicking it lists its moments instead of zooming further and further in. */
export const SAME_SPOT_ZOOM = 17;

/** Marks a camera move as the user's own, though no input event caused it, so
 *  the map writes it to the URL. */
export const USER_MOVE = { atlasUserMove: true } as const;

/** Whether a `moveend` came from the user: a gesture, or a move made for one. */
export function isUserMove(event: unknown): boolean {
  if (typeof event !== "object" || event === null) return false;
  const e = event as { originalEvent?: unknown; atlasUserMove?: unknown };
  return Boolean(e.originalEvent) || e.atlasUserMove === true;
}

/**
 * What a click on a cluster does: the zoom to go to, or `"list"` to list its
 * moments. Clusters are built per whole zoom level, so the zoom at which one
 * splits can be a fraction of a level away; it then still zooms, by at least one
 * level, so the move can be seen.
 */
export function clusterClick(
  expansionZoom: number,
  currentZoom: number,
  maxZoom: number,
): number | "list" {
  if (expansionZoom > SAME_SPOT_ZOOM) return "list";
  const target = Math.min(Math.max(expansionZoom, currentZoom + 1), maxZoom);
  return target - currentZoom < 0.01 ? "list" : target;
}
