import { Trans, useLingui } from "@lingui/react/macro";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link, useParams, useSearch } from "@tanstack/react-router";
import {
  ArrowLeft,
  Compass,
  MapPinned,
  Menu,
  TriangleAlert,
} from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef } from "react";
import { ApiError } from "../../api/client/errors";
import { atlasPlaceDetailInfiniteQuery } from "../../api/query/options";
import { PageBar } from "../../components/journiv/PageBar";
import { StatusView } from "../../components/journiv/StatusView";
import { Button } from "../../components/ui/button";
import { IconButton } from "../../components/ui/icon-button";
import { Skeleton } from "../../components/ui/skeleton";
import { formatDayMedium, formatTimeOfDay } from "../../lib/datetime";
import { usePlusCapability } from "../plus/usePlusCapability";
import { useShell } from "../shell/AppShell";
import { AtlasLocked } from "./AtlasLocked";
import { AtlasThumb } from "./AtlasThumb";
import { isFilterTooBroad, isPlusLocked } from "./atlasErrors";
import { type AtlasScopeSearch, atlasFilters } from "./atlasSearch";
import {
  formatDateRange,
  isNamedPlace,
  momentAndMediaCounts,
  placeSubtitle,
  placeTitle,
} from "./placeFields";
import { useSignedThumbnails } from "./useSignedThumbnails";
import "./atlas.css";

const AtlasMiniMap = lazy(async () => ({
  default: (await import("./AtlasMiniMap")).AtlasMiniMap,
}));

function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

/** `/atlas/places/$placeKey` — one place opened up: a mini-map header, the
 *  location hierarchy and date range, then a chronological (newest first) list
 *  of its Moments. Each row links into the ordinary Reader. */
export function AtlasPlaceDetailPage() {
  const { t } = useLingui();
  const { placeKey } = useParams({ strict: false }) as { placeKey: string };
  const search = useSearch({ strict: false }) as AtlasScopeSearch;
  const shell = useShell();
  const plus = usePlusCapability();
  const thumbs = useSignedThumbnails();
  const sentinel = useRef<HTMLDivElement | null>(null);

  const query = useInfiniteQuery({
    ...atlasPlaceDetailInfiniteQuery(placeKey, atlasFilters(search)),
    enabled: plus.isSupporter,
  });

  const place = query.data?.pages[0]?.place;
  const moments = useMemo(
    () => query.data?.pages.flatMap((page) => page.moments) ?? [],
    [query.data],
  );

  useEffect(() => {
    thumbs.ensure([
      place?.representative_media_id,
      ...moments.map((moment) => moment.representative_media_id),
    ]);
  }, [place, moments, thumbs.ensure]);

  // Infinite scroll.
  useEffect(() => {
    const node = sentinel.current;
    // After a failed page only the button tries again, or this would loop.
    if (!node || !query.hasNextPage || query.isFetchNextPageError) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting && !query.isFetchingNextPage) {
        void query.fetchNextPage();
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [
    query.hasNextPage,
    query.isFetchingNextPage,
    query.isFetchNextPageError,
    query.fetchNextPage,
  ]);

  const backLink = (
    <Link
      to="/atlas"
      search={{ tab: "places", ...search }}
      className="jv-atlas-link jv-atlas-detail__back"
    >
      <ArrowLeft aria-hidden="true" size={15} />
      <Trans>Places</Trans>
    </Link>
  );

  const frame = (body: React.ReactNode) => (
    <main className="jv-atlas jv-atlas-detail" aria-label={t`Place`}>
      <PageBar
        className="jv-page-bar--compact-only"
        leading={
          <IconButton label={t`Open navigation`} onClick={shell.openNavigation}>
            <Menu aria-hidden="true" size={19} />
          </IconButton>
        }
        title={
          <span className="jv-label jv-truncate">
            {place ? placeTitle(place) : t`Place`}
          </span>
        }
      />
      <div className="jv-atlas-detail__scroll">{body}</div>
    </main>
  );

  if (plus.loading) {
    return frame(<Skeleton height="2rem" width="12rem" />);
  }
  if (!plus.isSupporter) {
    return <AtlasLocked plus={plus} />;
  }

  if (query.isLoading) {
    return frame(
      <div className="jv-atlas-detail__loading" role="status">
        <Skeleton height="9rem" />
        <Skeleton height="1.5rem" width="14rem" />
        <Skeleton height="3rem" />
        <Skeleton height="3rem" />
      </div>,
    );
  }

  // A later page that fails leaves the loaded moments in place (see below).
  if (
    query.isError &&
    (!query.isFetchNextPageError ||
      isPlusLocked(query.error) ||
      isFilterTooBroad(query.error))
  ) {
    if (isPlusLocked(query.error)) {
      return frame(
        <StatusView
          icon={<MapPinned size={20} />}
          title={t`This place is unavailable`}
          description={t`The Plus license for this instance is inactive or could not be verified.`}
        />,
      );
    }
    if (isFilterTooBroad(query.error)) {
      return frame(
        <StatusView
          role="alert"
          icon={<Compass size={20} />}
          title={t`Too many moments to open this place`}
          description={t`Go back to Places and choose a journal or a shorter date range.`}
          action={
            <Link
              to="/atlas"
              search={{ tab: "places", ...search }}
              className="jv-atlas-link"
            >
              <Trans>Back to Places</Trans>
            </Link>
          }
        />,
      );
    }
    return frame(
      <StatusView
        icon={
          isNotFound(query.error) ? (
            <Compass size={20} />
          ) : (
            <TriangleAlert size={20} />
          )
        }
        role={isNotFound(query.error) ? undefined : "alert"}
        tone={isNotFound(query.error) ? "neutral" : "danger"}
        title={
          isNotFound(query.error)
            ? t`That place isn’t here`
            : t`This place could not be loaded`
        }
        description={
          isNotFound(query.error)
            ? t`It may have changed since this link was made, or the filters don’t match.`
            : t`Check your connection and try again.`
        }
        action={
          isNotFound(query.error) ? (
            <Link
              to="/atlas"
              search={{ tab: "places", ...search }}
              className="jv-atlas-link"
            >
              <Trans>Back to Places</Trans>
            </Link>
          ) : (
            <Button variant="secondary" onClick={() => query.refetch()}>
              <Trans>Try again</Trans>
            </Button>
          )
        }
      />,
    );
  }

  if (!place) return frame(null);

  const sub = isNamedPlace(place) ? placeSubtitle(place) : "";

  return frame(
    <>
      {backLink}
      <div className="jv-atlas-detail__map">
        <Suspense fallback={null}>
          <AtlasMiniMap
            lat={place.centroid_lat}
            lng={place.centroid_lng}
            label={t`Map of ${placeTitle(place)}`}
          />
        </Suspense>
      </div>

      <header className="jv-atlas-detail__head">
        <h1 className="jv-display">{placeTitle(place)}</h1>
        {sub && <p className="jv-atlas-detail__sub jv-body">{sub}</p>}
        <p className="jv-atlas-detail__meta jv-meta">
          {momentAndMediaCounts(
            place.moment_count,
            place.moments_with_media_count,
          )}
          {" · "}
          {formatDateRange(place.first_logged_date, place.last_logged_date)}
        </p>
      </header>

      <ul className="jv-atlas-detail__list">
        {moments.map((moment) => (
          <li key={moment.moment_id}>
            <Link
              to="/timeline/$momentId"
              params={{ momentId: moment.moment_id }}
              search={{ q: "" }}
              className="jv-atlas-detail__row"
            >
              {moment.media_item_count > 0 && (
                <AtlasThumb
                  url={thumbs.get(moment.representative_media_id)}
                  label={moment.title}
                  size="md"
                />
              )}
              <span className="jv-atlas-detail__row-body">
                <span className="jv-atlas-detail__when jv-meta">
                  {formatDayMedium(
                    moment.logged_at_utc,
                    moment.logged_timezone,
                  )}
                  {" · "}
                  {formatTimeOfDay(
                    moment.logged_at_utc,
                    moment.logged_timezone,
                  )}
                </span>
                {moment.title ? (
                  <span className="jv-atlas-detail__title jv-clamp-2">
                    {moment.title}
                  </span>
                ) : moment.lead ? (
                  <span className="jv-atlas-detail__lead jv-clamp-2">
                    {moment.lead}
                  </span>
                ) : (
                  <span className="jv-atlas-detail__lead jv-caption">
                    <Trans>No writing yet</Trans>
                  </span>
                )}
              </span>
            </Link>
          </li>
        ))}
      </ul>

      {query.hasNextPage && (
        <div ref={sentinel} className="jv-atlas-detail__more">
          {query.isFetchNextPageError && (
            <p role="alert">
              <Trans>The next moments could not be loaded.</Trans>
            </p>
          )}
          <Button
            variant="secondary"
            onClick={() => query.fetchNextPage()}
            disabled={query.isFetchingNextPage}
          >
            {query.isFetchingNextPage
              ? t`Loading…`
              : query.isFetchNextPageError
                ? t`Try again`
                : t`Load more`}
          </Button>
        </div>
      )}
    </>,
  );
}
