import { Trans } from "@lingui/react/macro";
import { ImageOff } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { UserSummary } from "../../api/generated/types.gen";
import type { MomentMediaState } from "../../components/journiv/useMomentMedia";
import { personName } from "./permissions";
import { resolveMediaUrl } from "../../lib/mediaUrl";
import { appVersionHeaders, requestCredentials } from "../../platform/request";
import "./sharing.css";

/** Did the server refuse this photo because its author's Immich isn't
 *  connected? An `<img>` hides the reason, so ask for it. */
async function authorIsDisconnected(src: string): Promise<boolean> {
  const stop = new AbortController();
  try {
    const response = await fetch(resolveMediaUrl(src), {
      credentials: requestCredentials(),
      headers: appVersionHeaders(),
      signal: stop.signal,
    });
    if (response.ok) return false;
    const body = (await response.json()) as { detail?: { code?: unknown } };
    return body?.detail?.code === "author_integration_unavailable";
  } catch {
    return false;
  } finally {
    // Only the answer matters, not the file.
    stop.abort();
  }
}

/**
 * Photos another member added from Immich load through that member's own
 * connection. When it is gone nothing the reader does brings them back, so the
 * reader says why instead of only showing broken images (sharing plan §5.7.5).
 */
export function useAuthorPhotos(
  momentId: string,
  foreign: boolean,
  media: MomentMediaState,
) {
  const [missingFor, setMissingFor] = useState<string | null>(null);
  const check = useCallback(
    async (src: string | null | undefined) => {
      if (!foreign || !src || !(await authorIsDisconnected(src))) return false;
      setMissingFor(momentId);
      return true;
    },
    [foreign, momentId],
  );
  // The first broken one may be missing for another reason, so ask in turn.
  const brokenSrcs = (media.items ?? [])
    .filter((item) => media.broken[item.id] && item.signed_url)
    .map((item) => item.signed_url)
    .join("\n");
  useEffect(() => {
    let stopped = false;
    void (async () => {
      for (const src of brokenSrcs.split("\n"))
        if (stopped || (await check(src))) return;
    })();
    return () => {
      stopped = true;
    };
  }, [brokenSrcs, check]);
  return { missing: missingFor === momentId, check };
}

export function AuthorPhotosNotice({
  author,
}: {
  author?: UserSummary | null;
}) {
  return (
    <div className="jv-shared-notice jv-meta" role="status">
      <p>
        <ImageOff aria-hidden="true" size={14} />
        <span>
          <Trans>
            Some photos here are in {personName(author)}’s Immich, which isn’t
            connected, so they can’t be shown.
          </Trans>
        </span>
      </p>
    </div>
  );
}
