import { Trans } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { formatRelativeTime } from "@/lib/datetime";

const RELATIVE_TIME_REFRESH_MS = 60_000;

/**
 * Persistent chrome for offline-restricted mode (docs/features/pwa.md), not
 * a toast: being offline is standing state for as long as it lasts. One line
 * on a phone; wider screens also have room for when it was last updated.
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
        <Trans>Offline. Showing what’s saved on this device.</Trans>
        {mostRecentSync > 0 && (
          <span className="jv-offline-bar__time">
            {" "}
            <Trans>Last updated {lastSync}.</Trans>
          </span>
        )}
      </span>
    </div>
  );
}
