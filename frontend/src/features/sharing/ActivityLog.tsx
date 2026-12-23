import { i18n } from "@lingui/core";
import { Trans, useLingui } from "@lingui/react/macro";
import { useInfiniteQuery } from "@tanstack/react-query";
import { History, TriangleAlert } from "lucide-react";
import type { ActivityItem } from "../../api/generated/types.gen";
import { journalActivityQuery } from "../../api/query/options";
import { StatusView } from "../../components/journiv/StatusView";
import { Button } from "../../components/ui/button";
import { Skeleton } from "../../components/ui/skeleton";
import { formatDateMedium } from "../../lib/datetime";
import { type JournalRole, personName } from "./permissions";
import { ROLE_LABEL } from "./roleCopy";

/** The Journiv Plus activity log for a journal, newest first. Writers and
 *  viewers get only membership events; the server filters that. */
export function ActivityLog({ journalId }: { journalId: string }) {
  const { t } = useLingui();
  const query = useInfiniteQuery(journalActivityQuery(journalId));
  const items = query.data?.pages.flatMap((page) => page.items ?? []) ?? [];

  if (query.isLoading) {
    return (
      <ul
        className="jv-activity"
        aria-busy="true"
        aria-label={t`Loading activity`}
      >
        {["a", "b", "c"].map((k) => (
          <li className="jv-activity__item" key={k}>
            <Skeleton height="0.9rem" width="65%" />
            <Skeleton height="0.75rem" width="25%" />
          </li>
        ))}
      </ul>
    );
  }
  if (query.isError) {
    return (
      <StatusView
        role="alert"
        tone="danger"
        icon={<TriangleAlert size={20} />}
        title={t`Activity couldn’t be loaded`}
        description={t`Check your connection and try again.`}
        action={
          <Button variant="secondary" onClick={() => void query.refetch()}>
            <Trans>Try again</Trans>
          </Button>
        }
      />
    );
  }
  if (!items.length) {
    return (
      <StatusView
        icon={<History size={20} />}
        title={t`No activity yet`}
        description={t`Invitations, people joining and leaving, and role changes show up here.`}
      />
    );
  }
  return (
    <>
      <ul className="jv-activity">
        {items.map((item) => (
          <li className="jv-activity__item" key={item.id}>
            <span>
              <ActivityText item={item} />
            </span>
            <span className="jv-meta">{formatDateMedium(item.created_at)}</span>
          </li>
        ))}
      </ul>
      {query.hasNextPage && (
        <Button
          variant="ghost"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {query.isFetchingNextPage ? t`Loading…` : t`Show older activity`}
        </Button>
      )}
    </>
  );
}

function roleName(value: unknown) {
  return typeof value === "string" && value in ROLE_LABEL
    ? i18n._(ROLE_LABEL[value as JournalRole])
    : "";
}

function ActivityText({ item }: { item: ActivityItem }) {
  const actor = personName(item.actor);
  const target = personName(item.target_user);
  const extra = (item.extra ?? {}) as Record<string, unknown>;
  switch (item.action) {
    case "member_invited": {
      const role = roleName(extra.role);
      return (
        <Trans>
          {actor} invited {target} as {role}
        </Trans>
      );
    }
    case "invitation_accepted":
      return <Trans>{actor} joined</Trans>;
    case "invitation_declined":
      return <Trans>{actor} declined the invitation</Trans>;
    case "invitation_cancelled":
      return (
        <Trans>
          {actor} cancelled the invitation to {target}
        </Trans>
      );
    case "member_role_changed": {
      const role = roleName(extra.to_role);
      return (
        <Trans>
          {actor} changed {target}’s role to {role}
        </Trans>
      );
    }
    case "member_removed":
      return (
        <Trans>
          {actor} removed {target}
        </Trans>
      );
    case "member_left":
      return <Trans>{actor} left</Trans>;
    case "ownership_transfer_proposed":
      return (
        <Trans>
          {actor} offered ownership to {target}
        </Trans>
      );
    case "ownership_transfer_cancelled":
      return extra.reason === "declined" ? (
        <Trans>{actor} declined to become the owner</Trans>
      ) : (
        <Trans>{actor} withdrew the ownership offer</Trans>
      );
    case "ownership_transferred":
      return <Trans>{actor} became the owner</Trans>;
    case "co_editing_changed":
      return extra.co_editing ? (
        <Trans>{actor} turned co-editing on</Trans>
      ) : (
        <Trans>{actor} turned co-editing off</Trans>
      );
    case "entry_deleted_by_moderator":
      return (
        <Trans>
          {actor} deleted an entry by {target}
        </Trans>
      );
    case "sharing_stopped":
      return <Trans>{actor} stopped sharing the journal</Trans>;
    default:
      return <Trans>{actor} changed the journal</Trans>;
  }
}
