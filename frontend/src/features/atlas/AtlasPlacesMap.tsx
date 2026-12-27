import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { MapPinned } from "lucide-react";
import * as maplibregl from "maplibre-gl";
import { useEffect, useRef } from "react";
import type {
  AtlasPlace,
  AtlasUnnamedBucket,
} from "../../api/generated/types.gen";
import { formatNumber } from "../../app/i18n/i18n";
import { StatusView } from "../../components/journiv/StatusView";
import { MapGL, useMapGL } from "../../components/ui/map";
import { useAtlasBasemap } from "./mapStyle";
import { isNativeApp } from "../../platform/env";
import { mediaBackgroundImage } from "../../lib/mediaUrl";

type GetThumb = (id: string | null | undefined) => string | undefined;

const finite = (lat: number, lng: number) =>
  Number.isFinite(lat) &&
  Number.isFinite(lng) &&
  lat >= -90 &&
  lat <= 90 &&
  lng >= -180 &&
  lng <= 180;

/** `[[w, s], [e, n]]` over every place centroid, or `null`. */
function placesBounds(
  named: AtlasPlace[],
  unnamed: AtlasUnnamedBucket[],
): [[number, number], [number, number]] | null {
  const pts = [...named, ...unnamed]
    .map((p) => [p.centroid_lng, p.centroid_lat] as [number, number])
    .filter(([lng, lat]) => finite(lat, lng));
  if (pts.length === 0) return null;
  let [w, s] = pts[0];
  let [e, n] = pts[0];
  for (const [lng, lat] of pts) {
    if (lng < w) w = lng;
    if (lng > e) e = lng;
    if (lat < s) s = lat;
    if (lat > n) n = lat;
  }
  return [
    [w, s],
    [e, n],
  ];
}

/** Draw a marker from its current data: a photo tile, or a count. */
function paint(
  el: HTMLElement,
  fuzzy: boolean,
  count: number,
  thumbUrl: string | undefined,
  label: string,
) {
  const photo = fuzzy ? undefined : thumbUrl;
  el.classList.toggle("jv-place-marker--fuzzy", fuzzy);
  el.classList.toggle("has-photo", Boolean(photo));
  el.style.backgroundImage = photo ? mediaBackgroundImage(photo) : "";
  el.textContent = photo ? "" : count > 99 ? "99+" : String(count);
  el.setAttribute(
    "aria-label",
    plural(count, {
      one: `${label} — ${formatNumber(count)} moment`,
      other: `${label} — ${formatNumber(count)} moments`,
    }),
  );
}

/**
 * Renders every place centroid as an HTML marker on a shared `MapGL`, and keeps
 * the Places list and this map cross-highlighted: `activeKey` (from a list-row
 * hover/focus) rings the matching marker; a marker hover calls
 * `onHoverKey`, a marker click `onOpenKey`. Named places show a photo tile or a
 * count circle; unnamed proximity buckets are dashed rings.
 * Must be a child of `MapGL` (reads the live map from context).
 */
function PlacesMarkers({
  named,
  unnamed,
  filterKey,
  getThumb,
  activeKey,
  onHoverKey,
  onOpenKey,
}: {
  named: AtlasPlace[];
  unnamed: AtlasUnnamedBucket[];
  /** Identifies the active filters. */
  filterKey: string;
  getThumb: GetThumb;
  activeKey: string | null;
  onHoverKey: (key: string | null) => void;
  onOpenKey: (key: string) => void;
}) {
  const map = useMapGL();
  // The markers' labels are written into the DOM, so repaint on a language
  // change too, not only when the places change.
  const { i18n: lingui } = useLingui();
  const locale = lingui.locale;
  const markers = useRef(new Map<string, maplibregl.Marker>());
  const fittedFilter = useRef<string | null>(null);
  const cbRef = useRef({ onHoverKey, onOpenKey });
  cbRef.current = { onHoverKey, onOpenKey };

  // Reconcile the markers whenever the places, their thumbnails or the
  // language change.
  useEffect(() => {
    if (!map || !locale) return;
    const seen = new Set<string>();
    const add = (
      key: string,
      lat: number,
      lng: number,
      fuzzy: boolean,
      count: number,
      thumb: string | undefined,
      label: string,
    ) => {
      if (!finite(lat, lng)) return;
      seen.add(key);
      let marker = markers.current.get(key);
      if (!marker) {
        const el = document.createElement("button");
        el.type = "button";
        // Not `className =` later: MapLibre adds its own classes to the element.
        el.className = "jv-place-marker";
        el.addEventListener("mouseenter", () => cbRef.current.onHoverKey(key));
        el.addEventListener("mouseleave", () => cbRef.current.onHoverKey(null));
        el.addEventListener("click", () => cbRef.current.onOpenKey(key));
        marker = new maplibregl.Marker({ element: el })
          .setLngLat([lng, lat])
          .addTo(map);
        markers.current.set(key, marker);
      } else {
        // The same place has other totals and another centre under new filters.
        marker.setLngLat([lng, lat]);
      }
      paint(marker.getElement(), fuzzy, count, thumb, label);
    };

    for (const place of named) {
      add(
        place.key,
        place.centroid_lat,
        place.centroid_lng,
        false,
        place.moment_count,
        getThumb(place.representative_media_id),
        place.label,
      );
    }
    for (const bucket of unnamed) {
      add(
        bucket.key,
        bucket.centroid_lat,
        bucket.centroid_lng,
        true,
        bucket.moment_count,
        undefined,
        bucket.approx_label,
      );
    }
    for (const [key, marker] of markers.current) {
      if (!seen.has(key)) {
        marker.remove();
        markers.current.delete(key);
      }
    }
  }, [map, named, unnamed, getThumb, locale]);

  // Fit once per filter: always the first time, later only when none of the
  // matching places are in view.
  useEffect(() => {
    if (!map || fittedFilter.current === filterKey) return;
    const bounds = placesBounds(named, unnamed);
    if (!bounds) return;
    const first = fittedFilter.current === null;
    fittedFilter.current = filterKey;
    const view = map.getBounds();
    const inView = [...named, ...unnamed].some((p) =>
      // The view can run past 180° when the map shows two worlds.
      [0, 360, -360].some((turn) =>
        view.contains([p.centroid_lng + turn, p.centroid_lat]),
      ),
    );
    if (first || !inView) {
      map.fitBounds(bounds, { padding: 64, maxZoom: 13, animate: false });
    }
  }, [map, named, unnamed, filterKey]);

  // Mirror the list's hover/focus.
  useEffect(() => {
    for (const [key, marker] of markers.current) {
      marker.getElement().classList.toggle("is-active", key === activeKey);
    }
  }, [activeKey]);

  useEffect(() => {
    const current = markers.current;
    return () => {
      for (const marker of current.values()) marker.remove();
      current.clear();
    };
  }, []);

  return null;
}

export function AtlasPlacesMap({
  named,
  unnamed,
  filterKey,
  getThumb,
  activeKey,
  onHoverKey,
  onOpenKey,
}: {
  named: AtlasPlace[];
  unnamed: AtlasUnnamedBucket[];
  /** Identifies the active filters. */
  filterKey: string;
  getThumb: GetThumb;
  activeKey: string | null;
  onHoverKey: (key: string | null) => void;
  onOpenKey: (key: string) => void;
}) {
  const { t } = useLingui();
  const { styleUrl, onStyleLoad } = useAtlasBasemap();
  return (
    <MapGL
      style={styleUrl}
      label={t`Map of your places`}
      onStyleLoad={onStyleLoad}
      unsupported={
        <div className="jv-atlas__status">
          <StatusView
            icon={<MapPinned size={20} />}
            title={
              isNativeApp()
                ? t`This device can’t draw the map`
                : t`This browser can’t draw the map`
            }
            description={t`The map needs WebGL, which is turned off or not supported here. The list still works.`}
          />
        </div>
      }
      className="jv-atlas__places-gl"
    >
      <PlacesMarkers
        named={named}
        unnamed={unnamed}
        filterKey={filterKey}
        getThumb={getThumb}
        activeKey={activeKey}
        onHoverKey={onHoverKey}
        onOpenKey={onOpenKey}
      />
    </MapGL>
  );
}
