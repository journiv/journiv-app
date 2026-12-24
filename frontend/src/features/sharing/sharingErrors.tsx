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
    case "license_required":
    case "license_expired":
    case "license_invalid":
    case "invalid_license":
    case "plus_tier_required":
      return <Trans>Co-owners need Journiv Plus.</Trans>;
    case "plus_outdated":
      return (
        <Trans>
          This server’s Journiv Plus needs an update first. Ask its
          administrator.
        </Trans>
      );
    case "license_verification_unavailable":
      return (
        <Trans>
          Journiv Plus couldn’t check its licence. Try again in a few minutes.
        </Trans>
      );
    case "owner_only":
      return <Trans>Only the journal’s owner can do that.</Trans>;
    case "access_denied":
      return <Trans>You can’t do that in this journal any more.</Trans>;
    case "member_not_found":
    case "user_not_found":
      return <Trans>That person is no longer available here.</Trans>;
    case "transfer_target_not_member":
      return <Trans>That person is no longer in this journal.</Trans>;
    case "no_pending_transfer":
      return <Trans>That offer is no longer open.</Trans>;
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
