import { Trans, useLingui } from "@lingui/react/macro";
import { useSearch } from "@tanstack/react-router";
import { Menu } from "lucide-react";
import { lazy, Suspense, useState } from "react";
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
  const { t } = useLingui();
  const search = useSearch({ strict: false }) as AtlasSearch;
  const tab = search.tab === "places" ? "places" : "map";
  // The search each tab last showed; only the open tab follows the URL.
  const [kept, setKept] = useState<Partial<Record<typeof tab, AtlasSearch>>>(
    () => ({ [tab]: search }),
  );
  if (kept[tab] !== search) setKept((prev) => ({ ...prev, [tab]: search }));
  const shell = useShell();
  const plus = usePlusCapability();

  const pageBar = (
    <PageBar
      className="jv-page-bar--compact-only"
      leading={
        <IconButton label={t`Open navigation`} onClick={shell.openNavigation}>
          <Menu aria-hidden="true" size={19} />
        </IconButton>
      }
      title={
        <span className="jv-label jv-truncate">
          <Trans>Map</Trans>
        </span>
      }
    />
  );

  if (plus.loading) {
    return (
      <main className="jv-atlas" aria-label={t`Map`}>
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
    <main className="jv-atlas" aria-label={t`Map`}>
      {pageBar}
      <header className="jv-atlas__header">
        <h1 className="jv-display jv-atlas__heading">
          <Trans>Map</Trans>
        </h1>
        <AtlasViewSwitch current={search.tab} />
      </header>
      <div className="jv-atlas__body">
        {/* Both tabs stay mounted once opened, so switching does not build a
            new map each time. A hidden tab keeps the search it last showed:
            it neither refetches nor reacts while out of sight. */}
        {kept.places && (
          <div className="jv-atlas__view" hidden={tab !== "places"}>
            <AtlasPlacesView search={kept.places} />
          </div>
        )}
        {kept.map && (
          <div className="jv-atlas__view" hidden={tab !== "map"}>
            <Suspense
              fallback={
                <div className="jv-atlas__map">
                  <div className="jv-atlas__overlay">
                    <AtlasFilterBar
                      search={kept.map ?? search}
                      className="jv-atlas__filter"
                    />
                  </div>
                  <AtlasMapSkeleton />
                </div>
              }
            >
              <AtlasMap search={kept.map ?? search} active={tab === "map"} />
            </Suspense>
          </div>
        )}
      </div>
    </main>
  );
}
