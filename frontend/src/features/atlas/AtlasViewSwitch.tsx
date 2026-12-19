import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { buttonVariants } from "../../components/ui/button";
import { ButtonGroup } from "../../components/ui/button-group";
import { cx } from "../../lib/cx";
import type { AtlasTab } from "./atlasSearch";

const TABS: Array<{ tab: AtlasTab; label: MessageDescriptor }> = [
  { tab: "map", label: msg`Map` },
  { tab: "places", label: msg`Places` },
];

/**
 * Switches the Atlas surface between the clustered Map and the Places list.
 * Two router `<Link>`s in a `ButtonGroup` — the same "one destination is
 * current, not pressed" pattern as `ListViewSwitch` (DESIGN.md). Only `tab`
 * changes; the journal + date filters and the map camera stay in the URL.
 */
export function AtlasViewSwitch({
  current,
  className,
}: {
  current: AtlasTab;
  className?: string;
}) {
  const { t } = useLingui();
  return (
    <ButtonGroup
      className={cx("jv-atlas__switch", className)}
      aria-label={t`View`}
    >
      {TABS.map((option) => {
        const selected = option.tab === current;
        return (
          <Link
            key={option.tab}
            data-slot="button"
            className={buttonVariants({ variant: "outline", size: "sm" })}
            aria-current={selected ? "page" : undefined}
            to="/atlas"
            search={(prev) => ({
              ...prev,
              tab: option.tab,
              // The peek belongs to the map only.
              ...(option.tab === "places" ? { sel: undefined } : {}),
            })}
            replace
          >
            {t(option.label)}
          </Link>
        );
      })}
    </ButtonGroup>
  );
}
