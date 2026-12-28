import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import {
  Activity,
  FilePen,
  LogOut,
  type LucideIcon,
  MapPin,
  Monitor,
  Moon,
  Settings,
  Smile,
  Sparkles,
  Star,
  Sun,
  SunMoon,
  Tags,
  Target,
  Users,
  Zap,
} from "lucide-react";
import { signOut } from "../../api/auth/session";
import { currentUserQuery } from "../../api/query/options";
import { formatNumber } from "../../app/i18n/i18n";
import { useBootMode } from "../../app/offline/offlineMode";
import { type ThemeMode, useTheme } from "../../app/theme";
import { AppAdaptiveMenu } from "../../components/journiv/AppAdaptiveMenu";
import {
  RowButton,
  RowGroup,
  RowGroupHeading,
  RowLink,
} from "../../components/journiv/GroupedRows";
import { usePaneScrollRestoration } from "../../lib/usePaneScrollRestoration";
import { startOidcLogout } from "../auth/oidc";
import { useDraftList } from "../drafts/useDraftList";
import { usePlusCapability } from "../plus/usePlusCapability";
import { QUICK_LOG_ENABLED, useShell } from "../shell/shellContext";
import "./more.css";

const THEME_ICONS: Record<ThemeMode, LucideIcon> = {
  system: Monitor,
  light: Sun,
  dark: Moon,
};

/**
 * The phone's fourth tab: everything the sidebar reaches that has no tab of its
 * own (DESIGN.md, "Phones"). Something added to `AppSidebar` needs a row here
 * too, unless one of the other tabs leads to it.
 */
export function MorePage() {
  const { t } = useLingui();
  const shell = useShell();
  const user = useQuery(currentUserQuery()).data;
  const plus = usePlusCapability();
  const scrollRef = usePaneScrollRestoration<HTMLDivElement>("more");
  // Only the timeline and what was read lately is on this device.
  const offline = useBootMode() === "offline-restricted";
  // Closing Settings returns here.
  const settingsFrom = useRouterState({
    select: ({ location }) => location.state.settingsFrom ?? location.href,
  });
  // This device's own, like the sidebar's control. The account's default is in
  // Settings.
  const theme = useTheme();
  const themes: Record<ThemeMode, string> = {
    system: t`System`,
    light: t`Light`,
    dark: t`Dark`,
  };

  return (
    <main className="jv-more" aria-label={t`More`}>
      <div className="jv-more__scroll" ref={scrollRef}>
        <h1 className="jv-display jv-more__title">
          <Trans>More</Trans>
        </h1>
        {offline && (
          <p className="jv-more__offline">
            <Trans>
              Everything but your drafts needs a connection to your Journiv
              server.
            </Trans>
          </p>
        )}

        <RowGroup as="nav" aria-label={t`Your entries`}>
          {QUICK_LOG_ENABLED && (
            <RowButton icon={Zap} onClick={shell.openQuickLog}>
              {t`Quick log`}
            </RowButton>
          )}
          <RowLink
            icon={Star}
            link={{ to: "/favorites", search: { q: "" } }}
            disabled={offline}
          >
            {t`Favorites`}
          </RowLink>
          <RowLink
            icon={FilePen}
            link={{ to: "/drafts", search: { q: "" } }}
            value={<DraftCount />}
          >
            {t`Drafts`}
          </RowLink>
          {plus.isSupporter && (
            <RowLink
              icon={MapPin}
              link={{ to: "/atlas", search: { tab: "map" } }}
              disabled={offline}
            >
              {t`Map`}
            </RowLink>
          )}
        </RowGroup>

        <RowGroupHeading id="jv-more-library">
          <Trans>Library</Trans>
        </RowGroupHeading>
        <RowGroup as="nav" aria-labelledby="jv-more-library">
          <RowLink
            icon={Users}
            link={{ to: "/settings/journaling/people", search: { q: "" } }}
            disabled={offline}
          >
            {t`People`}
          </RowLink>
          <RowLink
            icon={Tags}
            link={{ to: "/library/tags", search: { q: "" } }}
            disabled={offline}
          >
            {t`Tags`}
          </RowLink>
          <RowLink
            icon={Smile}
            link={{ to: "/settings/journaling/moods", search: { q: "" } }}
            disabled={offline}
          >
            {t`Moods`}
          </RowLink>
          <RowLink
            icon={Activity}
            link={{ to: "/settings/journaling/activities", search: { q: "" } }}
            disabled={offline}
          >
            {t`Activities`}
          </RowLink>
          <RowLink
            icon={Target}
            link={{ to: "/settings/journaling/goals", search: { q: "" } }}
            disabled={offline}
          >
            {t`Goals`}
          </RowLink>
          <RowLink
            icon={Sparkles}
            link={{ to: "/library/prompts", search: { tab: "discover" } }}
            disabled={offline}
          >
            {t`Prompts`}
          </RowLink>
        </RowGroup>

        <RowGroup as="nav" aria-label={t`Settings`}>
          <AppAdaptiveMenu
            label={t`Appearance`}
            actions={(Object.keys(themes) as ThemeMode[]).map((mode) => ({
              kind: "command",
              id: mode,
              label: themes[mode],
              icon: THEME_ICONS[mode],
              selected: theme.mode === mode,
              onSelect: () => theme.set(mode),
            }))}
            trigger={
              <RowButton icon={SunMoon} value={themes[theme.mode]} opens>
                {t`Appearance`}
              </RowButton>
            }
          />
          <RowLink
            icon={Settings}
            link={{
              to: "/settings",
              search: { q: "" },
              state: { settingsFrom },
            }}
            disabled={offline}
          >
            {t`Settings and account`}
          </RowLink>
        </RowGroup>

        <RowGroup>
          <RowButton
            icon={LogOut}
            detail={user?.email}
            onClick={() => {
              const useSingleSignOut = user?.is_oidc_user === true;
              void signOut();
              if (useSingleSignOut) startOidcLogout();
            }}
          >
            {t`Log out`}
          </RowButton>
        </RowGroup>
      </div>
    </main>
  );
}

/** Nothing until it is certain: a wrong number is worse than none. */
function DraftCount() {
  const { items, loading, drafts, deviceUnread } = useDraftList();
  if (loading || drafts.isError || deviceUnread || !items.length) return null;
  return formatNumber(items.length) + (drafts.hasNextPage ? "+" : "");
}
