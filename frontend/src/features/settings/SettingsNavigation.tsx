import { useLingui } from "@lingui/react/macro";
import { Link, useMatchRoute } from "@tanstack/react-router";
import { Fragment } from "react";
import {
  RowGroup,
  RowGroupHeading,
  RowLink,
} from "../../components/journiv/GroupedRows";
import { cx } from "../../lib/cx";
import { SETTINGS_NAV } from "./settingsNav";

type SettingsNavigationProps = {
  isAdmin?: boolean;
  /** Markdown sync is listed only where the instance has a sync folder; its
   *  page still explains itself to a direct link. */
  markdownSyncAvailable?: boolean;
};

function visibleGroups({
  isAdmin = false,
  markdownSyncAvailable = false,
}: SettingsNavigationProps) {
  return SETTINGS_NAV.filter((group) => !group.adminOnly || isAdmin).map(
    (group) => ({
      ...group,
      items: group.items.filter(
        (item) => item.id !== "markdownSync" || markdownSyncAvailable,
      ),
    }),
  );
}

/**
 * The fixed left column of the desktop window (docs/features/settings.md).
 * Selection is by route match, never pathname parsing (DESIGN.md), and is shown
 * with a tint plus a rail and `aria-current`.
 */
export function SettingsNavigation(props: SettingsNavigationProps) {
  const { t } = useLingui();
  const matchRoute = useMatchRoute();
  return (
    <nav className="jv-settings-nav" aria-label={t`Settings sections`}>
      {visibleGroups(props).map((group) => (
        <div className="jv-settings-nav__group" key={group.label.id}>
          <p className="jv-settings-nav__label">{t(group.label)}</p>
          <div className="jv-settings-nav__items">
            {group.items.map((item) => {
              const selected = Boolean(matchRoute({ to: item.to }));
              return (
                <Link
                  key={item.id}
                  to={item.to}
                  search={{ q: "" }}
                  state={(prev) => prev}
                  className={cx(
                    "jv-settings-nav__item",
                    selected && "is-selected",
                  )}
                  aria-current={selected ? "page" : undefined}
                >
                  {t(item.label)}
                </Link>
              );
            })}
          </div>
        </div>
      ))}
    </nav>
  );
}

/** The first page below the desktop width: the same rows as the More tab. */
export function SettingsIndex(props: SettingsNavigationProps) {
  const { t } = useLingui();
  return (
    <nav className="jv-settings-index" aria-label={t`Settings sections`}>
      {visibleGroups(props).map((group) => (
        <Fragment key={group.label.id}>
          <RowGroupHeading>{t(group.label)}</RowGroupHeading>
          <RowGroup>
            {group.items.map((item) => (
              <RowLink
                key={item.id}
                icon={item.icon}
                link={{
                  to: item.to,
                  search: { q: "" },
                  state: (prev) => prev,
                }}
              >
                {t(item.label)}
              </RowLink>
            ))}
          </RowGroup>
        </Fragment>
      ))}
    </nav>
  );
}
