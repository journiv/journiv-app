import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  Link,
  useMatchRoute,
  useNavigate,
  useRouterState,
  useSearch,
} from "@tanstack/react-router";
import {
  Activity,
  CalendarDays,
  ChartNoAxesCombined,
  Clock3,
  FilePen,
  Images,
  Library,
  LogOut,
  MapPin,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Settings,
  Smile,
  Sparkles,
  Star,
  Sun,
  Tags,
  Target,
  Users,
  Zap,
} from "lucide-react";
import type { ReactNode } from "react";
import { signOut } from "../../api/auth/session";
import type {
  JournalResponse,
  UserResponse,
} from "../../api/generated/types.gen";
import { formatNumber } from "../../app/i18n/i18n";
import { useBootMode } from "../../app/offline/offlineMode";
import { type ThemeMode, useTheme } from "../../app/theme";
import { BrandMark } from "../../components/journiv/BrandMark";
import { JournalDot } from "../../components/journiv/JournalBadge";
import { Button } from "../../components/ui/button";
import { IconButton } from "../../components/ui/icon-button";
import { Skeleton } from "../../components/ui/skeleton";
import { cx } from "../../lib/cx";
import { groupJournals } from "../../lib/journalOrder";
import { useJournalLookup } from "../../lib/useJournalLookup";
import { startOidcLogout } from "../auth/oidc";
import { useInvitationCount } from "../sharing/InvitationsSection";
import { preloadListPane } from "./listPanes";
import { QUICK_LOG_ENABLED, useShell } from "./shellContext";
import "./shell.css";
import { ToggleGroup, ToggleGroupItem } from "../../components/ui/toggle-group";
import { usePlusCapability } from "../plus/usePlusCapability";

/** Most journals the rail shows before it defers the rest to "All journals". */
const SIDEBAR_MAX = 8;

export function AppSidebar({
  user,
  loadingUser,
  onNavigate,
  collapsed = false,
  onToggleCollapsed,
}: {
  user?: UserResponse;
  loadingUser: boolean;
  onNavigate?: () => void;
  /** Icon-rail mode: labels are visually hidden, every item keeps a title. */
  collapsed?: boolean;
  /** Present only for the persistent desktop nav; the drawer has no rail. */
  onToggleCollapsed?: () => void;
}) {
  const { t } = useLingui();
  const { journals, isLoading, isError, refetch } = useJournalLookup();
  const navigate = useNavigate();
  const shell = useShell();
  const offline = useBootMode() === "offline-restricted";
  // Where Settings was opened from, so closing it returns here (docs/features/settings.md).
  const fromHref = useRouterState({ select: (state) => state.location.href });
  // The rail lists active journals in the canonical order — favourites sort to
  // the top, so favouriting re-orders rather than hiding anything. Only a long
  // list is truncated, and "All journals" always covers the rest (and is the
  // one route to archived journals). See docs/features/journals.md.
  const { active } = groupJournals(journals);
  const railJournals = active.slice(0, SIDEBAR_MAX);

  return (
    <div className={cx("jv-nav", collapsed && "is-collapsed")}>
      <div className="jv-nav__brand">
        {collapsed ? (
          <BrandMark title="Journiv" size={24} />
        ) : (
          <BrandMark wordmark size={24} />
        )}
        {onToggleCollapsed && (
          <IconButton
            label={collapsed ? t`Expand sidebar` : t`Collapse sidebar`}
            className="jv-nav__toggle"
            aria-expanded={!collapsed}
            onClick={onToggleCollapsed}
          >
            {collapsed ? (
              <PanelLeftOpen aria-hidden="true" size={16} />
            ) : (
              <PanelLeftClose aria-hidden="true" size={16} />
            )}
          </IconButton>
        )}
      </div>

      {/* Styled as a button, never as a nav item: it must not pick up the
          selected-route treatment. That regression made it unreadable before.
          This is the product's one filled brand control (DESIGN.md, brand
          use #1) — writing is the thing Journiv exists for. */}
      <Button
        variant="brand"
        className="jv-nav__new"
        disabled={offline}
        title={offline ? t`New entries need a connection` : t`New entry`}
        aria-label={t`New entry`}
        {...(offline
          ? {}
          : {
              nativeButton: false,
              render: (
                <Link
                  to="/timeline/new"
                  search={{ q: "" }}
                  onClick={onNavigate}
                />
              ),
            })}
      >
        <Plus aria-hidden="true" size={16} />
        <span className="jv-nav__label">
          <Trans>New entry</Trans>
        </span>
      </Button>

      {QUICK_LOG_ENABLED ? (
        /* The quieter sibling of "New entry": a lightweight capture that opens
           the Quick Log sheet rather than routing anywhere (docs/features/quicklog.md).
           Outline, not brand — writing a full entry stays the emphasised action. */
        <Button
          variant="outline"
          className="jv-nav__quick-log"
          title={t`Quick log`}
          aria-label={t`Quick log`}
          onClick={() => {
            onNavigate?.();
            shell.openQuickLog();
          }}
        >
          <Zap aria-hidden="true" size={16} />
          <span className="jv-nav__label">
            <Trans>Quick log</Trans>
          </span>
        </Button>
      ) : null}

      <nav className="jv-nav__group" aria-label={t`Views`}>
        <NavItem
          to="/timeline"
          onNavigate={onNavigate}
          icon={<Clock3 aria-hidden="true" size={16} />}
        >
          {t`Timeline`}
        </NavItem>
        <NavItem
          to="/timeline"
          view="calendar"
          onNavigate={onNavigate}
          icon={<CalendarDays aria-hidden="true" size={16} />}
        >
          {t`Calendar`}
        </NavItem>
        <NavItem
          to="/timeline"
          view="media"
          onNavigate={onNavigate}
          icon={<Images aria-hidden="true" size={16} />}
        >
          {t`Media`}
        </NavItem>
        <InsightsNavItem onNavigate={onNavigate} />
        <MapNavItem onNavigate={onNavigate} />
        <NavItem
          to="/favorites"
          onNavigate={onNavigate}
          icon={<Star aria-hidden="true" size={16} />}
        >
          {t`Favorites`}
        </NavItem>
        <NavItem
          to="/drafts"
          onNavigate={onNavigate}
          icon={<FilePen aria-hidden="true" size={16} />}
        >
          {t`Drafts`}
        </NavItem>
      </nav>

      <p className="jv-nav__section" hidden={collapsed}>
        <Trans>Journals</Trans>
      </p>
      <nav className="jv-nav__group" aria-label={t`Journals`}>
        {isLoading && (
          <div
            className="jv-nav__loading"
            role="status"
            aria-label={t`Loading journals`}
          >
            <Skeleton height="1rem" width="70%" />
            <Skeleton height="1rem" width="55%" />
            <Skeleton height="1rem" width="62%" />
          </div>
        )}
        {isError && (
          <Button
            variant="ghost"
            className="jv-nav__item"
            onClick={() => refetch()}
          >
            <RefreshCw aria-hidden="true" size={15} />
            <Trans>Retry journals</Trans>
          </Button>
        )}
        {!isLoading &&
          !isError &&
          railJournals.map((journal) => (
            <JournalNavItem
              key={journal.id}
              journal={journal}
              onNavigate={onNavigate}
            />
          ))}
        {!isLoading && !isError && <AllJournalsItem onNavigate={onNavigate} />}
      </nav>

      <p className="jv-nav__section" hidden={collapsed}>
        <Trans>Library</Trans>
      </p>
      <nav className="jv-nav__group" aria-label={t`Library`}>
        <NavItem
          to="/settings/journaling/people"
          onNavigate={onNavigate}
          icon={<Users aria-hidden="true" size={16} />}
        >
          {t`People`}
        </NavItem>
        <NavItem
          to="/library/prompts"
          onNavigate={onNavigate}
          icon={<Sparkles aria-hidden="true" size={16} />}
        >
          {t`Prompts`}
        </NavItem>
        <NavItem
          to="/library/tags"
          onNavigate={onNavigate}
          icon={<Tags aria-hidden="true" size={16} />}
        >
          {t`Tags`}
        </NavItem>
        <NavItem
          to="/settings/journaling/moods"
          onNavigate={onNavigate}
          icon={<Smile aria-hidden="true" size={16} />}
        >
          {t`Moods`}
        </NavItem>
        <NavItem
          to="/settings/journaling/activities"
          onNavigate={onNavigate}
          icon={<Activity aria-hidden="true" size={16} />}
        >
          {t`Activities`}
        </NavItem>
        <NavItem
          to="/settings/journaling/goals"
          onNavigate={onNavigate}
          icon={<Target aria-hidden="true" size={16} />}
        >
          {t`Goals`}
        </NavItem>
      </nav>

      <div className="jv-nav__footer">
        <ThemeControl />
        <div className="jv-nav__account">
          {loadingUser ? (
            <div className="jv-nav__account-text">
              <Skeleton height="0.85rem" width="60%" />
              <Skeleton height="0.75rem" width="80%" />
            </div>
          ) : (
            <div className="jv-nav__account-text">
              <span className="jv-label jv-truncate">
                {user?.name || t`Journiv`}
              </span>
              <span className="jv-caption jv-truncate">{user?.email}</span>
            </div>
          )}
          <IconButton
            label={t`Settings`}
            onClick={() => {
              navigate({
                to: "/settings",
                search: { q: "" },
                state: { settingsFrom: fromHref },
              });
              onNavigate?.();
            }}
          >
            <Settings aria-hidden="true" size={16} />
          </IconButton>
          <IconButton
            label={t`Log out`}
            onClick={() => {
              const useSingleSignOut = user?.is_oidc_user === true;
              void signOut();
              onNavigate?.();
              if (useSingleSignOut) startOidcLogout();
            }}
          >
            <LogOut aria-hidden="true" size={16} />
          </IconButton>
        </div>
      </div>
    </div>
  );
}

/** Hover, focus or touch starts loading a list pane's chunk, as the router
 *  does for route chunks (`listPanes.ts`). */
function preloadOnIntent(view: "calendar" | "media") {
  const preload = () => preloadListPane(view);
  return { onMouseEnter: preload, onFocus: preload, onTouchStart: preload };
}

function NavItem({
  to,
  icon,
  children,
  onNavigate,
  view,
}: {
  to:
    | "/timeline"
    | "/favorites"
    | "/drafts"
    | "/settings/journaling/people"
    | "/library/prompts"
    | "/library/tags"
    | "/settings/journaling/moods"
    | "/settings/journaling/activities"
    | "/settings/journaling/goals";
  icon?: ReactNode;
  children: ReactNode;
  onNavigate?: () => void;
  /** Timeline / Calendar / Media share the `/timeline` route and differ only by
   *  the `view` search param, so the active one is chosen by that param too. */
  view?: "calendar" | "media";
}) {
  const matchRoute = useMatchRoute();
  const currentView = useSearch({
    strict: false,
    select: (s) => (s as { view?: "calendar" | "media" }).view,
  });
  // Route matching, not pathname parsing: this stays correct when search
  // params change and when child routes are added.
  const routeMatches = Boolean(matchRoute({ to, fuzzy: true }));
  const selected =
    to === "/timeline" ? routeMatches && currentView === view : routeMatches;
  return (
    <Link
      to={to}
      search={view ? { q: "", view } : { q: "" }}
      onClick={onNavigate}
      {...(view ? preloadOnIntent(view) : {})}
      className={cx("jv-nav__item", selected && "is-selected")}
      aria-current={selected ? "page" : undefined}
      title={typeof children === "string" ? children : undefined}
    >
      {icon}
      <span className="jv-truncate jv-nav__label">{children}</span>
    </Link>
  );
}

function JournalNavItem({
  journal,
  onNavigate,
}: {
  journal: JournalResponse;
  onNavigate?: () => void;
}) {
  const matchRoute = useMatchRoute();
  const selected = Boolean(
    matchRoute({
      to: "/journals/$journalId",
      params: { journalId: journal.id },
      fuzzy: true,
    }),
  );
  return (
    <Link
      to="/journals/$journalId"
      params={{ journalId: journal.id }}
      search={{ q: "" }}
      onClick={onNavigate}
      className={cx("jv-nav__item", selected && "is-selected")}
      aria-current={selected ? "page" : undefined}
      title={journal.title}
    >
      <JournalDot journal={journal} size={15} className="jv-nav__item-dot" />
      <span className="jv-truncate jv-nav__label">{journal.title}</span>
    </Link>
  );
}

/** Insights lives in "Views": it is a way of looking at your own writing, not a
 *  Library entity to manage (docs/features/insights.md). Its own `{ tab, period }`
 *  search differs from the timeline `NavItem` contract, so it is a small
 *  standalone link like `AllJournalsItem`. */
function InsightsNavItem({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useLingui();
  const matchRoute = useMatchRoute();
  const selected = Boolean(matchRoute({ to: "/insights" }));
  return (
    <Link
      to="/insights"
      search={{ tab: "overview", period: 30 }}
      onClick={onNavigate}
      className={cx("jv-nav__item", selected && "is-selected")}
      aria-current={selected ? "page" : undefined}
      title={t`Insights`}
    >
      <ChartNoAxesCombined aria-hidden="true" size={16} />
      <span className="jv-truncate jv-nav__label">
        <Trans>Insights</Trans>
      </span>
    </Link>
  );
}

/** Map (Atlas) — another way of navigating the timeline: your located Moments on
 *  a map. A Journiv Plus surface, but the nav item is always shown; the route
 *  renders the locked state for a non-Plus instance (docs/features/atlas.md). Its
 *  `{ tab }` search differs from the timeline `NavItem` contract, so — like
 *  Insights — it is a small standalone link. */
function MapNavItem({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useLingui();
  const plus = usePlusCapability();
  const matchRoute = useMatchRoute();
  const selected = Boolean(matchRoute({ to: "/atlas", fuzzy: true }));
  // Only where the server has it, as in the More tab. A link still explains.
  if (!plus.isSupporter) return null;
  return (
    <Link
      to="/atlas"
      search={{ tab: "map" }}
      onClick={onNavigate}
      className={cx("jv-nav__item", selected && "is-selected")}
      aria-current={selected ? "page" : undefined}
      title={t`Map`}
    >
      <MapPin aria-hidden="true" size={16} />
      <span className="jv-truncate jv-nav__label">
        <Trans>Map</Trans>
      </span>
    </Link>
  );
}

/** Opens the Journals screen — the only route to archived journals and to
 *  creating or managing any journal. */
function AllJournalsItem({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useLingui();
  const matchRoute = useMatchRoute();
  // Open invitations to shared journals live on the Journals pane.
  const invitations = useInvitationCount();
  const count = formatNumber(invitations);
  const selected = Boolean(matchRoute({ to: "/journals" }));
  return (
    <Link
      to="/journals"
      search={{ q: "" }}
      onClick={onNavigate}
      className={cx("jv-nav__item", selected && "is-selected")}
      aria-current={selected ? "page" : undefined}
      title={
        invitations
          ? plural(invitations, {
              one: `All journals, ${count} invitation`,
              other: `All journals, ${count} invitations`,
            })
          : t`All journals`
      }
    >
      <Library aria-hidden="true" size={16} />
      <span className="jv-truncate jv-nav__label">
        <Trans>All journals</Trans>
      </span>
      {invitations > 0 && (
        <span className="jv-nav__badge">
          <span aria-hidden="true">{count}</span>
          <span className="sr-only">
            {plural(invitations, {
              one: `${count} invitation`,
              other: `${count} invitations`,
            })}
          </span>
        </span>
      )}
    </Link>
  );
}

const THEMES: Array<{
  mode: ThemeMode;
  label: MessageDescriptor;
  icon: ReactNode;
}> = [
  {
    mode: "light",
    label: msg`Light theme`,
    icon: <Sun aria-hidden="true" />,
  },
  {
    mode: "dark",
    label: msg`Dark theme`,
    icon: <Moon aria-hidden="true" />,
  },
  {
    mode: "system",
    label: msg`Match system theme`,
    icon: <Monitor aria-hidden="true" />,
  },
];

function ThemeControl() {
  const { t } = useLingui();
  const theme = useTheme();
  return (
    <ToggleGroup
      spacing={0}
      variant="outline"
      size="sm"
      className="jv-theme-control"
      aria-label={t`Theme`}
      value={[theme.mode]}
      onValueChange={([next]) => {
        // A group with one selectable option never emits an empty value here,
        // but guard anyway: deselecting the current theme means nothing.
        if (next) theme.set(next as ThemeMode);
      }}
    >
      {THEMES.map((option) => (
        <ToggleGroupItem
          key={option.mode}
          value={option.mode}
          aria-label={t(option.label)}
          title={t(option.label)}
        >
          {option.icon}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
