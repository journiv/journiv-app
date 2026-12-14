import { useSearch } from "@tanstack/react-router";
import { Menu } from "lucide-react";
import { lazy, Suspense } from "react";
import { PageBar } from "../../components/journiv/PageBar";
import { IconButton } from "../../components/ui/icon-button";
import { Skeleton } from "../../components/ui/skeleton";
import { usePlusCapability } from "../plus/usePlusCapability";
import { useShell } from "../shell/AppShell";
import { AtlasFilterBar } from "./AtlasFilterBar";
import { AtlasLocked } from "./AtlasLocked";
import { AtlasMapSkeleton } from "./AtlasMapSkeleton";
import { AtlasPlacesView } from "./AtlasPlacesView";
import { AtlasViewSwitch } from "./AtlasViewSwitch";
import type { AtlasSearch } from "./atlasSearch";
import "./atlas.css";

const AtlasMap = lazy(async () => ({
  default: (await import("./AtlasMap")).AtlasMap,
}));

/**
 * `/atlas` — the Map (Atlas) surface. A wide workspace spanning the shell's two
 * content columns (like Insights), Plus-gated: a non-Plus instance sees
 * `AtlasLocked` instead. The map fills a full-bleed body; `PageBar` is the
 * compact-only navigation sibling above it. Selecting a Moment opens it in a
 * reading panel beside the map (docs/features/atlas.md).
 */
export function AtlasPage() {
  const search = useSearch({ strict: false }) as AtlasSearch;
  const shell = useShell();
  const plus = usePlusCapability();

  const pageBar = (
    <PageBar
      className="jv-page-bar--compact-only"
      leading={
        <IconButton label="Open navigation" onClick={shell.openNavigation}>
          <Menu aria-hidden="true" size={19} />
        </IconButton>
      }
      title={<span className="jv-label jv-truncate">Map</span>}
    />
  );

  if (plus.loading) {
    return (
      <main className="jv-atlas" aria-label="Map">
        {pageBar}
        <div className="jv-atlas__status" role="status">
          <Skeleton height="1.5rem" width="8rem" />
          <Skeleton height="1rem" width="16rem" />
        </div>
      </main>
    );
  }

  if (!plus.isSupporter) {
    return <AtlasLocked plus={plus} />;
  }

  return (
    <main className="jv-atlas" aria-label="Map">
      {pageBar}
      <header className="jv-atlas__header">
        <h1 className="jv-display jv-atlas__heading">Map</h1>
        <AtlasViewSwitch current={search.tab} />
      </header>
      <div className="jv-atlas__body">
        {search.tab === "places" ? (
          <AtlasPlacesView search={search} />
        ) : (
          <Suspense
            fallback={
              <div className="jv-atlas__map">
                <div className="jv-atlas__overlay">
                  <AtlasFilterBar
                    search={search}
                    className="jv-atlas__filter"
                  />
                </div>
                <AtlasMapSkeleton />
              </div>
            }
          >
            <AtlasMap search={search} />
          </Suspense>
        )}
      </div>
    </main>
  );
}
