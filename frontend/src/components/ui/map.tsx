import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// maplibre-gl v6's ESM build derives its worker URL from a computed
// `new URL('./maplibre-gl-worker.mjs', import.meta.url)` that Vite cannot see at
// build time, so the worker asset is never emitted and a bundled app renders
// only the basemap background — no tiles, glyphs or labels. Import the worker
// through Vite (`?worker&url` bundles it and its deps, and returns the emitted
// URL) and point maplibre at it before any map is constructed. `vite.config.ts`
// sets `worker.format: "es"` so this builds as a module worker.
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

maplibregl.setWorkerUrl(maplibreWorkerUrl);

/** The longest a new map stays hidden waiting for its first tiles. */
const REVEAL_WAIT_MS = 600;
/** Stands in for a style that could not be loaded. */
const BLANK_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {},
  layers: [],
};

/**
 * A thin React wrapper around a `maplibregl.Map` — the drawing implementation
 * only, kept close to upstream (like the `Chart` primitive wraps Recharts). It
 * owns the map's lifecycle, the zoom + attribution controls and container
 * resize; a feature composes sources, layers and interactions on top via
 * `useMapGL()` and the `onStyleLoad` hook. There is exactly one such map on the
 * Atlas surface (docs/features/atlas.md); this component is not a general chrome
 * element and does not read layout width.
 */
const MapGLContext = createContext<maplibregl.Map | null>(null);

/** The live map once it has loaded, else `null`. */
export function useMapGL(): maplibregl.Map | null {
  return useContext(MapGLContext);
}

export type MapGeoJSONFeature = maplibregl.MapGeoJSONFeature;

export interface MapGLProps {
  /** A style URL or an inline style spec. Changing it calls `setStyle`; use
   *  `onStyleLoad` to re-add feature sources and layers afterwards. */
  style: string | maplibregl.StyleSpecification;
  initialCenter?: [number, number];
  initialZoom?: number;
  /** The deepest zoom the user can reach. */
  maxZoom?: number;
  /** A non-interactive map (a static mini-map header): no gestures, no zoom
   *  control, not focusable. */
  interactive?: boolean;
  /** Called after every `style.load`, the first one included, so a theme swap
   *  can rebuild the feature layers. */
  onStyleLoad?: (map: maplibregl.Map) => void;
  /** `event.originalEvent` is set only for user gestures — programmatic moves
   *  (`fitBounds`, `easeTo`) leave it undefined, so a caller can persist only
   *  camera changes the user actually made. */
  onMoveEnd?: (map: maplibregl.Map, event: maplibregl.MapLibreEvent) => void;
  /** Reports a failed tile, glyph or sprite. */
  onError?: (error: unknown) => void;
  /** The style itself could not be loaded (provider down, no internet access).
   *  The map carries on with an empty background, so markers still work. */
  onStyleError?: (error: unknown) => void;
  /** Shown instead of the map when the browser cannot draw one (no WebGL). */
  unsupported?: ReactNode;
  /** Accessible name for the map region. */
  label: string;
  /** Rendered inside the map context once it is ready (marker portals, etc.). */
  children?: ReactNode;
  className?: string;
}

export function MapGL({
  style,
  initialCenter = [0, 25],
  initialZoom = 1.3,
  maxZoom,
  interactive = true,
  onStyleLoad,
  onMoveEnd,
  onError,
  onStyleError,
  unsupported,
  label,
  children,
  className,
}: MapGLProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [ready, setReady] = useState(false);
  // False until the first style is drawn. The canvas stays hidden until then
  // (atlas.css), so a new map never shows its style before `onStyleLoad` has
  // adjusted it, or half-loaded tiles: it fades in once, finished.
  const [revealed, setRevealed] = useState(false);
  const [failed, setFailed] = useState(false);

  // Keep the latest callbacks without re-creating the map.
  const handlers = useRef({ onStyleLoad, onMoveEnd, onError, onStyleError });
  handlers.current = { onStyleLoad, onMoveEnd, onError, onStyleError };
  const styleRef = useRef(style);
  styleRef.current = style;

  // Create the map exactly once. The initial style and camera are read here and
  // never re-applied by this effect — later changes are driven imperatively by
  // the feature via `useMapGL()` (or the style effect below).
  // biome-ignore lint/correctness/useExhaustiveDependencies: one-time construction; initial props are intentionally not dependencies.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let map: maplibregl.Map | null = null;
    // False from each style request until its `style.load`. An error in between
    // means the style itself failed; afterwards it is a tile, glyph or sprite.
    let styleLoaded = false;
    let revealTimer: number | undefined;

    const create = () => {
      try {
        map = new maplibregl.Map({
          container,
          style: styleRef.current,
          center: initialCenter,
          zoom: initialZoom,
          interactive,
          ...(maxZoom === undefined ? {} : { maxZoom }),
          attributionControl: false,
          dragRotate: false,
          pitchWithRotate: false,
        });
      } catch (error) {
        console.error("The map could not be created", error);
        setFailed(true);
        return;
      }
      const created = map;
      mapRef.current = created;
      if (interactive) {
        created.touchZoomRotate.disableRotation();
        created.addControl(
          new maplibregl.NavigationControl({
            showCompass: false,
            visualizePitch: false,
          }),
          "bottom-right",
        );
      }
      created.addControl(
        new maplibregl.AttributionControl({ compact: true }),
        "bottom-right",
      );

      // `style.load` rather than `load`, which also waits for the first tiles:
      // markers must not wait for a slow tile server.
      created.on("style.load", () => {
        styleLoaded = true;
        setReady(true);
        handlers.current.onStyleLoad?.(created);
      });
      // Reveal on the first `idle` (style and visible tiles drawn), or after
      // REVEAL_WAIT_MS so a slow tile server never hides the map for long.
      const reveal = () => {
        window.clearTimeout(revealTimer);
        setRevealed(true);
      };
      created.once("style.load", () => {
        revealTimer = window.setTimeout(reveal, REVEAL_WAIT_MS);
        created.once("idle", reveal);
      });
      created.on("styledataloading", () => {
        styleLoaded = false;
      });
      created.on("moveend", (event) =>
        handlers.current.onMoveEnd?.(created, event),
      );
      created.on("error", (event) => {
        if (styleLoaded) {
          handlers.current.onError?.(event.error ?? event);
          return;
        }
        styleLoaded = true; // never loop, even if the fallback reports an error
        handlers.current.onStyleError?.(event.error ?? event);
        created.setStyle(BLANK_STYLE, { diff: false });
      });
    };

    // Wait for a size: a map in a pane that CSS hides would still download the
    // style and tiles for nobody.
    const resize = new ResizeObserver(() => {
      if (map) map.resize();
      else if (container.clientWidth > 0 && container.clientHeight > 0)
        create();
    });
    resize.observe(container);

    return () => {
      resize.disconnect();
      window.clearTimeout(revealTimer);
      map?.remove();
      mapRef.current = null;
      setReady(false);
      setRevealed(false);
    };
  }, []);

  // Swap the basemap style (e.g. light <-> dark). `onStyleLoad` fires again via
  // the `style.load` listener above so feature layers are rebuilt. The first run
  // finds no map yet, and `create` reads the latest style. `diff: false` because
  // a diffed swap drops the feature's own sources and layers without a
  // `style.load`.
  useEffect(() => {
    mapRef.current?.setStyle(style, { diff: false });
  }, [style]);

  if (failed) return <div className={className}>{unsupported}</div>;

  return (
    <div className={className}>
      <div
        ref={containerRef}
        className="jv-map__canvas"
        // Fill the wrapper via inline style, not a class: maplibre-gl.css adds
        // `.maplibregl-map { position: relative }` to this element, which ties on
        // specificity with a consumer's `.jv-map__canvas { position:absolute }`
        // and — loading later — wins, collapsing the container to height 0 (all
        // its children are absolutely positioned). Inline style outranks both.
        style={{ position: "absolute", inset: 0 }}
        data-revealed={revealed}
        role="region"
        aria-label={label}
      />
      <MapGLContext.Provider value={ready ? mapRef.current : null}>
        {ready ? children : null}
      </MapGLContext.Provider>
    </div>
  );
}
