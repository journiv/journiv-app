import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  lazyRouteComponent,
  Outlet,
  type RouterHistory,
  redirect,
  useParams,
} from "@tanstack/react-router";
import { BookOpenText, Compass, Library } from "lucide-react";
import { Suspense } from "react";
import { sessionStore } from "../../api/auth/session";
import {
  DetailPaneFallback,
  ListPaneFallback,
  WorkspacePaneFallback,
} from "../../components/journiv/RouteFallback";
import { StatusView } from "../../components/journiv/StatusView";
import { Button } from "../../components/ui/button";
import {
  validateAtlasSearch,
  validatePlaceDetailSearch,
} from "../../features/atlas/atlasSearch";
import { LoginPage } from "../../features/auth/LoginPage";
import { OidcFinishPage } from "../../features/auth/OidcFinishPage";
import { safeReturnTo } from "../../features/auth/returnTo";
import { SignUpPage } from "../../features/auth/SignUpPage";
import { AppShell } from "../../features/shell/AppShell";
import { Workspace } from "../../features/shell/Workspace";
import { isPhone, usePhone } from "../../lib/usePhone";
import { isNativeApp } from "../../platform/env";
import { hasServer } from "../../platform/serverUrl";
import { getBootMode } from "../offline/offlineMode";
import { crossFadePageChanges } from "./pageTransition";
import { type Tab, trackTabs } from "./tabs";

/**
 * `lazyRouteComponent` (not plain `React.lazy`) wraps every route-level chunk:
 * it is a drop-in Suspense-throwing component like `React.lazy`, but also
 * exposes a static `.preload()` that starts the same dynamic import without
 * mounting anything. The router calls `route.options.component.preload()` on
 * `<Link>` hover/touch under `defaultPreload: "intent"` — plain `React.lazy`
 * has no such hook, which is why hovering a sidebar item prefetched nothing
 * before this change. Where a route's `component` wraps the lazy page in a
 * manual `<Suspense>` (for a pane-content fallback, or a static sibling),
 * that wrapper re-exposes `.preload` itself, below, so the router still finds
 * it on `route.options.component`.
 */
const ReaderPage = lazyRouteComponent(
  () => import("../../features/reader/ReaderPage"),
  "ReaderPage",
);
const EntryEditorPage = lazyRouteComponent(
  () => import("../../features/editor/EntryEditorPage"),
  "EntryEditorPage",
);
const JournalsPage = lazyRouteComponent(
  () => import("../../features/journals/JournalsPage"),
  "JournalsPage",
);
const PeoplePage = lazyRouteComponent(
  () => import("../../features/library/PeoplePage"),
  "PeoplePage",
);
const ActivitiesPage = lazyRouteComponent(
  () => import("../../features/library/ActivitiesPage"),
  "ActivitiesPage",
);
const GoalsPage = lazyRouteComponent(
  () => import("../../features/library/GoalsPage"),
  "GoalsPage",
);
const MoodsPage = lazyRouteComponent(
  () => import("../../features/library/MoodsPage"),
  "MoodsPage",
);
const TagsPage = lazyRouteComponent(
  () => import("../../features/library/TagsPage"),
  "TagsPage",
);
const TagDetailPage = lazyRouteComponent(
  () => import("../../features/library/TagDetailPage"),
  "TagDetailPage",
);
const InsightsPage = lazyRouteComponent(
  () => import("../../features/insights/InsightsPage"),
  "InsightsPage",
);
const AtlasPage = lazyRouteComponent(
  () => import("../../features/atlas/AtlasPage"),
  "AtlasPage",
);
const AtlasPlaceDetailPage = lazyRouteComponent(
  () => import("../../features/atlas/AtlasPlaceDetailPage"),
  "AtlasPlaceDetailPage",
);
const PromptLibraryPage = lazyRouteComponent(
  () => import("../../features/prompts/PromptLibraryPage"),
  "PromptLibraryPage",
);
const DraftsPage = lazyRouteComponent(
  () => import("../../features/drafts/DraftsPage"),
  "DraftsPage",
);
const MorePage = lazyRouteComponent(
  () => import("../../features/more/MorePage"),
  "MorePage",
);
const FavoritesPage = lazyRouteComponent(
  () => import("../../features/favorites/FavoritesPage"),
  "FavoritesPage",
);

/** The mobile app only: choosing which server to use. */
const ConnectPage = lazyRouteComponent(
  () => import("../../features/connect/ConnectPage"),
  "ConnectPage",
);

function NothingSelected() {
  const { t } = useLingui();
  return (
    <div className="jv-pane-status">
      <StatusView
        icon={<BookOpenText size={22} />}
        title={t`Nothing selected`}
        description={t`Choose a moment from the timeline to read it.`}
      />
    </div>
  );
}

function JournalsIndex() {
  const { t } = useLingui();
  return (
    <main className="jv-shell__panes">
      <Suspense fallback={<ListPaneFallback label={t`Loading journals…`} />}>
        <JournalsPage />
      </Suspense>
      <section className="jv-shell__page" aria-label={t`Journal detail`}>
        <div className="jv-pane-status">
          <StatusView
            icon={<Library size={22} />}
            title={t`Your journals`}
            description={t`Open a journal to browse its moments, or create a new one.`}
          />
        </div>
      </section>
    </main>
  );
}
// The route component is this wrapper, not `JournalsPage` itself — re-expose
// `.preload` so `<Link>` hover still finds it (see `lazyRouteComponent` note
// above `ReaderPage`).
JournalsIndex.preload = JournalsPage.preload;

/** The inert Journiv view painted behind the Settings modal. Settings is an
 *  overlay with real routes (docs/features/settings.md): the route renders the ordinary
 *  Timeline workspace and `AppShell` mounts the modal on top when a
 *  `staticData.settings` route matches. */
function SettingsBackground() {
  // On a phone Settings is opened from the More tab, so that is behind it.
  if (usePhone()) return <MoreRoute />;
  return (
    <Workspace>
      <NothingSelected />
    </Workspace>
  );
}
SettingsBackground.preload = async () => {
  if (isPhone()) await MorePage.preload?.();
};

function ReaderDetail() {
  const { t } = useLingui();
  return (
    <Workspace>
      <Suspense fallback={<DetailPaneFallback label={t`Loading entry…`} />}>
        <ReaderPage />
      </Suspense>
    </Workspace>
  );
}
ReaderDetail.preload = ReaderPage.preload;

function EditorDetail() {
  const { t } = useLingui();
  const { momentId } = useParams({ strict: false });
  return (
    <Workspace>
      {/* The title on screen is a field, which is no heading. */}
      <h1 className="sr-only">{momentId ? t`Edit entry` : t`New entry`}</h1>
      <Suspense fallback={<DetailPaneFallback label={t`Loading editor…`} />}>
        <EntryEditorPage />
      </Suspense>
    </Workspace>
  );
}
EditorDetail.preload = EntryEditorPage.preload;

const isMonth = (v: unknown): v is string =>
  typeof v === "string" && /^\d{4}-\d{2}$/.test(v);
const isDay = (v: unknown): v is string =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** An entity-scope id from the URL. Kept loose — it is only ever matched against
 *  a cached entity id and forwarded to `GET /moments`, never used as a storage
 *  key (unlike `draft`) — but length-capped so a junk link cannot bloat state. */
const asId = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 && v.length <= 64 ? v : undefined;

/**
 * Shared search for the list-pane routes. `view` selects the middle pane's mode
 * (list / calendar / media); `month` and `date` are the calendar's viewport and
 * selected day. They ride on the reader routes too so opening a moment from the
 * calendar or grid keeps that view mounted beside it.
 *
 * `person` / `tag` / `activity` / `mood` / `goal` scope the list to moments
 * associated with one Library entity (docs/features/library.md). At most one is meaningful
 * at a time; `useMomentScope` reads the first one set. They ride the reader
 * routes too, so opening a moment keeps the scope mounted beside it.
 */
const timelineSearch = (
  search: Record<string, unknown>,
): {
  q: string;
  view?: "calendar" | "media";
  month?: string;
  date?: string;
  person?: string;
  tag?: string;
  activity?: string;
  mood?: string;
  goal?: string;
} => ({
  q: typeof search.q === "string" ? search.q : "",
  view:
    search.view === "calendar" || search.view === "media"
      ? search.view
      : undefined,
  month: isMonth(search.month) ? search.month : undefined,
  date: isDay(search.date) ? search.date : undefined,
  person: asId(search.person),
  tag: asId(search.tag),
  activity: asId(search.activity),
  mood: asId(search.mood),
  goal: asId(search.goal),
});

/**
 * Reader search: the list-pane search plus `media`, the id of the moment media
 * item shown in the full-screen viewer. It rides only the two reader routes so
 * the viewer is deep-linkable and dismissed by Back. Shape-checked like every
 * other id in the URL.
 */
const readerSearch = (
  search: Record<string, unknown>,
): ReturnType<typeof timelineSearch> & { media?: string } => ({
  ...timelineSearch(search),
  media: asId(search.media),
});

/**
 * A new entry's local draft id, so a reload finds the writing it left behind.
 *
 * Only the two "new" routes carry it — an existing entry keys its draft on its
 * own id and needs nothing in the URL. The shape is validated because this
 * value becomes an IndexedDB key, and an unchecked one would let a crafted link
 * point the editor at an arbitrary record.
 */
const editorSearch = (
  search: Record<string, unknown>,
): {
  q: string;
  date?: string;
  draft?: string;
  prompt?: string;
  fromDrafts?: true;
} => ({
  ...timelineSearch(search),
  draft:
    typeof search.draft === "string" && UUID.test(search.draft)
      ? search.draft
      : undefined,
  // Set by the Drafts page. The draft was there before this session, so Cancel
  // must not delete it (docs/features/drafts.md).
  fromDrafts: search.fromDrafts === true || undefined,
  // A prompt to start the entry from (docs/features/prompts.md). The id becomes
  // a query key and, on save, the Moment's `prompt_id`, so it is shape-checked
  // for the same reason `draft` is.
  prompt:
    typeof search.prompt === "string" && UUID.test(search.prompt)
      ? search.prompt
      : undefined,
});

/**
 * Editor search for the "edit an existing moment" routes. `seedNote` is set by
 * Quick Log's "Continue as full entry" (docs/features/quicklog.md): the moment
 * already exists with its short text in `moment.note`, and this asks the editor
 * to seed that text into the entry body and clear the note on the first save.
 * It is a plain boolean flag, so an arbitrary value is coerced to `undefined`.
 */
const editSearch = (
  search: Record<string, unknown>,
): ReturnType<typeof timelineSearch> & {
  seedNote?: boolean;
  fromDrafts?: true;
} => ({
  ...timelineSearch(search),
  // Opened from Drafts, as in `editorSearch`.
  fromDrafts: search.fromDrafts === true || undefined,
  seedNote:
    search.seedNote === true || search.seedNote === "true" ? true : undefined,
});

/** Marks routes that own the detail pane. The shell reads this instead of
 *  parsing the pathname, so adding a detail route needs no shell change. */
const detailPane = { pane: "detail" } as const;
/** The editor also has the whole screen to itself on a phone. */
const editorPane = { pane: "detail", tabBar: "hidden" } as const;

const rootRoute = createRootRoute({
  component: () => <Outlet />,
  notFoundComponent: () => (
    <main className="jv-route-not-found">
      <StatusView
        heading
        icon={<Compass size={22} />}
        title={i18n._(msg`Page not found`)}
        description={i18n._(
          msg`The Journiv page you requested does not exist.`,
        )}
        action={
          <Button
            variant="secondary"
            nativeButton={false}
            render={<Link to="/timeline" search={{ q: "" }} replace />}
          >
            {i18n._(msg`Go to timeline`)}
          </Button>
        }
      />
    </main>
  ),
});

/** Offline-restricted sessions may enter only the cached reading routes, and
 *  write a new entry (`/timeline/new` and `/journals/$id/new` match below),
 *  which waits on this device. Editing an existing entry falls back to its
 *  reader; every other server-mutation surface to the cached timeline. */
function offlineReadOnlyDestination(pathname: string): string | null {
  const timelineEdit = pathname.match(/^\/timeline\/([^/]+)\/edit$/);
  if (timelineEdit) return `/timeline/${timelineEdit[1]}`;
  const journalEdit = pathname.match(/^\/journals\/([^/]+)\/([^/]+)\/edit$/);
  if (journalEdit) return `/journals/${journalEdit[1]}/${journalEdit[2]}`;

  const cachedReadRoute =
    pathname === "/" ||
    pathname === "/timeline" ||
    // The phone's other tabs open and say what needs a connection: a tab that
    // leads somewhere else looks broken.
    pathname === "/journals" ||
    pathname === "/insights" ||
    pathname === "/more" ||
    // What was written on this device, sent or not.
    pathname === "/drafts" ||
    /^\/timeline\/[^/]+$/.test(pathname) ||
    /^\/journals\/[^/]+$/.test(pathname) ||
    /^\/journals\/[^/]+\/[^/]+$/.test(pathname);
  return cachedReadRoute ? null : "/timeline";
}

/** The app needs a server before any page that talks to one. */
function requireServer() {
  if (!hasServer()) throw redirect({ to: "/connect" });
}

const protectedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "protected",
  beforeLoad: ({ location }) => {
    requireServer();
    // `main.tsx` awaits the boot session restore before the router ever
    // renders, so this read is synchronous and needs no async router work.
    // A live access token is the primary path; offline-restricted (cached
    // content, mutations disabled -- src/app/offline/offlineMode.ts) is the
    // one additional case that also renders the shell rather than /login.
    const authenticated = Boolean(sessionStore.getAccessToken());
    const offlineRestricted = getBootMode() === "offline-restricted";
    if (!authenticated && !offlineRestricted)
      throw redirect({ to: "/login", search: { returnTo: location.href } });
    if (offlineRestricted) {
      const destination = offlineReadOnlyDestination(location.pathname);
      if (destination) {
        const hash = location.hash ? `#${location.hash}` : "";
        throw redirect({ href: `${destination}${location.searchStr}${hash}` });
      }
    }
  },
  component: AppShell,
});
const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  beforeLoad: requireServer,
  validateSearch: (s: Record<string, unknown>) => ({
    returnTo: safeReturnTo(s.returnTo),
  }),
  component: LoginPage,
});
const signupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/signup",
  beforeLoad: requireServer,
  validateSearch: (s: Record<string, unknown>) => ({
    returnTo: safeReturnTo(s.returnTo),
  }),
  component: SignUpPage,
});
const connectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/connect",
  beforeLoad: () => {
    // Not a page in a browser. In the app, switching signs out first.
    if (!isNativeApp() || sessionStore.getUserId() !== undefined)
      throw redirect({ to: "/timeline", search: { q: "" } });
  },
  component: ConnectPage,
});
const oidcFinishRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/oidc-finish",
  validateSearch: (s: Record<string, unknown>) => ({
    ticket:
      typeof s.ticket === "string" &&
      s.ticket.length > 0 &&
      s.ticket.length <= 512
        ? s.ticket
        : undefined,
  }),
  component: OidcFinishPage,
});
const indexRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/timeline", search: { q: "" } });
  },
});
const timelineRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/timeline",
  validateSearch: timelineSearch,
  component: () => (
    <Workspace>
      <NothingSelected />
    </Workspace>
  ),
});
const timelineNewRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/timeline/new",
  validateSearch: editorSearch,
  staticData: editorPane,
  component: EditorDetail,
});
const timelineEditRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/timeline/$momentId/edit",
  validateSearch: editSearch,
  staticData: editorPane,
  component: EditorDetail,
});
const timelineMomentRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/timeline/$momentId",
  validateSearch: readerSearch,
  staticData: detailPane,
  component: ReaderDetail,
});
/** Settings routes. Real URLs, rendered as a centred modal on desktop and a
 *  full-screen flow on compact widths (docs/features/settings.md). `/settings` redirects to
 *  Profile on desktop and shows the section list on compact — the one place a
 *  single `matchMedia` read at navigation time is allowed (it is not reactive
 *  breakpoint state). The incoming `state.settingsFrom` is carried through the
 *  redirect so closing returns to the originating route. */
const settingsIndexRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/settings",
  validateSearch: timelineSearch,
  staticData: { settings: "index" },
  beforeLoad: ({ location, search }) => {
    const desktop =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(min-width: 1101px)").matches;
    // When Settings was opened from within the app, `state.settingsFrom` carries
    // the return target. `redirect()` does not forward history state, so let
    // those land on `/settings` and have `SettingsModal` do the desktop hop
    // (which preserves the state). A stateless direct hit redirects here.
    if (desktop && !location.state.settingsFrom)
      throw redirect({ to: "/settings/profile", search });
  },
  component: SettingsBackground,
});
const settingsProfileRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/settings/profile",
  validateSearch: timelineSearch,
  staticData: { settings: "profile" },
  component: SettingsBackground,
});
const settingsSecurityRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/settings/security",
  validateSearch: timelineSearch,
  staticData: { settings: "security" },
  component: SettingsBackground,
});
const settingsAppearanceRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/settings/appearance",
  validateSearch: timelineSearch,
  staticData: { settings: "appearance" },
  component: SettingsBackground,
});
const settingsAppRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/settings/app",
  validateSearch: timelineSearch,
  staticData: { settings: "app" },
  component: SettingsBackground,
});
const settingsReminderRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/settings/reminder",
  validateSearch: timelineSearch,
  staticData: { settings: "reminder" },
  // Only the app has this page.
  beforeLoad: ({ search }) => {
    if (!isNativeApp()) throw redirect({ to: "/settings", search });
  },
  component: SettingsBackground,
});
const settingsUsersRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/settings/admin/users",
  validateSearch: timelineSearch,
  staticData: { settings: "users" },
  component: SettingsBackground,
});
const settingsUpdatesLicenseRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/settings/admin/updates-license",
  validateSearch: timelineSearch,
  staticData: { settings: "updatesLicense" },
  component: SettingsBackground,
});
/** Tags graduated from the legacy `/settings/journaling/*` prefix to its own
 *  Library workspace. Keep the old URL working. */
const settingsTagsRedirectRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/settings/journaling/tags",
  beforeLoad: () => {
    throw redirect({ to: "/library/tags", search: { q: "" } });
  },
});
/** The list and the detail are both wide workspaces spanning the two content
 *  columns; opening a tag *pushes* to the detail (marketplace-style), it does
 *  not open a third pane (docs/features/library.md). So neither route carries `detailPane`
 *  and each renders one component. */
function TagsRoute() {
  const { t } = useLingui();
  return (
    <Suspense fallback={<WorkspacePaneFallback label={t`Loading Tags…`} />}>
      <TagsPage />
    </Suspense>
  );
}
TagsRoute.preload = TagsPage.preload;
const libraryTagsRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/library/tags",
  validateSearch: timelineSearch,
  component: TagsRoute,
});
function TagDetailRoute() {
  const { t } = useLingui();
  return (
    <Suspense fallback={<WorkspacePaneFallback label={t`Loading tag…`} />}>
      <TagDetailPage />
    </Suspense>
  );
}
TagDetailRoute.preload = TagDetailPage.preload;
const libraryTagRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/library/tags/$tagId",
  validateSearch: timelineSearch,
  component: TagDetailRoute,
});
/** Drafts uses the same wide one-component workspace as Library; opening one
 *  goes to the ordinary editor route (docs/features/drafts.md). */
function DraftsRoute() {
  const { t } = useLingui();
  return (
    <Suspense fallback={<WorkspacePaneFallback label={t`Loading Drafts…`} />}>
      <DraftsPage />
    </Suspense>
  );
}
DraftsRoute.preload = DraftsPage.preload;
const draftsRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/drafts",
  validateSearch: timelineSearch,
  component: DraftsRoute,
});
/** Favorites uses the same wide one-component workspace as Drafts; clicking a
 *  row opens the entry in the ordinary reader. */
function FavoritesRoute() {
  const { t } = useLingui();
  return (
    <Suspense
      fallback={<WorkspacePaneFallback label={t`Loading Favorites…`} />}
    >
      <FavoritesPage />
    </Suspense>
  );
}
FavoritesRoute.preload = FavoritesPage.preload;
const favoritesRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/favorites",
  validateSearch: timelineSearch,
  component: FavoritesRoute,
});
/** The last of the phone's tabs: everything that has no tab of its own. Wider
 *  screens have the sidebar for that and don't link here. */
function MoreRoute() {
  const { t } = useLingui();
  return (
    <Suspense fallback={<WorkspacePaneFallback label={t`Loading…`} />}>
      <MorePage />
    </Suspense>
  );
}
MoreRoute.preload = MorePage.preload;
const moreRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/more",
  component: MoreRoute,
});
/** Insights is a wide analysis workspace like Library, but read-only: one
 *  component, no detail pane, no `Workspace`. `tab` selects the Overview / Mood /
 *  Journals panel; `period` is the shared "Trend period" for the range-based
 *  charts. Both ride in the URL so a tab switch keeps the period and a link is
 *  shareable (docs/features/insights.md). */
const INSIGHTS_PERIODS = [7, 30, 90, 365] as const;
type InsightsPeriod = (typeof INSIGHTS_PERIODS)[number];
const insightsSearch = (
  search: Record<string, unknown>,
): { tab: "overview" | "mood" | "journals"; period: InsightsPeriod } => ({
  tab:
    search.tab === "mood" || search.tab === "journals"
      ? search.tab
      : "overview",
  period: INSIGHTS_PERIODS.includes(search.period as InsightsPeriod)
    ? (search.period as InsightsPeriod)
    : 30,
});
const promptLibrarySearch = (
  search: Record<string, unknown>,
): { tab: "discover" | "insights" } => ({
  tab: search.tab === "insights" ? "insights" : "discover",
});
function InsightsRoute() {
  const { t } = useLingui();
  return (
    <Suspense fallback={<WorkspacePaneFallback label={t`Loading Insights…`} />}>
      <InsightsPage />
    </Suspense>
  );
}
InsightsRoute.preload = InsightsPage.preload;
const insightsRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/insights",
  validateSearch: insightsSearch,
  component: InsightsRoute,
});
/** Atlas (Map) — a Journiv Plus surface, and a wide Library-style workspace:
 *  one component, no detail pane. Selecting a Moment routes to the ordinary
 *  Reader; the map camera and filters ride in the URL (docs/features/atlas.md). */
function AtlasRoute() {
  const { t } = useLingui();
  return (
    <Suspense fallback={<WorkspacePaneFallback label={t`Loading Map…`} />}>
      <AtlasPage />
    </Suspense>
  );
}
AtlasRoute.preload = AtlasPage.preload;
const atlasRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/atlas",
  validateSearch: validateAtlasSearch,
  component: AtlasRoute,
});
/** One place opened up — a wide pushed detail like Tag detail, not a third
 *  pane. Carries only the shared journal + date filters so the server can
 *  re-resolve the opaque place key (docs/features/atlas.md). */
function AtlasPlaceDetailRoute() {
  const { t } = useLingui();
  return (
    <Suspense fallback={<WorkspacePaneFallback label={t`Loading place…`} />}>
      <AtlasPlaceDetailPage />
    </Suspense>
  );
}
AtlasPlaceDetailRoute.preload = AtlasPlaceDetailPage.preload;
const atlasPlaceRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/atlas/places/$placeKey",
  validateSearch: validatePlaceDetailSearch,
  component: AtlasPlaceDetailRoute,
});
/** The prompt library is a wide Library-style workspace: one component, no
 *  detail pane. Choosing a prompt opens `/timeline/new?prompt=` rather than a
 *  third pane (docs/features/prompts.md). */
function PromptLibraryRoute() {
  const { t } = useLingui();
  return (
    <Suspense fallback={<WorkspacePaneFallback label={t`Loading Prompts…`} />}>
      <PromptLibraryPage />
    </Suspense>
  );
}
PromptLibraryRoute.preload = PromptLibraryPage.preload;
const libraryPromptsRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/library/prompts",
  validateSearch: promptLibrarySearch,
  component: PromptLibraryRoute,
});
function PeopleRoute() {
  const { t } = useLingui();
  return (
    <Suspense fallback={<WorkspacePaneFallback label={t`Loading People…`} />}>
      <PeoplePage />
    </Suspense>
  );
}
PeopleRoute.preload = PeoplePage.preload;
const settingsPeopleRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/settings/journaling/people",
  validateSearch: timelineSearch,
  component: PeopleRoute,
});
function MoodsRoute() {
  const { t } = useLingui();
  return (
    <Suspense fallback={<WorkspacePaneFallback label={t`Loading Moods…`} />}>
      <MoodsPage />
    </Suspense>
  );
}
MoodsRoute.preload = MoodsPage.preload;
const settingsMoodsRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/settings/journaling/moods",
  validateSearch: timelineSearch,
  component: MoodsRoute,
});
function ActivitiesRoute() {
  const { t } = useLingui();
  return (
    <Suspense
      fallback={<WorkspacePaneFallback label={t`Loading Activities…`} />}
    >
      <ActivitiesPage />
    </Suspense>
  );
}
ActivitiesRoute.preload = ActivitiesPage.preload;
const settingsActivitiesRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/settings/journaling/activities",
  validateSearch: timelineSearch,
  component: ActivitiesRoute,
});
function GoalsRoute() {
  const { t } = useLingui();
  return (
    <Suspense fallback={<WorkspacePaneFallback label={t`Loading Goals…`} />}>
      <GoalsPage />
    </Suspense>
  );
}
GoalsRoute.preload = GoalsPage.preload;
const settingsGoalsRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/settings/journaling/goals",
  validateSearch: timelineSearch,
  component: GoalsRoute,
});
const settingsIntegrationsRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/settings/integrations",
  validateSearch: timelineSearch,
  staticData: { settings: "integrations" },
  component: SettingsBackground,
});
/** The provider detail drill-down. Same `settings` section as the catalogue, so
 *  the modal chrome and the "Providers" nav item are unchanged across the
 *  drill-down — only the content pane swaps (docs/features/settings.md). A single-segment
 *  param, not a splat, so route matching stays unaffected elsewhere. Only
 *  `immich` is a real provider; an unknown or removed one (a stale bookmark) is
 *  redirected to the catalogue rather than 404ing. */
const settingsIntegrationProviderRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/settings/integrations/$provider",
  validateSearch: timelineSearch,
  staticData: { settings: "integrations" },
  beforeLoad: ({ params }) => {
    if (params.provider !== "immich")
      throw redirect({ to: "/settings/integrations", search: { q: "" } });
  },
  component: SettingsBackground,
});
const settingsImportRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/settings/data/import",
  validateSearch: timelineSearch,
  staticData: { settings: "import" },
  component: SettingsBackground,
});
const settingsExportRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/settings/data/export",
  validateSearch: timelineSearch,
  staticData: { settings: "export" },
  component: SettingsBackground,
});
const settingsMarkdownSyncRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/settings/data/markdown-sync",
  validateSearch: timelineSearch,
  staticData: { settings: "markdownSync" },
  component: SettingsBackground,
});
const settingsHelpRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/settings/support/help",
  validateSearch: timelineSearch,
  staticData: { settings: "help" },
  component: SettingsBackground,
});
const settingsAboutRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/settings/support/about",
  validateSearch: timelineSearch,
  staticData: { settings: "about" },
  component: SettingsBackground,
});
const journalsIndexRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/journals",
  validateSearch: timelineSearch,
  component: JournalsIndex,
});
const journalRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/journals/$journalId",
  validateSearch: timelineSearch,
  component: () => (
    <Workspace>
      <NothingSelected />
    </Workspace>
  ),
});
const journalNewRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/journals/$journalId/new",
  validateSearch: editorSearch,
  staticData: editorPane,
  component: EditorDetail,
});
const journalEditRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/journals/$journalId/$momentId/edit",
  validateSearch: editSearch,
  staticData: editorPane,
  component: EditorDetail,
});
const journalMomentRoute = createRoute({
  getParentRoute: () => protectedRoute,
  path: "/journals/$journalId/$momentId",
  validateSearch: readerSearch,
  staticData: detailPane,
  component: ReaderDetail,
});
const routeTree = rootRoute.addChildren([
  loginRoute,
  signupRoute,
  connectRoute,
  oidcFinishRoute,
  protectedRoute.addChildren([
    indexRoute,
    timelineRoute,
    timelineNewRoute,
    timelineEditRoute,
    timelineMomentRoute,
    settingsIndexRoute,
    settingsProfileRoute,
    settingsSecurityRoute,
    settingsAppearanceRoute,
    settingsAppRoute,
    settingsReminderRoute,
    settingsUsersRoute,
    settingsUpdatesLicenseRoute,
    settingsTagsRedirectRoute,
    libraryTagsRoute,
    libraryTagRoute,
    libraryPromptsRoute,
    insightsRoute,
    atlasRoute,
    atlasPlaceRoute,
    favoritesRoute,
    draftsRoute,
    moreRoute,
    settingsPeopleRoute,
    settingsMoodsRoute,
    settingsActivitiesRoute,
    settingsGoalsRoute,
    settingsIntegrationsRoute,
    settingsIntegrationProviderRoute,
    settingsImportRoute,
    settingsExportRoute,
    settingsMarkdownSyncRoute,
    settingsHelpRoute,
    settingsAboutRoute,
    journalsIndexRoute,
    journalRoute,
    journalNewRoute,
    journalEditRoute,
    journalMomentRoute,
  ]),
]);
export function createAppRouter(history?: RouterHistory) {
  const router = createRouter({
    routeTree,
    defaultPreload: "intent",
    ...(history ? { history } : {}),
  });
  trackTabs(router.history);
  crossFadePageChanges(router);
  return router;
}

export type AppRouter = ReturnType<typeof createAppRouter>;
export const router = createAppRouter();
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
  interface StaticDataRouteOption {
    pane?: "detail";
    /** On a phone, hides the tab bar while this route is open. */
    tabBar?: "hidden";
    /** Which Settings surface this route shows. `AppShell` reads it to mount
     *  the Settings modal without parsing the pathname (docs/features/settings.md). */
    settings?:
      | "index"
      | "profile"
      | "security"
      | "appearance"
      | "app"
      | "reminder"
      | "users"
      | "updatesLicense"
      | "integrations"
      | "import"
      | "export"
      | "markdownSync"
      | "help"
      | "about";
  }
  interface HistoryState {
    /** Full href of the route Settings was opened from, so closing can return
     *  there. Absent on a direct deep link — close then falls back to
     *  `/timeline`. */
    settingsFrom?: string;
    /** The phone tab a page is opened in, when it isn't the current one
     *  (tabs.ts). */
    tab?: Tab;
    /** Set when a tab was switched, which happens at once, without a fade. */
    tabSwitch?: boolean;
  }
}
