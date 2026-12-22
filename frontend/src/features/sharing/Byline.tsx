import { Trans } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { UserSummary } from "../../api/generated/types.gen";
import { currentUserQuery } from "../../api/query/options";
import { cx } from "../../lib/cx";
import { personName } from "./permissions";
import "./sharing.css";

/**
 * "By Ana · edited by Ben" in a shared journal (sharing plan §5.11, item 6).
 * "edited by" shows only when someone other than the author edited last.
 * A deleted user reads "Former member".
 */
export function Byline({
  author,
  lastEditedBy,
  className,
}: {
  author?: UserSummary | null;
  lastEditedBy?: UserSummary | null;
  className?: string;
}) {
  const me = useQuery(currentUserQuery()).data;
  if (!author) return null;
  const name = (user: UserSummary) =>
    me && user.id === me.id ? null : personName(user);
  const authorName = name(author);
  const editor =
    lastEditedBy && lastEditedBy.id !== author.id ? lastEditedBy : null;
  const editorName = editor ? name(editor) : null;
  return (
    <p className={cx("jv-byline jv-meta", className)}>
      {!editor ? (
        authorName === null ? (
          <Trans>By you</Trans>
        ) : (
          <Trans>By {authorName}</Trans>
        )
      ) : authorName === null ? (
        <Trans>By you · edited by {editorName}</Trans>
      ) : editorName === null ? (
        <Trans>By {authorName} · edited by you</Trans>
      ) : (
        <Trans>
          By {authorName} · edited by {editorName}
        </Trans>
      )}
    </p>
  );
}
