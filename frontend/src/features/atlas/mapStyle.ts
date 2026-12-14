import { useQuery } from "@tanstack/react-query";
import type { Map as MapLibreMap } from "maplibre-gl";
import { useCallback, useEffect, useRef } from "react";
import { instanceConfigQuery } from "../../api/query/options";
import { useIsDark } from "./useIsDark";

/** OpenFreeMap's keyless public style — the built-in default, mirrored from the
 *  backend `DEFAULT_MAP_STYLE_URL`. */
export const DEFAULT_MAP_STYLE_URL =
  "https://tiles.openfreemap.org/styles/liberty";

/**
 * The MapLibre style URL to load, from `GET /instance/config` (an admin can
 * point it at self-hosted tiles), plus whether we are showing a *light* style
 * in dark mode because no dark style was configured — the caller then applies
 * `darkenBasemap` as a best-effort fallback.
 *
 * The browser fetches the style — and the tiles, glyphs and sprites it
 * references — directly from this origin; the CSP `connect-src` for that origin
 * is set server-side from the same setting.
 */
export function useMapStyle(isDark: boolean): {
  url: string;
  needsDarkFallback: boolean;
} {
  const { data } = useQuery(instanceConfigQuery());
  const light = data?.map_style_url || DEFAULT_MAP_STYLE_URL;
  const dark = data?.map_style_url_dark || null;
  return {
    url: isDark ? (dark ?? light) : light,
    needsDarkFallback: isDark && !dark,
  };
}

/** Cool near-monochrome slate, quiet enough to sit under the app's dark chrome
 *  (Minimal Neutral). Water stays a touch bluer so coastlines still read. */
const DARK_BASEMAP = {
  background: "#0f141b",
  water: "#12202e",
  land: "#161c25",
  building: "#1b222d",
  line: "#2b333f",
  text: "#8b94a3",
  halo: "#0f141b",
} as const;

const WATERY = /water|ocean|sea|river|lake|waterway|bathym/i;

/**
 * Best-effort dark-mode adjustment for a *light* basemap style when the instance
 * has no dedicated dark style URL. Walks every layer and recolours it by type,
 * so it covers the whole OpenFreeMap `liberty` style (and degrades to a no-op on
 * a provider style with nothing recognisable) rather than chasing a fixed list
 * of layer ids. Real dark styling is an admin setting (`MAP_STYLE_URL_DARK`).
 */
export function darkenBasemap(map: MapLibreMap, enabled: boolean): void {
  if (!enabled) return;
  const set = (layerId: string, prop: string, value: string | number) => {
    try {
      if (map.getLayer(layerId)) {
        map.setPaintProperty(layerId, prop as never, value as never);
      }
    } catch {
      /* layer exists but lacks this paint prop — ignore */
    }
  };

  let layers: Array<{ id: string; type: string; "source-layer"?: string }>;
  try {
    layers = map.getStyle().layers ?? [];
  } catch {
    return;
  }

  for (const layer of layers) {
    const wet =
      WATERY.test(layer.id) || WATERY.test(layer["source-layer"] ?? "");
    switch (layer.type) {
      case "background":
        set(layer.id, "background-color", DARK_BASEMAP.background);
        break;
      case "fill":
        set(
          layer.id,
          "fill-color",
          wet ? DARK_BASEMAP.water : DARK_BASEMAP.land,
        );
        set(layer.id, "fill-outline-color", DARK_BASEMAP.line);
        break;
      case "fill-extrusion":
        set(layer.id, "fill-extrusion-color", DARK_BASEMAP.building);
        break;
      case "line":
        set(
          layer.id,
          "line-color",
          wet ? DARK_BASEMAP.water : DARK_BASEMAP.line,
        );
        break;
      case "symbol":
        set(layer.id, "text-color", DARK_BASEMAP.text);
        set(layer.id, "text-halo-color", DARK_BASEMAP.halo);
        break;
      case "raster":
        // Natural-earth relief shading — drop it right down so it doesn't
        // wash the dark land back to a light green.
        set(layer.id, "raster-opacity", 0.12);
        set(layer.id, "raster-saturation", -0.9);
        set(layer.id, "raster-brightness-max", 0.4);
        break;
      case "hillshade":
        set(layer.id, "hillshade-exaggeration", 0);
        break;
    }
  }
}

/**
 * Everything an Atlas map needs to stay theme-correct: the style URL, an
 * `onStyleLoad` that applies `darkenBasemap` on first paint, and a `mapRef` the
 * component can also use. Handles the case both themes share one style URL (no
 * `MAP_STYLE_URL_DARK`) — `MapGL` only re-runs `onStyleLoad` on a URL change, so
 * a light↔dark toggle is driven here: re-darken on light→dark, reload the
 * pristine style (`setStyle(url, { diff: false })`) on dark→light.
 */
export function useAtlasBasemap(): {
  styleUrl: string;
  onStyleLoad: (map: MapLibreMap) => void;
  mapRef: React.RefObject<MapLibreMap | null>;
} {
  const isDark = useIsDark();
  const { url, needsDarkFallback } = useMapStyle(isDark);
  const mapRef = useRef<MapLibreMap | null>(null);
  const wasDark = useRef(needsDarkFallback);

  useEffect(() => {
    const map = mapRef.current;
    const was = wasDark.current;
    wasDark.current = needsDarkFallback;
    if (!map) return;
    if (needsDarkFallback) {
      darkenBasemap(map, true);
    } else if (was) {
      map.setStyle(url, { diff: false });
    }
  }, [needsDarkFallback, url]);

  const onStyleLoad = useCallback(
    (map: MapLibreMap) => {
      if (mapRef.current !== map) {
        mapRef.current = map;
        // A later theme change must not load a style into a removed map.
        map.once("remove", () => {
          if (mapRef.current === map) mapRef.current = null;
        });
      }
      darkenBasemap(map, needsDarkFallback);
    },
    [needsDarkFallback],
  );

  return { styleUrl: url, onStyleLoad, mapRef };
}
