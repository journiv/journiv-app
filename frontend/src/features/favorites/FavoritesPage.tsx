import { useLingui } from "@lingui/react/macro";
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Star, TriangleAlert } from "lucide-react";
import { useMemo } from "react";
import { api } from "../../api/client/api";
import { queryKeys } from "../../api/query/keys";
import { momentsQuery } from "../../api/query/options";
import { useBootMode } from "../../app/offline/offlineMode";
import { JournalDot } from "../../components/journiv/JournalBadge";
import { LibraryRow } from "../../components/journiv/LibraryRow";
import { StatusView } from "../../components/journiv/StatusView";
import { Button } from "../../components/ui/button";
import { IconButton } from "../../components/ui/icon-button";
import { Skeleton } from "../../components/ui/skeleton";
import { toast } from "../../components/ui/toast";
import { formatDayLong } from "../../lib/datetime";
import { momentLeadText, momentTitle, truncate } from "../../lib/moment";
import { useJournalLookup } from "../../lib/useJournalLookup";
import { lightTap } from "../../platform/haptics";
import { LibraryWorkspace } from "../library/LibraryWorkspace";
import "./favorites.css";

/** `/favorites` — all entries starred as favorites. */
export function FavoritesPage() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const offline = useBootMode() === "offline-restricted";
  const journals = useJournalLookup();
  const favorites = useInfiniteQuery(momentsQuery({ favorites_only: true }));

  const items = useMemo(
    () => favorites.data?.pages.flatMap((page) => page.items) ?? [],
    [favorites.data],
  );

  const toggleFavorite = useMutation({
    mutationFn: ({ entryId }: { entryId: string; momentId: string }) =>
      api.setEntryFavorite(entryId, false),
    onMutate: lightTap,
    onSuccess: async (updatedEntry, { momentId }) => {
      await queryClient.cancelQueries({
        queryKey: queryKeys.entry(updatedEntry.id),
      });
      queryClient.setQueryData(queryKeys.entry(updatedEntry.id), updatedEntry);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.moment(momentId),
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.allMoments });
    },
    onError: (_error, variables) => {
      toast.add({
        type: "error",
        priority: "high",
        description: t`Couldn’t update favorite status. Try again.`,
        actionProps: {
          children: t`Retry`,
          onClick: () => toggleFavorite.mutate(variables),
        },
      });
    },
  });

  const loading = favorites.isLoading;

  return (
    <LibraryWorkspace
      title={t`Favorites`}
      intro={t`Entries you starred to keep close at hand.`}
      isLoading={loading}
    >
      {loading && <FavoritesSkeleton />}

      {!loading && favorites.isError && (
        <StatusView
          role="alert"
          tone="danger"
          icon={<TriangleAlert size={20} />}
          title={t`Favorites could not be loaded`}
          description={t`Check your connection and try again.`}
          action={
            <Button variant="secondary" onClick={() => favorites.refetch()}>
              {t`Try again`}
            </Button>
          }
        />
      )}

      {!loading && !favorites.isError && items.length === 0 && (
        <StatusView
          icon={<Star size={20} />}
          title={t`No favorites yet`}
          description={t`Star an entry while reading to keep it handy here.`}
        />
      )}

      {!loading && items.length > 0 && (
        <ul
          className="jv-lib-section__grid jv-favorites__list"
          aria-label={t`Favorites`}
        >
          {items.map((moment) => {
            const entry = moment.entry;
            const entryId = entry?.id;
            const journal = journals.get(entry?.journal_id);
            const title = momentTitle(moment);
            const lead = momentLeadText(moment);
            const name =
              title ??
              (lead ? truncate(lead, 80) : undefined) ??
              t`Untitled entry`;
            const isRemoving =
              toggleFavorite.isPending &&
              toggleFavorite.variables?.entryId === entryId;
            return (
              <LibraryRow
                key={moment.id}
                rowLink={
                  <Link
                    to="/timeline/$momentId"
                    params={{ momentId: moment.id }}
                    search={{ q: "" }}
                  />
                }
                leading={<JournalDot journal={journal} />}
                title={name}
                meta={[
                  journal?.title,
                  formatDayLong(moment.logged_at_utc, moment.logged_timezone),
                ]
                  .filter(Boolean)
                  .join(" · ")}
                actions={
                  entryId ? (
                    <IconButton
                      label={
                        offline
                          ? t`Favorites need a connection`
                          : t`Remove from favorites: ${name}`
                      }
                      aria-pressed={true}
                      disabled={offline || isRemoving}
                      onClick={() => {
                        if (offline) return;
                        toggleFavorite.mutate({
                          entryId,
                          momentId: moment.id,
                        });
                      }}
                    >
                      <Star aria-hidden="true" size={16} fill="currentColor" />
                    </IconButton>
                  ) : undefined
                }
              />
            );
          })}
        </ul>
      )}

      {favorites.hasNextPage && (
        <div className="jv-favorites__more">
          <Button
            variant="secondary"
            onClick={() => favorites.fetchNextPage()}
            disabled={favorites.isFetchingNextPage}
          >
            {favorites.isFetchingNextPage ? t`Loading…` : t`Load more`}
          </Button>
        </div>
      )}
    </LibraryWorkspace>
  );
}

function FavoritesSkeleton() {
  const { t } = useLingui();
  return (
    <ul
      className="jv-lib-section__grid jv-favorites__list"
      role="status"
      aria-label={t`Loading favorites`}
    >
      {["a", "b", "c", "d"].map((key) => (
        <li className="jv-lib-row" key={key}>
          <Skeleton height="0.9rem" width="45%" />
          <Skeleton height="0.75rem" width="30%" />
        </li>
      ))}
    </ul>
  );
}
