import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/client/api";

type Entry = { url: string; expiresAt: number };

const BATCH_LIMIT = 100;
/** Re-sign this many seconds before the URL actually expires. */
const REFRESH_MARGIN = 30;
/** Seconds before an id that could not be signed is asked for again. The map
 *  calls `ensure` after every pan, so without this one missing file would mean a
 *  request each time. */
const RETRY_AFTER = 60;

/**
 * A per-view cache of short-lived signed thumbnail URLs, populated on demand
 * from `POST /media/batch-sign`. Atlas hands it the representative media ids for
 * whatever is currently on screen (markers in view, an open peek, the visible
 * Places / Place-detail rows); anything it cannot sign just falls back to a
 * plain marker or a letter tile.
 *
 * `ensure(ids)` is idempotent and de-duplicates in-flight requests; `get(id)`
 * returns a still-valid URL or `undefined`. The cache lives for the lifetime of
 * the component that owns the hook — this is a rendering convenience, not
 * durable state.
 */
export function useSignedThumbnails() {
  const [cache, setCache] = useState<Record<string, Entry>>({});
  const cacheRef = useRef(cache);
  cacheRef.current = cache;
  const inFlight = useRef<Set<string>>(new Set());
  const retryAt = useRef<Map<string, number>>(new Map());

  const ensure = useCallback((ids: Array<string | null | undefined>) => {
    const now = Date.now() / 1000;
    const need = Array.from(
      new Set(ids.filter((id): id is string => Boolean(id))),
    ).filter((id) => {
      if (inFlight.current.has(id)) return false;
      if ((retryAt.current.get(id) ?? 0) > now) return false;
      const entry = cacheRef.current[id];
      return !entry || entry.expiresAt < now + REFRESH_MARGIN;
    });
    if (need.length === 0) return;

    for (const id of need) inFlight.current.add(id);

    void (async () => {
      for (let i = 0; i < need.length; i += BATCH_LIMIT) {
        const batch = need.slice(i, i + BATCH_LIMIT);
        try {
          const response = await api.batchSignMedia(
            batch.map((id) => ({ id, variant: "thumbnail" })),
          );
          const fresh: Record<string, Entry> = {};
          for (const result of response.results ?? []) {
            fresh[result.id] = {
              url: result.signed_url,
              expiresAt: result.expires_at,
            };
          }
          if (Object.keys(fresh).length > 0) {
            setCache((prev) => ({ ...prev, ...fresh }));
          }
          for (const id of batch) {
            if (fresh[id]) retryAt.current.delete(id);
            else retryAt.current.set(id, Date.now() / 1000 + RETRY_AFTER);
          }
        } catch {
          // A request that fails just leaves those ids unsigned — the row /
          // marker shows its fallback. It is retried on the next `ensure` call.
        } finally {
          for (const id of batch) inFlight.current.delete(id);
        }
      }
    })();
  }, []);

  // URLs expire while the app is in the background, and nothing asks for them
  // again until the map moves or a list changes.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible")
        ensure(Object.keys(cacheRef.current));
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [ensure]);

  const get = useCallback(
    (id: string | null | undefined): string | undefined => {
      if (!id) return undefined;
      const entry = cache[id];
      return entry && entry.expiresAt > Date.now() / 1000
        ? entry.url
        : undefined;
    },
    [cache],
  );

  return { ensure, get };
}
