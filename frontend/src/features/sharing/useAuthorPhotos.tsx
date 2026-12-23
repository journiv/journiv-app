import { Trans } from "@lingui/react/macro";
import { ImageOff } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { UserSummary } from "../../api/generated/types.gen";
import type { MomentMediaState } from "../../components/journiv/useMomentMedia";
import { personName } from "./permissions";
import "./sharing.css";

/** Did the server refuse this photo because its author's Immich isn't
 *  connected? An `<img>` hides the reason, so ask for it. */
async function authorIsDisconnected(src: string): Promise<boolean> {
  const stop = new AbortController();
  try {
    const response = await fetch(src, { signal: stop.signal });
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
      if (foreign && src && (await authorIsDisconnected(src)))
        setMissingFor(momentId);
    },
    [foreign, momentId],
  );
  const broken = media.items?.find((item) => media.broken[item.id]);
  const brokenSrc = broken?.signed_url;
  useEffect(() => void check(brokenSrc), [brokenSrc, check]);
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
