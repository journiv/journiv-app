import { MapPinned, Menu } from "lucide-react";
import { PageBar } from "../../components/journiv/PageBar";
import { StatusView } from "../../components/journiv/StatusView";
import { buttonVariants } from "../../components/ui/button";
import { IconButton } from "../../components/ui/icon-button";
import { cn } from "../../lib/utils";
import type { PlusCapabilityState } from "../plus/usePlusCapability";
import { useShell } from "../shell/AppShell";

/**
 * The non-Plus state for `/atlas`. The nav item is always shown, so the route
 * always renders something: a quiet explanation over a static, non-interactive
 * sample map. Mirrors the Tag-analytics locked pattern (docs/features/library.md):
 *  - `available && !isSupporter` → an upsell with a link to Plus
 *  - `!available` → "not included in this build", no call to action
 */
export function AtlasLocked({ plus }: { plus: PlusCapabilityState }) {
  const shell = useShell();
  return (
    <main className="jv-atlas" aria-label="Map">
      <PageBar
        className="jv-page-bar--compact-only"
        leading={
          <IconButton label="Open navigation" onClick={shell.openNavigation}>
            <Menu aria-hidden="true" size={19} />
          </IconButton>
        }
        title={<span className="jv-label jv-truncate">Map</span>}
      />
      <div className="jv-atlas__body">
        <div className="jv-atlas__sample" aria-hidden="true" />
        <div className="jv-atlas__locked-panel">
          <StatusView
            icon={<MapPinned size={20} />}
            title={
              plus.available
                ? "Map is part of Journiv Plus"
                : "Map is not included in this build"
            }
            description={
              plus.available
                ? "See every located moment on a clustered map, and revisit the places you keep coming back to. A Supporter or Believer license unlocks it."
                : "This Journiv instance was built without the Plus features module."
            }
            action={
              plus.available ? (
                <a
                  className={cn(buttonVariants({ variant: "secondary" }))}
                  href={plus.upgradeUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Learn about Plus
                </a>
              ) : undefined
            }
          />
        </div>
      </div>
    </main>
  );
}
