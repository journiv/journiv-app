import { Dialog } from "@base-ui/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Outlet,
  useLocation,
  useMatches,
  useRouter,
} from "@tanstack/react-router";
import { X } from "lucide-react";
import { type CSSProperties, lazy, Suspense, useEffect, useState } from "react";
import { sessionStore } from "../../api/auth/session";
import { ApiError } from "../../api/client/errors";
import { currentUserQuery } from "../../api/query/options";
import { useBootMode } from "../../app/offline/offlineMode";
import { IconButton } from "../../components/ui/icon-button";
import { cx } from "../../lib/cx";
import { useKeyboardOpen } from "../../lib/useKeyboardOpen";
import { usePhone } from "../../lib/usePhone";
import { useSendWaiting } from "../drafts/useSendWaiting";
import type { SettingsSection } from "../settings/SettingsModal";
import { AppSidebar } from "./AppSidebar";
import { OfflineBar } from "./OfflineBar";
import { ShellContext } from "./shellContext";
import { TabBar } from "./TabBar";
import { UpdateBar } from "./UpdateBar";
import {
  NAV_WIDTH_MAX,
  NAV_WIDTH_MIN,
  useSidebarLayout,
} from "./useSidebarLayout";
import "./shell.css";

// Re-exported for existing importers; the context itself lives in shellContext
// to keep the AppShell ↔ AppSidebar module pair free of a cycle.
export { useShell } from "./shellContext";

const SettingsModal = lazy(async () => ({
  default: (await import("../settings/SettingsModal")).SettingsModal,
}));
const QuickLogSheet = lazy(async () => ({
  default: (await import("../quicklog/QuickLogSheet")).QuickLogSheet,
}));

export function AppShell() {
  const { t } = useLingui();
  const location = useLocation();
  const matches = useMatches();
  // Declarative, from the route tree — not a pathname regex. Adding a detail
  // route only requires `staticData: { pane: "detail" }` on that route.
  const detailActive = matches.some(
    (match) => match.staticData?.pane === "detail",
  );
  // Same declarative read for the Settings overlay: a `staticData.settings`
  // route means "open the Settings modal on this section" (docs/features/settings.md).
  const settingsSection = matches
    .map((match) => match.staticData?.settings)
    .find((value): value is SettingsSection => Boolean(value));

  const [drawerOpen, setDrawerOpen] = useState(false);
  // Quick Log is a single-session capture. Bumping `quickLogKey` on every open
  // remounts the sheet so its form state and moment identity start clean, while
  // leaving it mounted on close lets the overlay animate out.
  const [quickLogOpen, setQuickLogOpen] = useState(false);
  const [quickLogKey, setQuickLogKey] = useState(0);
  const [hasUnsavedDraft, setHasUnsavedDraft] = useState(false);
  const router = useRouter();
  const queryClient = useQueryClient();
  const currentUser = useQuery(currentUserQuery());
  const offline = useBootMode() === "offline-restricted";
  useSendWaiting();
  const sidebar = useSidebarLayout();
  const phone = usePhone();
  const keyboardOpen = useKeyboardOpen();
  const withTabBar =
    phone &&
    !keyboardOpen &&
    !matches.some((match) => match.staticData?.tabBar === "hidden");

  // Signed out after the route was allowed, but before the effect below
  // listens. Checked once: signing out changes the location.
  useEffect(() => {
    if (sessionStore.getUserId() !== undefined) return;
    queryClient.clear();
    void router.navigate({
      to: "/login",
      search: { returnTo: router.state.location.href },
    });
  }, [queryClient, router]);

  useEffect(() => {
    const signOut = () => {
      queryClient.clear();
      void router.navigate({
        to: "/login",
        search: { returnTo: location.href },
      });
    };
    const unsubscribe = sessionStore.subscribe((accessToken) => {
      if (!accessToken) signOut();
    });
    // Only a definite "no" from a reachable server clears the session here.
    // An unanswered request (offline, DNS, timeout) is not proof of sign-out
    // — docs/architecture/frontend.md, src/api/client/errors.ts.
    // After a sign-out it is no news: ending the session again would go to the
    // sign-in page again, before it has loaded, and so on without end.
    if (
      sessionStore.getUserId() !== undefined &&
      currentUser.isError &&
      currentUser.error instanceof ApiError &&
      (currentUser.error.status === 401 || currentUser.error.status === 403)
    )
      sessionStore.clear();
    return unsubscribe;
  }, [
    currentUser.isError,
    currentUser.error,
    location.href,
    queryClient,
    router,
  ]);

  return (
    <ShellContext.Provider
      value={{
        openNavigation: () => setDrawerOpen(true),
        openQuickLog: () => {
          setQuickLogKey((key) => key + 1);
          setQuickLogOpen(true);
        },
        hasUnsavedDraft,
        setHasUnsavedDraft,
      }}
    >
      <div
        className={cx(
          "jv-shell",
          detailActive && "is-detail",
          sidebar.collapsed && "is-nav-collapsed",
          sidebar.dragging && "is-nav-resizing",
          withTabBar && "has-tab-bar",
        )}
        style={{ "--nav-width": `${sidebar.width}px` } as CSSProperties}
      >
        {offline && <OfflineBar />}
        {!phone && (
          <Dialog.Root open={drawerOpen} onOpenChange={setDrawerOpen}>
            <Dialog.Portal>
              <Dialog.Backdrop className="z-30 fixed inset-0 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
              <Dialog.Popup className="jv-drawer">
                <Dialog.Title className="sr-only">
                  <Trans>Journiv navigation</Trans>
                </Dialog.Title>
                <IconButton
                  label={t`Close navigation`}
                  variant="secondary"
                  className="jv-drawer__close"
                  onClick={() => setDrawerOpen(false)}
                >
                  <X aria-hidden="true" size={17} />
                </IconButton>
                <AppSidebar
                  user={currentUser.data}
                  loadingUser={currentUser.isLoading}
                  onNavigate={() => setDrawerOpen(false)}
                />
              </Dialog.Popup>
            </Dialog.Portal>
          </Dialog.Root>
        )}

        <aside className="jv-shell__nav" aria-label={t`Primary navigation`}>
          <AppSidebar
            user={currentUser.data}
            loadingUser={currentUser.isLoading}
            collapsed={sidebar.collapsed}
            onToggleCollapsed={sidebar.toggle}
          />
        </aside>
        {/* Drag (or arrow-key) to resize; pulling it under the collapse
            threshold snaps the nav to its icon rail. Double-click resets. */}
        {/* biome-ignore lint/a11y/useSemanticElements: a focusable, keyboard-operable splitter; <hr> cannot take focus or value attributes */}
        <div
          className="jv-shell__resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label={t`Resize navigation`}
          aria-valuemin={NAV_WIDTH_MIN}
          aria-valuemax={NAV_WIDTH_MAX}
          aria-valuenow={sidebar.expandedWidth}
          tabIndex={0}
          onPointerDown={sidebar.startDrag}
          onDoubleClick={sidebar.reset}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") sidebar.resizeBy(-sidebar.step);
            else if (event.key === "ArrowRight") sidebar.resizeBy(sidebar.step);
            else if (event.key === "Enter") sidebar.toggle();
            else return;
            event.preventDefault();
          }}
        />
        <Outlet />

        {settingsSection && (
          <Suspense fallback={null}>
            <SettingsModal section={settingsSection} />
          </Suspense>
        )}

        {quickLogKey > 0 && (
          <Suspense fallback={null}>
            <QuickLogSheet
              key={quickLogKey}
              open={quickLogOpen}
              onOpenChange={setQuickLogOpen}
            />
          </Suspense>
        )}

        <UpdateBar />
        {withTabBar && <TabBar />}
      </div>
    </ShellContext.Provider>
  );
}
