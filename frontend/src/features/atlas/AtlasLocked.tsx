import { Trans, useLingui } from "@lingui/react/macro";
import { MapPinned, TriangleAlert } from "lucide-react";
import { PageBar } from "../../components/journiv/PageBar";
import { StatusView } from "../../components/journiv/StatusView";
import { Button, buttonVariants } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import type { PlusCapabilityState } from "../plus/usePlusCapability";
import { NavigationButton } from "../shell/NavigationButton";

/**
 * The non-Plus state for `/atlas`. The menus leave Map out then, but a link or
 * a bookmark still leads here, so the route always renders something: a quiet explanation over a static, non-interactive
 * sample map. Mirrors the Tag-analytics locked pattern (docs/features/library.md):
 *  - `available && !isSupporter` → an upsell with a link to Plus
 *  - `!available` → it isn't on this server, no call to action
 *  - neither in a store build (`!canOffer`): only that it isn't available here
 *  - `failed` → the capability is unknown, so an error with a retry
 */
export function AtlasLocked({ plus }: { plus: PlusCapabilityState }) {
  const { t } = useLingui();
  return (
    <main className="jv-atlas" aria-label={t`Map`}>
      <PageBar
        className="jv-page-bar--compact-only"
        leading={<NavigationButton />}
        title={
          <span className="jv-label jv-truncate">
            <Trans>Map</Trans>
          </span>
        }
      />
      <h1 className="sr-only">
        <Trans>Map</Trans>
      </h1>
      <div className="jv-atlas__body">
        <div className="jv-atlas__sample" aria-hidden="true" />
        <div className="jv-atlas__locked-panel">
          {plus.failed ? (
            <StatusView
              role="alert"
              tone="danger"
              icon={<TriangleAlert size={20} />}
              title={t`The map could not be loaded`}
              description={t`Check your connection and try again.`}
              action={
                <Button variant="secondary" onClick={plus.retry}>
                  <Trans>Try again</Trans>
                </Button>
              }
            />
          ) : (
            <StatusView
              icon={<MapPinned size={20} />}
              title={
                plus.canOffer && plus.available
                  ? t`Map is part of Journiv Plus`
                  : t`The map isn’t available on this server`
              }
              description={
                !plus.canOffer
                  ? t`Places you add to your entries are kept, and you still see them there.`
                  : plus.available
                    ? t`See every located moment on a clustered map, and revisit the places you keep coming back to. A Journiv Plus license unlocks it.`
                    : t`It needs the Journiv Plus version of the server. Places you add to your entries are kept, and you still see them there.`
              }
              action={
                plus.available && plus.canOffer ? (
                  <a
                    className={cn(buttonVariants({ variant: "secondary" }))}
                    href={plus.upgradeUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Trans>Learn about Plus</Trans>
                  </a>
                ) : undefined
              }
            />
          )}
        </div>
      </div>
    </main>
  );
}
