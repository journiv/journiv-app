import { useLingui } from "@lingui/react/macro";
import { MapPinned } from "lucide-react";
import * as maplibregl from "maplibre-gl";
import { useEffect } from "react";
import { StatusView } from "../../components/journiv/StatusView";
import { MapGL, useMapGL } from "../../components/ui/map";
import { isNativeApp } from "../../platform/env";
import { useAtlasBasemap } from "./mapStyle";

/** A single non-interactive marker on the mini-map. */
function MiniMapMarker({ lat, lng }: { lat: number; lng: number }) {
  const map = useMapGL();
  useEffect(() => {
    if (!map) return;
    const el = document.createElement("span");
    el.className = "jv-map-pin jv-map-pin--static";
    const marker = new maplibregl.Marker({ element: el })
      .setLngLat([lng, lat])
      .addTo(map);
    return () => {
      marker.remove();
    };
  }, [map, lat, lng]);
  return null;
}

/** The static map at the top of a Place. Lazily imported, so `maplibre-gl`
 *  stays out of the page's own bundle. */
export function AtlasMiniMap({
  lat,
  lng,
  label,
}: {
  lat: number;
  lng: number;
  label: string;
}) {
  const { t } = useLingui();
  const { styleUrl, onStyleLoad } = useAtlasBasemap();
  return (
    <MapGL
      style={styleUrl}
      interactive={false}
      label={label}
      initialCenter={[lng, lat]}
      initialZoom={12}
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
          />
        </div>
      }
      className="jv-atlas-detail__gl"
    >
      <MiniMapMarker lat={lat} lng={lng} />
    </MapGL>
  );
}
