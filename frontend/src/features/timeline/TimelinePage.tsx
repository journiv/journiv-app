import { Trans, useLingui } from "@lingui/react/macro";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import {
  Link,
  useNavigate,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import { NotebookPen, SearchX, TriangleAlert, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { queryKeys } from "../../api/query/keys";
import { momentsQuery } from "../../api/query/options";
import { WaitingNotice } from "../drafts/WaitingNotice";
import { useBootMode } from "../../app/offline/offlineMode";
import { PaneHeading } from "../../components/journiv/PaneHeading";
import { ListViewSwitch } from "../../components/journiv/ListViewSwitch";
import { PageBar } from "../../components/journiv/PageBar";
import { StatusView } from "../../components/journiv/StatusView";
import { Button } from "../../components/ui/button";
import { IconButton } from "../../components/ui/icon-button";
import { SearchInput } from "../../components/ui/search-input";
import { Skeleton } from "../../components/ui/skeleton";
import { Spinner } from "../../components/ui/spinner";
import { useJournalLookup } from "../../lib/useJournalLookup";
import { usePhone } from "../../lib/usePhone";
import { usePaneScrollRestoration } from "../../lib/usePaneScrollRestoration";
import { nativePlatform } from "../../platform/env";
import { journalPermissions } from "../sharing/permissions";
import { NavigationButton } from "../shell/NavigationButton";
import { QUICK_LOG_ENABLED, useShell } from "../shell/shellContext";
import { MomentList } from "./MomentList";
import { OnThisDay } from "./OnThisDay";
import { PhoneListHeader } from "./PhoneListHeader";
import { ScopeClearLink, scopeSearchFrom, useMomentScope } from "./momentScope";
import { usePullToRefresh } from "./usePullToRefresh";
import "./timeline.css";

export function TimelinePage() {
  const { t } = useLingui();
  const search = useSearch({ strict: false }) as {
    q?: string;
    person?: string;
    tag?: string;
    activity?: string;
    mood?: string;
    goal?: string;
  };
  const params = useParams({ strict: false }) as { momentId?: string };
  const navigate = useNavigate();
  const shell = useShell();
  const phone = usePhone();
  const [input, setInput] = useState(search.q ?? "");
  const journals = useJournalLookup();
  const scope = useMomentScope();
  // `useSearch` returns a structurally-stable object, so this recomputes only
  // when a search value actually changes.
  const scopeSearch = useMemo(() => scopeSearchFrom(search), [search]);
  const canWriteFromEmpty =
    scope.kind === "all" ||
    (scope.kind === "journal" &&
      journalPermissions(journals.get(scope.id)).can_create_entry);

  useEffect(() => setInput(search.q ?? ""), [search.q]);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (input === (search.q ?? "")) return;
      if (scope.kind === "journal" && scope.id) {
        void navigate({
          to: "/journals/$journalId",
          params: { journalId: scope.id },
          search: { q: input },
          replace: true,
        });
      } else {
        void navigate({
          to: "/timeline",
          search: { q: input, ...scopeSearch },
          replace: true,
        });
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [input, navigate, scope.kind, scope.id, scopeSearch, search.q]);

  const query = momentsQuery({
    ...scope.filters,
    search: search.q || undefined,
  });
  const data = useInfiniteQuery(query);
  // Each list its own place: a journal opened from the full timeline starts at
  // its top, and coming back finds the timeline where it was.
  const scrollKey = `timeline:${JSON.stringify([scope.kind, scope.id, search.q || ""])}`;
  const scrollRef = usePaneScrollRestoration<HTMLDivElement>(
    scrollKey,
    data.isLoading || scope.isResolving,
  );
  const pages = data.data?.pages;
  const moments = useMemo(
    () => pages?.flatMap((page) => page.items) ?? [],
    [pages],
  );
  const { fetchNextPage } = data;
  const loadMore = useCallback(() => void fetchNextPage(), [fetchNextPage]);
  const failed = data.isError || scope.isError;
  const offline = useBootMode() === "offline-restricted";
  // Offline, a list that was never loaded is waiting for a connection: neither
  // loading nor an error, and certainly not empty.
  const waiting = data.isPending && data.isPaused;
  const showStale =
    failed && !offline && moments.length > 0 && !data.isFetching;

  const showsMemories = scope.kind === "all" && !search.q && moments.length > 0;

  const queryClient = useQueryClient();
  const refreshSignRef = useRef<HTMLDivElement>(null);
  usePullToRefresh({
    listRef: scrollRef,
    signRef: refreshSignRef,
    enabled: !!nativePlatform() && !offline && moments.length > 0,
    onRefresh: async () => {
      // At the top only the first page is on screen. Without this every page
      // that was ever scrolled to is asked for again, one after the other.
      const before = queryClient.getQueryData(query.queryKey);
      queryClient.setQueryData(query.queryKey, (loaded) =>
        loaded
          ? {
              pages: loaded.pages.slice(0, 1),
              pageParams: loaded.pageParams.slice(0, 1),
            }
          : loaded,
      );
      const [result] = await Promise.all([
        data.refetch(),
        queryClient.invalidateQueries({ queryKey: queryKeys.journals }),
        queryClient.invalidateQueries({ queryKey: queryKeys.allOnThisDay }),
      ]);
      if (result.isError) queryClient.setQueryData(query.queryKey, before);
    },
  });

  return (
    <section className="jv-shell__list" aria-label={t`Timeline`}>
      {phone ? (
        <PhoneListHeader
          scope={scope}
          search={search}
          field={{ value: input, onChange: setInput }}
        />
      ) : (
        <>
          <PageBar
            className="jv-page-bar--compact-only"
            leading={<NavigationButton />}
            title={<span className="jv-label jv-truncate">{scope.title}</span>}
            actions={
              QUICK_LOG_ENABLED ? (
                <IconButton label={t`Quick log`} onClick={shell.openQuickLog}>
                  <Zap aria-hidden="true" size={19} />
                </IconButton>
              ) : undefined
            }
          />

          <header className="jv-list-header">
            {scope.kind !== "all" && <ScopeClearLink />}
            <div className="jv-list-header__row">
              <PaneHeading className="jv-display jv-list-header__title">
                {scope.glyph}
                <span className="jv-truncate">{scope.title}</span>
              </PaneHeading>
              <ListViewSwitch className="jv-list-header__switch" />
            </div>
            <SearchInput
              label={scope.searchLabel}
              placeholder={t`Search`}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onClear={() => setInput("")}
            />
          </header>
        </>
      )}

      <div className="jv-pull" ref={refreshSignRef} aria-hidden="true">
        <Spinner aria-hidden="true" />
      </div>
      <div
        ref={scrollRef}
        className="jv-list"
        aria-busy={data.isPlaceholderData || undefined}
      >
        {(data.isLoading || scope.isResolving) && <TimelineSkeleton />}

        {scope.kind === "all" && !search.q && <WaitingNotice />}

        {/* A failed refresh leaves what was loaded or saved before in place.
            Offline, the bar above the page says so already. */}
        {showStale && (
          <div className="jv-stale-notice" role="status">
            <span>
              <Trans>Couldn’t refresh. Showing what was loaded before.</Trans>
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                void data.refetch();
                scope.refetch();
              }}
            >
              <Trans>Try again</Trans>
            </Button>
          </div>
        )}

        {(failed || waiting) && !moments.length && !data.isLoading && (
          <StatusView
            role="alert"
            tone="danger"
            icon={<TriangleAlert size={20} />}
            title={t`Moments could not be loaded`}
            description={t`Check your connection and try again.`}
            action={
              <Button
                variant="secondary"
                onClick={() => {
                  void data.refetch();
                  scope.refetch();
                }}
              >
                <Trans>Try again</Trans>
              </Button>
            }
          />
        )}

        {!data.isLoading &&
          !failed &&
          !waiting &&
          !scope.isResolving &&
          !moments.length &&
          (search.q ? (
            <StatusView
              role="status"
              icon={<SearchX size={20} />}
              title={t`No moments match “${search.q}”`}
              description={t`Try a shorter or different search.`}
              action={
                <Button variant="secondary" onClick={() => setInput("")}>
                  <Trans>Clear search</Trans>
                </Button>
              }
            />
          ) : (
            <StatusView
              role="status"
              icon={<NotebookPen size={20} />}
              title={scope.emptyTitle}
              description={scope.emptyDescription}
              action={
                canWriteFromEmpty ? (
                  // New entry is the blue one, always on screen beside this.
                  <Button
                    variant="secondary"
                    nativeButton={false}
                    render={
                      <Link
                        to={
                          scope.kind === "journal"
                            ? "/journals/$journalId/new"
                            : "/timeline/new"
                        }
                        params={
                          scope.kind === "journal" && scope.id
                            ? { journalId: scope.id }
                            : undefined
                        }
                        search={{ q: "" }}
                      />
                    }
                  >
                    <Trans>Write your first entry</Trans>
                  </Button>
                ) : undefined
              }
            />
          ))}

        {showsMemories && (
          <OnThisDay
            listSettled={data.isSuccess && !data.isFetching}
            selectedId={params.momentId}
          />
        )}

        {moments.length > 0 && (
          <MomentList
            moments={moments}
            scrollKey={scrollKey}
            journals={journals}
            journalId={scope.kind === "journal" ? scope.id : undefined}
            selectedId={params.momentId}
            search={search.q ?? ""}
            scopeSearch={scopeSearch}
            settled={!data.isFetching && !data.isPlaceholderData}
            hasMore={data.hasNextPage}
            isLoadingMore={data.isFetchingNextPage}
            loadMoreFailed={data.isFetchNextPageError || offline}
            onLoadMore={loadMore}
          />
        )}
      </div>
    </section>
  );
}

function TimelineSkeleton() {
  const { t } = useLingui();
  return (
    <div
      className="jv-list__group"
      role="status"
      aria-label={t`Loading moments`}
    >
      <div className="jv-list__day">
        <Skeleton height="0.8rem" width="7rem" />
      </div>
      {["a", "b", "c", "d", "e"].map((key) => (
        <div className="jv-moment jv-moment--skeleton" key={key}>
          <span className="jv-moment__body">
            <Skeleton height="0.75rem" width="4.5rem" />
            <Skeleton height="0.95rem" width="72%" />
            <Skeleton height="0.85rem" width="94%" />
            <Skeleton height="0.85rem" width="60%" />
          </span>
        </div>
      ))}
    </div>
  );
}
