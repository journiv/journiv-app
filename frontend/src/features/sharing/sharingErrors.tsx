import { Trans } from "@lingui/react/macro";
import { ApiError, errorCode } from "../../api/client/errors";

/** The error `code` to explain, with 429 from the rate limiter included. */
export function sharingErrorCode(caught: unknown): string {
  if (caught instanceof ApiError && caught.status === 429)
    return "rate_limited";
  return errorCode(caught) ?? "failed";
}

/** Human text for a sharing error `code` (§5.8, §5.10). */
export function SharingErrorText({ code }: { code: string }) {
  switch (code) {
    case "already_member":
      return <Trans>They are already in this journal.</Trans>;
    case "already_invited":
      return <Trans>They already have an invitation.</Trans>;
    case "sharing_disabled":
      return (
        <Trans>
          Sharing is turned off on this server. Ask its administrator.
        </Trans>
      );
    case "plus_required":
    case "license_expired":
      return <Trans>Co-owners need Journiv Plus.</Trans>;
    case "rate_limited":
      return (
        <Trans>Too many changes at once. Wait a minute and try again.</Trans>
      );
    default:
      return (
        <Trans>That didn’t work. Check your connection and try again.</Trans>
      );
  }
}
