/**
 * The Settings information architecture as data (docs/features/settings.md).
 *
 * A future page is: add a route in `src/app/router`, add an entry here, build
 * the page. Nothing in the modal, the responsive behaviour, the active state or
 * the close behaviour needs to change.
 *
 * Only sections with a real page ship. We do not render dead links — a group
 * with nothing functional is simply omitted until its first page lands. The
 * commented groups below are the planned shape, not a to-do list rendered on
 * screen.
 */

import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { isNativeApp } from "../../platform/env";

export type SettingsRouteTo =
  | "/settings/profile"
  | "/settings/security"
  | "/settings/appearance"
  | "/settings/app"
  | "/settings/admin/users"
  | "/settings/admin/updates-license"
  | "/settings/integrations"
  | "/settings/data/import"
  | "/settings/data/export"
  | "/settings/data/markdown-sync"
  | "/settings/support/help"
  | "/settings/support/about";

export type SettingsNavItem = {
  /** Stable key, also used as the section identifier in `staticData`. */
  id:
    | "profile"
    | "security"
    | "appearance"
    | "app"
    | "users"
    | "updatesLicense"
    | "integrations"
    | "import"
    | "export"
    | "markdownSync"
    | "help"
    | "about";
  label: MessageDescriptor;
  to: SettingsRouteTo;
};

export type SettingsNavGroup = {
  /** Quiet hierarchy label (sentence case — DESIGN.md). */
  label: MessageDescriptor;
  items: SettingsNavItem[];
  /** Administration is visible only after the shared current-user query says
   *  the viewer is an administrator. */
  adminOnly?: boolean;
};

export const SETTINGS_NAV: SettingsNavGroup[] = [
  {
    label: msg`Account`,
    items: [
      { id: "profile", label: msg`Profile`, to: "/settings/profile" },
      { id: "security", label: msg`Security`, to: "/settings/security" },
    ],
  },
  {
    label: msg`Appearance`,
    items: [
      {
        id: "appearance",
        label: msg`Theme & time`,
        to: "/settings/appearance",
      },
    ],
  },
  {
    label: msg`App`,
    items: [
      {
        id: "app",
        label: isNativeApp() ? msg`Server & offline` : msg`Install & offline`,
        to: "/settings/app",
      },
    ],
  },
  {
    label: msg`Integrations`,
    items: [
      {
        id: "integrations",
        label: msg`Providers`,
        to: "/settings/integrations",
      },
    ],
  },
  {
    label: msg`Administration`,
    adminOnly: true,
    items: [
      { id: "users", label: msg`Users`, to: "/settings/admin/users" },
      {
        id: "updatesLicense",
        label: msg`Updates & license`,
        to: "/settings/admin/updates-license",
      },
    ],
  },
  {
    label: msg`Data & backup`,
    items: [
      { id: "import", label: msg`Import`, to: "/settings/data/import" },
      { id: "export", label: msg`Export`, to: "/settings/data/export" },
      {
        id: "markdownSync",
        label: msg`Markdown sync`,
        to: "/settings/data/markdown-sync",
      },
    ],
  },
  {
    label: msg`Support`,
    items: [
      { id: "help", label: msg`Help & feedback`, to: "/settings/support/help" },
      { id: "about", label: msg`About`, to: "/settings/support/about" },
    ],
  },
];

export const SETTINGS_NAV_ITEMS: SettingsNavItem[] = SETTINGS_NAV.flatMap(
  (group) => group.items,
);

export function settingsItem(id: SettingsNavItem["id"]): SettingsNavItem {
  const item = SETTINGS_NAV_ITEMS.find((entry) => entry.id === id);
  if (!item) throw new Error(`Unknown settings section: ${id}`);
  return item;
}
