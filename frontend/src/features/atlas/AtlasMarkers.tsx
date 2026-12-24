import { i18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import type { Point } from "geojson";
import * as maplibregl from "maplibre-gl";
import { type RefObject, useEffect, useRef } from "react";
import type { AtlasPoint } from "../../api/generated/types.gen";
import { formatNumber } from "../../app/i18n/i18n";
import { useMapGL } from "../../components/ui/map";
import { formatDayMedium } from "../../lib/datetime";
import { mediaBackgroundImage } from "../../lib/mediaUrl";
import { clusterClick, USER_MOVE } from "./clusterClick";
import {
  type AtlasPointProperties,
  boundsOfPoints,
  coverMediaId,
  pointsToFeatureCollection,
} from "./pointsToGeoJson";

const SOURCE_ID = "atlas-points";
/** A zero-size, fully transparent layer bound to the source. MapLibre only
 *  builds (and keeps loaded) the tiles of a source that a layer consumes, and
 *  the HTML markers below are reconciled from `querySourceFeatures` — without a
 *  consumer layer that query is always empty and no marker ever appears. */
const ANCHOR_LAYER_ID = "atlas-points-anchor";
/** The map's deepest zoom. Clustering has to reach this far: moments logged at
 *  exactly the same spot never separate, and past the last clustered zoom they
 *  would pile up as pins of which only the top one can be clicked. */
export const ATLAS_MAX_ZOOM = 19;

function featureToPoint(
  props: AtlasPointProperties,
  lng: number,
  lat: number,
): AtlasPoint {
  return {
    moment_id: props.moment_id,
    lat,
    lng,
    logged_at_utc: props.logged_at_utc,
    logged_timezone: props.logged_timezone,
    media_item_count: Number(props.media_item_count) || 0,
    representative_media_id: props.representative_media_id || null,
    label: props.label || null,
    journal_id: props.journal_id || null,
  };
}

function paintCluster(el: HTMLElement, count: number, cover: unknown) {
  const label = el.firstElementChild;
  if (label) {
    label.textContent =
      count > 999 ? `${Math.round(count / 1000)}k` : String(count);
  }
  el.dataset.mediaId = coverMediaId(cover) ?? "";
  el.style.setProperty(
    "--size",
    `${Math.min(36 + Math.log10(Math.max(count, 1)) * 18, 76)}px`,
  );
  el.setAttribute(
    "aria-label",
    plural(count, {
      one: `${formatNumber(count)} moment`,
      other: `${formatNumber(count)} moments`,
    }),
  );
}

function clusterElement(): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "jv-map-cluster";
  const count = document.createElement("span");
  count.className = "jv-map-cluster__count";
  el.append(count);
  return el;
}

function pointElement(point: AtlasPoint): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "jv-map-pin";
  if (point.media_item_count > 0) {
    el.classList.add("jv-map-pin--media");
    if (point.representative_media_id) {
      el.dataset.mediaId = point.representative_media_id;
    }
  }
  const when = formatDayMedium(point.logged_at_utc, point.logged_timezone);
  el.setAttribute(
    "aria-label",
    point.label
      ? i18n._(msg`${point.label}, ${when}`)
      : i18n._(msg`Moment, ${when}`),
  );
  return el;
}

function paintSelected(el: HTMLElement, selected: boolean) {
  el.classList.toggle("is-selected", selected);
  if (selected) el.setAttribute("aria-current", "true");
  else el.removeAttribute("aria-current");
}

/** Paint a pin or cluster with its signed thumbnail, or leave it plain. */
function paintThumb(
  el: HTMLElement,
  getThumb: (id: string | null | undefined) => string | undefined,
) {
  const url = getThumb(el.dataset.mediaId);
  el.style.backgroundImage = url ? mediaBackgroundImage(url) : "";
  el.classList.toggle("has-photo", Boolean(url));
}

/**
 * Renders the clustered located Moments as HTML markers driven by a MapLibre
 * `cluster: true` GeoJSON source. HTML markers (rather than GL circle/symbol
 * layers) keep the marker chrome on the design tokens and app font, and the
 * count text tabular — Supercluster only ever yields a viewport-bounded handful
 * of clusters, so the DOM cost is small.
 *
 * Must be a child of `MapGL` — it reads the live map from context.
 */
export function AtlasMarkers({
  points,
  selectedMomentId,
  shouldFitBounds,
  filterKey,
  restoredFilter,
  reducedMotion,
  onPeek,
  getThumb,
  onVisibleMedia,
}: {
  points: AtlasPoint[];
  selectedMomentId?: string;
  /** Fit the map to all points once, when the URL carried no camera. */
  shouldFitBounds: boolean;
  /** Identifies the active filters. When they change and none of the matching
   *  moments are in view, the map moves to them. */
  filterKey: string;
  /** The filters whose camera Back or Forward restored; they are not fitted. */
  restoredFilter: RefObject<string | null>;
  reducedMotion: boolean;
  onPeek: (points: AtlasPoint[]) => void;
  /** Signed thumbnail URL for a media id, when available. */
  getThumb: (id: string | null | undefined) => string | undefined;
  /** Media ids of the markers on screen, so only those get signed. */
  onVisibleMedia: (ids: string[]) => void;
}) {
  const map = useMapGL();
  const markers = useRef(new Map<string, maplibregl.Marker>());
  const fittedFilter = useRef<string | null>(null);
  /** What each pin was drawn from, to notice an edited moment. */
  const drawn = useRef(new Map<string, string>());
  const filterKeyRef = useRef(filterKey);
  filterKeyRef.current = filterKey;
  const pointsRef = useRef(points);
  pointsRef.current = points;
  const selectedRef = useRef(selectedMomentId);
  selectedRef.current = selectedMomentId;
  const onPeekRef = useRef(onPeek);
  onPeekRef.current = onPeek;
  const motionRef = useRef(reducedMotion);
  motionRef.current = reducedMotion;
  const shouldFitRef = useRef(shouldFitBounds);
  shouldFitRef.current = shouldFitBounds;
  const getThumbRef = useRef(getThumb);
  getThumbRef.current = getThumb;
  const onVisibleMediaRef = useRef(onVisibleMedia);
  onVisibleMediaRef.current = onVisibleMedia;

  // Add the source + wire refresh once the map exists. Re-runs after a
  // `style.load` (theme swap) rebuild the source.
  useEffect(() => {
    if (!map) return;
    let disposed = false;

    const ensureSource = () => {
      if (!map.getSource(SOURCE_ID)) {
        map.addSource(SOURCE_ID, {
          type: "geojson",
          data: pointsToFeatureCollection(pointsRef.current),
          cluster: true,
          clusterRadius: 60,
          // The newest photo of the group (see `coverOf`).
          clusterProperties: {
            cover: [
              [
                "case",
                [">", ["accumulated"], ["get", "cover"]],
                ["accumulated"],
                ["get", "cover"],
              ],
              ["get", "cover"],
            ],
          },
          clusterMaxZoom: ATLAS_MAX_ZOOM,
          maxzoom: ATLAS_MAX_ZOOM + 1,
        });
      }
      if (!map.getLayer(ANCHOR_LAYER_ID)) {
        map.addLayer({
          id: ANCHOR_LAYER_ID,
          type: "circle",
          source: SOURCE_ID,
          paint: { "circle-radius": 0, "circle-opacity": 0 },
        });
      }
    };

    const expandOrPeek = (clusterId: number) => {
      const source = map.getSource(SOURCE_ID) as
        | maplibregl.GeoJSONSource
        | undefined;
      if (!source) return;
      // The answers come later; by then the filters may have changed.
      const scope = filterKeyRef.current;
      const stale = () => disposed || filterKeyRef.current !== scope;
      source
        .getClusterExpansionZoom(clusterId)
        .then((zoom) => {
          if (stale()) return;
          const current = map.getZoom();
          const leaves = () =>
            source
              .getClusterLeaves(clusterId, pointsRef.current.length, 0)
              .then((features) => {
                if (stale()) return;
                onPeekRef.current(
                  features
                    .map((f) => {
                      const [lng, lat] = (f.geometry as Point).coordinates;
                      return featureToPoint(
                        f.properties as AtlasPointProperties,
                        lng,
                        lat,
                      );
                    })
                    // Supercluster returns them in tree order.
                    .sort((a, b) =>
                      b.logged_at_utc.localeCompare(a.logged_at_utc),
                    ),
                );
              })
              .catch(() => undefined);
          const target = clusterClick(zoom, current, ATLAS_MAX_ZOOM);
          if (target === "list") {
            void leaves();
            return;
          }
          const center = (() => {
            const el = markers.current.get(`c:${clusterId}`);
            return el?.getLngLat();
          })();
          const camera = {
            zoom: target,
            ...(center ? { center } : {}),
          };
          if (motionRef.current) map.jumpTo(camera, USER_MOVE);
          else map.easeTo({ ...camera, duration: 500 }, USER_MOVE);
        })
        .catch(() => undefined);
    };

    const refresh = () => {
      if (disposed || !map.getSource(SOURCE_ID)) return;
      if (!map.isSourceLoaded(SOURCE_ID)) return;
      const features = map.querySourceFeatures(SOURCE_ID);
      const seen = new Set<string>();
      const visibleMedia: string[] = [];
      const clusterSpots: Array<[number, number]> = [];
      // Degrees of longitude in two pixels.
      const overlap = 720 / (512 * 2 ** map.getZoom());
      for (const feature of features) {
        const geom = feature.geometry as Point;
        if (geom?.type !== "Point") continue;
        const props = feature.properties as Record<string, unknown>;
        const isCluster = Boolean(props.cluster);
        const key = isCluster
          ? `c:${props.cluster_id}`
          : `p:${props.moment_id}`;
        if (seen.has(key)) continue;
        if (isCluster) {
          // Near the 180° meridian MapLibre also returns a world copy of a
          // cluster under an id of its own. Real clusters never overlap.
          const [lng, lat] = geom.coordinates;
          const isCopy = clusterSpots.some(([otherLng, otherLat]) => {
            const apart = Math.abs(lng - otherLng) % 360;
            return (
              Math.min(apart, 360 - apart) < overlap &&
              Math.abs(lat - otherLat) < overlap
            );
          });
          if (isCopy) continue;
          clusterSpots.push([lng, lat]);
        }
        seen.add(key);

        let marker = markers.current.get(key);
        const look = isCluster ? "" : JSON.stringify(props);
        if (marker && drawn.current.get(key) !== look) {
          marker.remove();
          marker = undefined;
        }
        if (!marker) {
          if (isCluster) {
            const el = clusterElement();
            const clusterId = Number(props.cluster_id);
            el.addEventListener("click", () => expandOrPeek(clusterId));
            marker = new maplibregl.Marker({ element: el }).setLngLat(
              geom.coordinates as [number, number],
            );
          } else {
            const point = featureToPoint(
              props as unknown as AtlasPointProperties,
              geom.coordinates[0],
              geom.coordinates[1],
            );
            const el = pointElement(point);
            el.addEventListener("click", () => onPeekRef.current([point]));
            marker = new maplibregl.Marker({ element: el }).setLngLat(
              geom.coordinates as [number, number],
            );
          }
          marker.addTo(map);
          markers.current.set(key, marker);
          drawn.current.set(key, look);
        } else {
          // Cluster ids are reused when the filters change the point set, so a
          // known id can be a different cluster in a different place.
          marker.setLngLat(geom.coordinates as [number, number]);
        }

        const el = marker.getElement();
        if (isCluster) {
          paintCluster(el, Number(props.point_count) || 0, props.cover);
        } else {
          paintSelected(el, props.moment_id === selectedRef.current);
        }
        if (el.dataset.mediaId) visibleMedia.push(el.dataset.mediaId);
        paintThumb(el, getThumbRef.current);
      }
      for (const [key, marker] of markers.current) {
        if (!seen.has(key)) {
          marker.remove();
          markers.current.delete(key);
          drawn.current.delete(key);
        }
      }
      onVisibleMediaRef.current(visibleMedia);
    };

    const onSourceData = (event: maplibregl.MapSourceDataEvent) => {
      if (event.sourceId === SOURCE_ID && event.isSourceLoaded) refresh();
    };

    ensureSource();
    map.on("moveend", refresh);
    map.on("sourcedata", onSourceData);
    // While a zoom settles, the query still returns the previous zoom's
    // clusters. `idle` is when they are gone, so this pass removes their markers.
    map.on("idle", refresh);
    map.on("style.load", ensureSource);
    refresh();

    return () => {
      disposed = true;
      map.off("moveend", refresh);
      map.off("sourcedata", onSourceData);
      map.off("idle", refresh);
      map.off("style.load", ensureSource);
      for (const marker of markers.current.values()) marker.remove();
      markers.current.clear();
      drawn.current.clear();
    };
  }, [map]);

  // Push new data into the source when the filtered point set changes.
  useEffect(() => {
    if (!map) return;
    const source = map.getSource(SOURCE_ID) as
      | maplibregl.GeoJSONSource
      | undefined;
    source?.setData(pointsToFeatureCollection(points));

    if (points.length === 0 || fittedFilter.current === filterKey) return;
    const first = fittedFilter.current === null;
    fittedFilter.current = filterKey;
    const bounds = boundsOfPoints(points);
    if (!bounds || restoredFilter.current === filterKey) return;
    const view = map.getBounds();
    const inView = () =>
      points.some((p) =>
        // The view can run past 180° when the map shows two worlds.
        [0, 360, -360].some((turn) => view.contains([p.lng + turn, p.lat])),
      );
    if (first ? shouldFitRef.current : !inView()) {
      map.fitBounds(bounds, {
        padding: 56,
        maxZoom: 14,
        animate: !motionRef.current,
      });
    }
  }, [map, points, filterKey, restoredFilter]);

  // Keep the selected marker's class in sync when `sel` changes without a move.
  useEffect(() => {
    for (const [key, marker] of markers.current) {
      if (!key.startsWith("p:")) continue;
      paintSelected(marker.getElement(), key === `p:${selectedMomentId}`);
    }
  }, [selectedMomentId]);

  // Re-paint the markers as their signed thumbnails arrive.
  useEffect(() => {
    for (const marker of markers.current.values()) {
      paintThumb(marker.getElement(), getThumb);
    }
  }, [getThumb]);

  return null;
}
