import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { MapPinned, TriangleAlert, X } from "lucide-react";
import type { Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import type { AtlasPoint } from "../../api/generated/types.gen";
import { atlasPointsQuery } from "../../api/query/options";
import { formatNumber } from "../../app/i18n/i18n";
import { StatusView } from "../../components/journiv/StatusView";
import { Button } from "../../components/ui/button";
import { IconButton } from "../../components/ui/icon-button";
import { MapGL } from "../../components/ui/map";
import { usePrefersReducedMotion } from "../../lib/usePrefersReducedMotion";
import { AtlasFilterBar } from "./AtlasFilterBar";
import { AtlasMapSkeleton } from "./AtlasMapSkeleton";
import { ATLAS_MAX_ZOOM, AtlasMarkers } from "./AtlasMarkers";
import { AtlasPeek } from "./AtlasPeek";
import { AtlasReaderPanel } from "./AtlasReaderPanel";
import { isPlusLocked } from "./atlasErrors";
import {
  type AtlasSearch,
  atlasFilters,
  parseCamera,
  serializeCamera,
  validateAtlasSearch,
} from "./atlasSearch";
import { isUserMove } from "./clusterClick";
import { useAtlasBasemap } from "./mapStyle";
import { isNativeApp } from "../../platform/env";
import { useSignedThumbnails } from "./useSignedThumbnails";

const NO_POINTS: AtlasPoint[] = [];

/** The interactive Map tab. Lazily imported by `AtlasPage`, so `maplibre-gl`
 *  stays out of the main bundle and out of tests that never open the map. */
export function AtlasMap({
  search,
  active = true,
}: {
  search: AtlasSearch;
  /** False while the Places tab is shown: `AtlasPage` keeps this map mounted
   *  but hidden, with the search it last showed. */
  active?: boolean;
}) {
  const { t } = useLingui();
  const navigate = useNavigate({ from: "/atlas" });
  const router = useRouter();
  const filters = atlasFilters(search);
  const filterKey = JSON.stringify(filters);
  const points = useQuery(atlasPointsQuery(filters));
  const { styleUrl, onStyleLoad, mapRef } = useAtlasBasemap();
  const reducedMotion = usePrefersReducedMotion();
  const camera = parseCamera(search.c);
  const thumbs = useSignedThumbnails();

  // The peek list's context set — the moments at one spot — set only for a
  // cluster of 2+. A lone pin skips the list and opens the reader directly.
  const [peek, setPeek] = useState<AtlasPoint[] | null>(null);
  const [tileTrouble, setTileTrouble] = useState(false);
  const [noBasemap, setNoBasemap] = useState(false);
  const [hideTruncated, setHideTruncated] = useState(false);
  const troubleTimer = useRef<number | undefined>(undefined);

  const data = points.data?.points;
  // `?sel=` drives the reading panel directly (a deep link opens it with no
  // list context). Siblings for the ‹ › stepper come from an open peek.
  const selectedId = search.sel ?? null;
  const readerSiblings = peek?.some((point) => point.moment_id === selectedId)
    ? peek
    : [];

  useEffect(() => () => window.clearTimeout(troubleTimer.current), []);

  // The list belongs to the filters it was opened under.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `filterKey` is the trigger, not an input.
  useEffect(() => setPeek(null), [filterKey]);

  // The filters whose camera Back or Forward restored, so that the markers do
  // not fit the map to them.
  const restoredFilter = useRef<string | null>(null);

  // Back and Forward restore the URL's camera. Only those: following every
  // change of `c` would pull the map back to a position written mid-gesture.
  useEffect(
    () =>
      router.history.subscribe(({ location, action }) => {
        if (location.pathname !== "/atlas") return;
        const next = validateAtlasSearch(
          router.options.parseSearch(location.search),
        );
        const nextFilter = JSON.stringify(atlasFilters(next));
        if (action.type === "PUSH" || action.type === "REPLACE") {
          if (restoredFilter.current !== nextFilter)
            restoredFilter.current = null;
          return;
        }
        const target = parseCamera(next.c);
        restoredFilter.current = target ? nextFilter : null;
        if (target) {
          mapRef.current?.jumpTo({
            center: [target.lng, target.lat],
            zoom: target.zoom,
          });
        }
      }),
    [router, mapRef],
  );

  // Coming back from Places: a "Show on the map" link brings its own camera
  // (a REPLACE, which the listener above ignores), and the kept map was built
  // with an older one. Apply the URL's camera on the way in; it is the map's
  // own last camera after a plain tab switch, so nothing moves then.
  const wasActive = useRef(active);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the switch to active applies the camera, not later `c` writes from gestures.
  useEffect(() => {
    const was = wasActive.current;
    wasActive.current = active;
    if (!active || was) return;
    const target = parseCamera(search.c);
    if (target) {
      mapRef.current?.jumpTo({
        center: [target.lng, target.lat],
        zoom: target.zoom,
      });
    }
  }, [active]);

  // A single co-located Moment skips the list and reads straight away (a real
  // history entry, so Back closes the panel); a cluster of 2+ opens the list.
  const openPeek = (selected: AtlasPoint[]) => {
    if (selected.length === 1) {
      setPeek(selected);
      navigate({
        search: (prev) => ({ ...prev, sel: selected[0].moment_id }),
        replace: false,
      });
      return;
    }
    setPeek(selected);
    navigate({
      search: (prev) => ({ ...prev, sel: undefined }),
      replace: true,
    });
  };

  /** Open the reading panel for one Moment. `push` (a list-row pick) leaves a
   *  history entry so Back returns to the list; a sibling step replaces it. */
  const openReader = (momentId: string, push: boolean) => {
    navigate({
      search: (prev) => ({ ...prev, sel: momentId }),
      replace: !push,
    });
  };

  /** Dismiss the reader: back to a multi-item peek list if one is open, else
   *  the bare map. A lone-pin peek has no list to return to, so drop it. */
  const closeReader = () => {
    if ((peek?.length ?? 0) <= 1) setPeek(null);
    navigate({
      search: (prev) => ({ ...prev, sel: undefined }),
      replace: true,
    });
  };

  const closePeek = () => {
    setPeek(null);
    if (search.sel) {
      navigate({
        search: (prev) => ({ ...prev, sel: undefined }),
        replace: true,
      });
    }
  };

  const writeCamera = (map: MapLibreMap, event: unknown) => {
    // Only persist a camera the user set: a gesture, or a cluster click's zoom
    // (`USER_MOVE`). Programmatic moves such as the first-load `fitBounds` are
    // not written; that would race the fit and pin the map to its default view.
    if (!isUserMove(event)) return;
    navigate({
      search: (prev) => ({
        ...prev,
        c: serializeCamera({ center: map.getCenter(), zoom: map.getZoom() }),
      }),
      replace: true,
    });
  };

  const flagTileTrouble = () => {
    setTileTrouble(true);
    window.clearTimeout(troubleTimer.current);
    troubleTimer.current = window.setTimeout(() => setTileTrouble(false), 8000);
  };

  if (points.isError) {
    return (
      <div className="jv-atlas__map">
        <div className="jv-atlas__status">
          {isPlusLocked(points.error) ? (
            <StatusView
              icon={<MapPinned size={20} />}
              title={t`Map is unavailable`}
              description={t`The Plus license for this instance is inactive or could not be verified.`}
            />
          ) : (
            <StatusView
              role="alert"
              tone="danger"
              icon={<TriangleAlert size={20} />}
              title={t`The map could not be loaded`}
              description={t`Check your connection and try again.`}
              action={
                <Button variant="secondary" onClick={() => points.refetch()}>
                  <Trans>Try again</Trans>
                </Button>
              }
            />
          )}
        </div>
      </div>
    );
  }

  const empty = points.isSuccess && (data?.length ?? 0) === 0;
  const filtered = Boolean(search.journal || search.from || search.to);

  return (
    <>
      <div className="jv-atlas__map">
        <div className="jv-atlas__overlay">
          <AtlasFilterBar search={search} className="jv-atlas__filter" />
        </div>

        {(!empty || filtered) && (
          <MapGL
            style={styleUrl}
            label={t`Map of your located moments`}
            initialCenter={camera ? [camera.lng, camera.lat] : undefined}
            initialZoom={camera?.zoom}
            onMoveEnd={writeCamera}
            onStyleLoad={onStyleLoad}
            onError={flagTileTrouble}
            onStyleError={() => setNoBasemap(true)}
            maxZoom={ATLAS_MAX_ZOOM}
            unsupported={
              <div className="jv-atlas__status">
                <StatusView
                  icon={<MapPinned size={20} />}
                  title={
                    isNativeApp()
                      ? t`This device can’t draw the map`
                      : t`This browser can’t draw the map`
                  }
                  description={t`The map needs WebGL, which is turned off or not supported here. Places still works.`}
                />
              </div>
            }
            className="jv-atlas__gl"
          >
            <AtlasMarkers
              points={data ?? NO_POINTS}
              selectedMomentId={selectedId ?? undefined}
              shouldFitBounds={!camera}
              filterKey={filterKey}
              restoredFilter={restoredFilter}
              reducedMotion={reducedMotion}
              onPeek={openPeek}
              getThumb={thumbs.get}
              onVisibleMedia={thumbs.ensure}
            />
          </MapGL>
        )}

        {points.isLoading && <AtlasMapSkeleton />}

        {empty && (
          <div className="jv-atlas__status">
            <StatusView
              icon={<MapPinned size={20} />}
              title={filtered ? t`No moments match` : t`No located moments yet`}
              description={
                filtered
                  ? t`Choose another journal or date range above.`
                  : t`Moments show up here once they have a location. Add one from the editor's location field, and it appears on the map.`
              }
            />
          </div>
        )}

        {noBasemap ? (
          <div className="jv-atlas__toast" role="status">
            <span>
              <Trans>
                The map background couldn’t be loaded. Your moments are still
                shown.
              </Trans>
            </span>
            <IconButton
              label={t`Dismiss`}
              variant="ghost"
              onClick={() => setNoBasemap(false)}
            >
              <X aria-hidden="true" size={15} />
            </IconButton>
          </div>
        ) : points.data?.truncated && !hideTruncated ? (
          <div className="jv-atlas__toast" role="status">
            <span>
              <Trans>
                Showing your newest {formatNumber(data?.length ?? 0)} moments.
                Choose a journal or date range to see older ones.
              </Trans>
            </span>
            <IconButton
              label={t`Dismiss`}
              variant="ghost"
              onClick={() => setHideTruncated(true)}
            >
              <X aria-hidden="true" size={15} />
            </IconButton>
          </div>
        ) : tileTrouble ? (
          <div className="jv-atlas__toast" role="status">
            <span>
              <Trans>Some map tiles didn’t load.</Trans>
            </span>
            <IconButton
              label={t`Dismiss`}
              variant="ghost"
              onClick={() => setTileTrouble(false)}
            >
              <X aria-hidden="true" size={15} />
            </IconButton>
          </div>
        ) : null}

        <AtlasPeek
          open={peek !== null && !selectedId}
          onOpenChange={(next) => !next && closePeek()}
          points={peek ?? []}
          getThumb={thumbs.get}
          onVisibleMedia={thumbs.ensure}
          onSelect={(momentId) => openReader(momentId, true)}
          title={
            peek &&
            peek.length > 1 &&
            peek.every((p) => p.label === peek[0].label)
              ? (peek[0].label ?? undefined)
              : undefined
          }
        />
      </div>

      {/* Not while hidden: the panel listens for keys on the whole page. */}
      {active && selectedId && (
        <AtlasReaderPanel
          key={selectedId}
          momentId={selectedId}
          siblings={readerSiblings}
          onBack={closeReader}
          onSelectSibling={(momentId) => openReader(momentId, false)}
        />
      )}
    </>
  );
}
