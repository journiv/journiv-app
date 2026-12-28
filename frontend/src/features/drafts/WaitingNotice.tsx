import { plural } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { sessionStore } from "../../api/auth/session";
import { Button } from "../../components/ui/button";
import { localDraftsQuery } from "./localDraftsQuery";
import { isWaiting } from "./sendWaiting";

/** Above the timeline: entries that are finished but not in it yet. */
export function WaitingNotice() {
  const count =
    useQuery(localDraftsQuery(sessionStore.getUserId())).data?.filter(isWaiting)
      .length ?? 0;
  if (!count) return null;
  return (
    <div className="jv-stale-notice" role="status">
      <span>
        {plural(count, {
          one: "1 entry is waiting for your server.",
          other: "# entries are waiting for your server.",
        })}
      </span>
      <Button
        variant="ghost"
        size="sm"
        nativeButton={false}
        render={<Link to="/drafts" search={{ q: "" }} />}
      >
        <Trans>Show</Trans>
      </Button>
    </div>
  );
}
