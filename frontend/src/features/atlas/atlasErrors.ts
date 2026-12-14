import { ApiError } from "../../api/client/errors";

/**
 * Places and Place detail aggregate every located Moment for the active
 * filters server-side, and the Plus module answers 413 `atlas_filter_too_broad`
 * instead of a partial (silently wrong) list once that set is too large.
 * Retrying cannot help; the user has to narrow the journal / date filter.
 */
export function isFilterTooBroad(error: unknown): boolean {
  return error instanceof ApiError && error.status === 413;
}

/** The server refused because there is no valid paid license (or it could not
 *  check), so the surface shows its locked message instead of an error. */
export function isPlusLocked(error: unknown): boolean {
  return (
    error instanceof ApiError && (error.status === 403 || error.status === 503)
  );
}
