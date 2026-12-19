import { Trans } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { formatRelativeTime } from "@/lib/datetime";

const RELATIVE_TIME_REFRESH_MS = 60_000;

/**
 * Persistent chrome for offline-restricted mode (docs/features/pwa.md), not
 * a toast: being offline is standing state for as long as it lasts. States
 * plainly that this is cached content from the last sync, with a timestamp,
 * so nothing here is mistaken for live data.
 */
export function OfflineBar() {
  const queryClient = useQueryClient();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const interval = window.setInterval(
      () => setNow(Date.now()),
      RELATIVE_TIME_REFRESH_MS,
    );
    return () => window.clearInterval(interval);
  }, []);
  const mostRecentSync = Math.max(
    0,
    ...queryClient
      .getQueryCache()
      .getAll()
      .map((query) => query.state.dataUpdatedAt),
  );

  const lastSync = formatRelativeTime(mostRecentSync, now);

  return (
    <div className="jv-offline-bar" role="status">
      <span className="text-sm text-foreground">
        {mostRecentSync > 0 ? (
          <Trans>
            You’re offline. Showing cached content from {lastSync}. New entries
            and edits are unavailable until you’re back online.
          </Trans>
        ) : (
          <Trans>
            You’re offline. Showing cached content. New entries and edits are
            unavailable until you’re back online.
          </Trans>
        )}
      </span>
    </div>
  );
}
