import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowUpRight, Compass, MapPinned, TriangleAlert } from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import type {
  AtlasPlace,
  AtlasUnnamedBucket,
} from "../../api/generated/types.gen";
import { atlasPlacesQuery } from "../../api/query/options";
import { StatusView } from "../../components/journiv/StatusView";
import { Button, buttonVariants } from "../../components/ui/button";
import { ButtonGroup } from "../../components/ui/button-group";
import { Skeleton } from "../../components/ui/skeleton";
import { cn } from "../../lib/utils";
import { AtlasFilterBar } from "./AtlasFilterBar";
import { AtlasThumb } from "./AtlasThumb";
import { isFilterTooBroad, isPlusLocked } from "./atlasErrors";
import {
  type AtlasScopeSearch,
  type AtlasSearch,
  atlasFilters,
  serializeCamera,
} from "./atlasSearch";
import { formatDateRange, momentCount, placeSubtitle } from "./placeFields";
import { useSignedThumbnails } from "./useSignedThumbnails";

type Sort = "count" | "recent" | "az";
const SORTS: Array<{ value: Sort; label: MessageDescriptor }> = [
  { value: "count", label: msg`Most` },
  { value: "recent", label: msg`Recent` },
  { value: "az", label: msg`A–Z` },
];

const NO_ROWS: never[] = [];

const AtlasPlacesMap = lazy(async () => ({
  default: (await import("./AtlasPlacesMap")).AtlasPlacesMap,
}));

function sortNamed(rows: AtlasPlace[], sort: Sort): AtlasPlace[] {
  const copy = [...rows];
  if (sort === "count") {
    copy.sort((a, b) => b.moment_count - a.moment_count);
  } else if (sort === "recent") {
    copy.sort((a, b) => b.last_logged_date.localeCompare(a.last_logged_date));
  } else {
    copy.sort((a, b) => a.label.localeCompare(b.label));
  }
  return copy;
}

function sortBuckets(
  rows: AtlasUnnamedBucket[],
  sort: Sort,
): AtlasUnnamedBucket[] {
  const copy = [...rows];
  if (sort === "count") {
    copy.sort((a, b) => b.moment_count - a.moment_count);
  } else if (sort === "recent") {
    copy.sort((a, b) => b.last_logged_date.localeCompare(a.last_logged_date));
  } else {
    copy.sort((a, b) => a.approx_label.localeCompare(b.approx_label));
  }
  return copy;
}

/** Atlas → Places. A `list │ map` split: the places you return to, aggregated
 *  from your Moments' locations, cross-highlighted with a live map of their
 *  centroids. Opening a row (or a marker) pushes to the Place detail;
 *  "Show on map" jumps to the Map tab centred there. */
export function AtlasPlacesView({ search }: { search: AtlasSearch }) {
  const { t } = useLingui();
  const navigate = useNavigate({ from: "/atlas" });
  const filters = atlasFilters(search);
  const places = useQuery(atlasPlacesQuery(filters));
  const thumbs = useSignedThumbnails();
  const [sort, setSort] = useState<Sort>("count");
  const [activeKey, setActiveKey] = useState<string | null>(null);

  const named = useMemo(
    () => sortNamed(places.data?.named ?? NO_ROWS, sort),
    [places.data, sort],
  );
  const unnamed = useMemo(
    () => sortBuckets(places.data?.unnamed ?? NO_ROWS, sort),
    [places.data, sort],
  );
  const filtered = Boolean(search.journal || search.from || search.to);
  const hasPlaces = named.length > 0 || unnamed.length > 0;

  useEffect(() => {
    thumbs.ensure(
      [...named, ...unnamed].map((row) => row.representative_media_id),
    );
  }, [named, unnamed, thumbs.ensure]);

  // Hovering a marker on the right reveals its row on the left. Only from the
  // map: hovering a half-visible row must not scroll the list under the pointer.
  const hoverMarker = useCallback((key: string | null) => {
    setActiveKey(key);
    if (!key) return;
    document
      .querySelector(`[data-place-key="${CSS.escape(key)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, []);

  const scope: AtlasScopeSearch = {
    journal: search.journal,
    from: search.from,
    to: search.to,
  };

  const openPlace = (placeKey: string) =>
    navigate({
      to: "/atlas/places/$placeKey",
      params: { placeKey },
      search: scope,
    });

  const showOnMapSearch = (lat: number, lng: number) => ({
    tab: "map" as const,
    ...scope,
    c: serializeCamera({ center: { lat, lng }, zoom: 14 }),
  });

  const renderRow = (
    key: string,
    label: string,
    sub: string | null,
    metaText: string,
    thumbUrl: string | undefined,
    centroid: { lat: number; lng: number },
  ) => (
    <li
      key={key}
      data-place-key={key}
      className={cn("jv-atlas-place-row", key === activeKey && "is-active")}
      onMouseEnter={() => setActiveKey(key)}
      onMouseLeave={() => setActiveKey(null)}
    >
      <Link
        to="/atlas/places/$placeKey"
        params={{ placeKey: key }}
        search={scope}
        className="jv-atlas-place-row__main"
        onFocus={() => setActiveKey(key)}
        onBlur={() => setActiveKey(null)}
      >
        <AtlasThumb url={thumbUrl} label={label} size="lg" />
        <span className="jv-atlas-place-row__body">
          <span className="jv-atlas-place-row__title jv-truncate">{label}</span>
          {sub && (
            <span className="jv-atlas-place-row__sub jv-caption jv-truncate">
              {sub}
            </span>
          )}
          <span className="jv-atlas-place-row__meta jv-meta">
            <span className="jv-truncate">{metaText}</span>
          </span>
        </span>
      </Link>
      <Link
        to="/atlas"
        search={showOnMapSearch(centroid.lat, centroid.lng)}
        replace
        className="jv-atlas-place-row__tomap"
        aria-label={t`Show ${label} on the map`}
      >
        <ArrowUpRight aria-hidden="true" size={15} />
      </Link>
    </li>
  );

  return (
    <div className="jv-atlas__places">
      <div className="jv-atlas__places-controls">
        <AtlasFilterBar search={search} className="jv-atlas__places-filter" />
        <ButtonGroup
          className="jv-atlas__places-sort"
          aria-label={t`Sort places`}
        >
          {SORTS.map((option) => (
            <button
              key={option.value}
              type="button"
              data-slot="button"
              className={buttonVariants({ variant: "outline", size: "sm" })}
              aria-pressed={sort === option.value}
              onClick={() => setSort(option.value)}
            >
              {t(option.label)}
            </button>
          ))}
        </ButtonGroup>
      </div>

      <div className="jv-atlas__places-split">
        <div className="jv-atlas__places-list-pane">
          {places.isLoading && (
            <ul
              className="jv-atlas-places__list"
              role="status"
              aria-label={t`Loading`}
            >
              {["a", "b", "c", "d", "e"].map((k) => (
                <li className="jv-atlas-place-row" key={k}>
                  <div className="jv-atlas-place-row__main">
                    <Skeleton height="3.5rem" width="3.5rem" />
                    <div className="jv-atlas-place-row__body">
                      <Skeleton height="0.95rem" width="55%" />
                      <Skeleton height="0.8rem" width="75%" />
                      <Skeleton height="0.8rem" width="40%" />
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {places.isError &&
            (isPlusLocked(places.error) ? (
              <StatusView
                icon={<MapPinned size={20} />}
                title={t`Places is unavailable`}
                description={t`The Plus license for this instance is inactive or could not be verified.`}
              />
            ) : isFilterTooBroad(places.error) ? (
              <StatusView
                role="alert"
                icon={<Compass size={20} />}
                title={t`Too many places to list at once`}
                description={t`Choose a journal or a shorter date range above to narrow it down.`}
              />
            ) : (
              <StatusView
                role="alert"
                tone="danger"
                icon={<TriangleAlert size={20} />}
                title={t`Places could not be loaded`}
                description={t`Check your connection and try again.`}
                action={
                  <Button variant="secondary" onClick={() => places.refetch()}>
                    <Trans>Try again</Trans>
                  </Button>
                }
              />
            ))}

          {places.isSuccess && !hasPlaces && (
            <StatusView
              icon={<Compass size={20} />}
              title={filtered ? t`No places match` : t`No places yet`}
              description={
                filtered
                  ? t`Choose another journal or date range above.`
                  : t`Add a location to a moment from the editor, and the places you return to are listed here.`
              }
            />
          )}

          {named.length > 0 && (
            <ul className="jv-atlas-places__list">
              {named.map((place) =>
                renderRow(
                  place.key,
                  place.label,
                  placeSubtitle(place),
                  `${momentCount(place.moment_count)} · ${formatDateRange(
                    place.first_logged_date,
                    place.last_logged_date,
                  )}`,
                  thumbs.get(place.representative_media_id),
                  { lat: place.centroid_lat, lng: place.centroid_lng },
                ),
              )}
            </ul>
          )}

          {unnamed.length > 0 && (
            <section
              className="jv-atlas-places__unnamed"
              aria-label={t`Unnamed locations`}
            >
              <h2 className="jv-section-title">
                <Trans>Unnamed locations</Trans>
              </h2>
              <ul className="jv-atlas-places__list">
                {unnamed.map((bucket) =>
                  renderRow(
                    bucket.key,
                    bucket.approx_label,
                    null,
                    `${momentCount(bucket.moment_count)} · ${formatDateRange(
                      bucket.first_logged_date,
                      bucket.last_logged_date,
                    )}`,
                    thumbs.get(bucket.representative_media_id),
                    {
                      lat: bucket.centroid_lat,
                      lng: bucket.centroid_lng,
                    },
                  ),
                )}
              </ul>
            </section>
          )}
        </div>

        <div className="jv-atlas__places-map-pane">
          {places.isLoading || hasPlaces ? (
            <Suspense fallback={null}>
              <AtlasPlacesMap
                named={named}
                unnamed={unnamed}
                filterKey={JSON.stringify(filters)}
                getThumb={thumbs.get}
                activeKey={activeKey}
                onHoverKey={hoverMarker}
                onOpenKey={openPlace}
              />
            </Suspense>
          ) : (
            <div className="jv-atlas__places-map-blank" aria-hidden="true" />
          )}
        </div>
      </div>
    </div>
  );
}
