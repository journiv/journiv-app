import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link, type LinkProps, useRouterState } from "@tanstack/react-router";
import {
  Activity,
  ChevronRight,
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
import type { ReactNode } from "react";
import { signOut } from "../../api/auth/session";
import { currentUserQuery } from "../../api/query/options";
import { formatNumber } from "../../app/i18n/i18n";
import { useBootMode } from "../../app/offline/offlineMode";
import { type ThemeMode, useTheme } from "../../app/theme";
import { AppAdaptiveMenu } from "../../components/journiv/AppAdaptiveMenu";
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
            <Trans>These need a connection to your Journiv server.</Trans>
          </p>
        )}

        <nav className="jv-more__group" aria-label={t`Your entries`}>
          {QUICK_LOG_ENABLED && (
            <button
              type="button"
              className="jv-more__row"
              onClick={shell.openQuickLog}
            >
              <RowContent icon={Zap}>{t`Quick log`}</RowContent>
            </button>
          )}
          <Row
            icon={Star}
            link={{ to: "/favorites", search: { q: "" } }}
            disabled={offline}
          >
            {t`Favorites`}
          </Row>
          <Row
            icon={FilePen}
            link={{ to: "/drafts", search: { q: "" } }}
            value={<DraftCount />}
            disabled={offline}
          >
            {t`Drafts`}
          </Row>
          {plus.isSupporter && (
            <Row
              icon={MapPin}
              link={{ to: "/atlas", search: { tab: "map" } }}
              disabled={offline}
            >
              {t`Map`}
            </Row>
          )}
        </nav>

        <h2 className="jv-more__heading" id="jv-more-library">
          <Trans>Library</Trans>
        </h2>
        <nav className="jv-more__group" aria-labelledby="jv-more-library">
          <Row
            icon={Users}
            link={{ to: "/settings/journaling/people", search: { q: "" } }}
            disabled={offline}
          >
            {t`People`}
          </Row>
          <Row
            icon={Tags}
            link={{ to: "/library/tags", search: { q: "" } }}
            disabled={offline}
          >
            {t`Tags`}
          </Row>
          <Row
            icon={Smile}
            link={{ to: "/settings/journaling/moods", search: { q: "" } }}
            disabled={offline}
          >
            {t`Moods`}
          </Row>
          <Row
            icon={Activity}
            link={{ to: "/settings/journaling/activities", search: { q: "" } }}
            disabled={offline}
          >
            {t`Activities`}
          </Row>
          <Row
            icon={Target}
            link={{ to: "/settings/journaling/goals", search: { q: "" } }}
            disabled={offline}
          >
            {t`Goals`}
          </Row>
          <Row
            icon={Sparkles}
            link={{ to: "/library/prompts", search: { tab: "discover" } }}
            disabled={offline}
          >
            {t`Prompts`}
          </Row>
        </nav>

        <nav className="jv-more__group" aria-label={t`Settings`}>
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
              <button type="button" className="jv-more__row">
                <RowContent icon={SunMoon} value={themes[theme.mode]}>
                  {t`Appearance`}
                </RowContent>
                <ChevronRight
                  aria-hidden="true"
                  className="jv-more__chevron"
                  size={18}
                />
              </button>
            }
          />
          <Row
            icon={Settings}
            link={{
              to: "/settings",
              search: { q: "" },
              state: { settingsFrom },
            }}
            disabled={offline}
          >
            {t`Settings and account`}
          </Row>
        </nav>

        <div className="jv-more__group">
          <button
            type="button"
            className="jv-more__row"
            onClick={() => {
              const useSingleSignOut = user?.is_oidc_user === true;
              void signOut();
              if (useSingleSignOut) startOidcLogout();
            }}
          >
            <LogOut aria-hidden="true" className="jv-more__icon" size={20} />
            <span className="jv-more__label">
              <Trans>Log out</Trans>
              {user && <span className="jv-more__account">{user.email}</span>}
            </span>
          </button>
        </div>
      </div>
    </main>
  );
}

function Row({
  link,
  disabled,
  ...content
}: {
  icon: LucideIcon;
  link: LinkProps;
  value?: ReactNode;
  disabled?: boolean;
  children: ReactNode;
}) {
  if (disabled)
    return (
      <span className="jv-more__row is-disabled">
        <RowContent {...content} value={undefined} />
      </span>
    );
  return (
    <Link {...link} className="jv-more__row">
      <RowContent {...content} />
      <ChevronRight aria-hidden="true" className="jv-more__chevron" size={18} />
    </Link>
  );
}

function RowContent({
  icon: Icon,
  value,
  children,
}: {
  icon: LucideIcon;
  value?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <Icon aria-hidden="true" className="jv-more__icon" size={20} />
      <span className="jv-more__label">{children}</span>
      {value && <span className="jv-more__value">{value}</span>}
    </>
  );
}

/** Nothing until it is certain: a wrong number is worse than none. */
function DraftCount() {
  const { items, loading, drafts, deviceUnread } = useDraftList();
  if (loading || drafts.isError || deviceUnread || !items.length) return null;
  return formatNumber(items.length) + (drafts.hasNextPage ? "+" : "");
}
