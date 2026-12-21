import type { IntegrationAssetResponse } from "../../../api/generated/types.gen";

/**
 * In-memory handoff for Immich assets picked on the Calendar day panel before
 * navigating to the new-entry editor. Keeps signed proxy URLs out of browser
 * history and query strings; the editor consumes it once on mount and starts
 * the normal async import pipeline against the pre-dated draft Moment.
 */
type PendingBatch = {
  date: string;
  assets: IntegrationAssetResponse[];
};

let pending: PendingBatch | null = null;

export function stashPendingImmichAssets(
  date: string,
  assets: IntegrationAssetResponse[],
) {
  pending = assets.length > 0 ? { date, assets: [...assets] } : null;
}

export function consumePendingImmichAssets(
  date?: string,
): IntegrationAssetResponse[] {
  if (!pending) return [];
  if (!date || pending.date !== date) {
    pending = null;
    return [];
  }
  const assets = pending.assets;
  pending = null;
  return assets;
}

export function clearPendingImmichAssets() {
  pending = null;
}
