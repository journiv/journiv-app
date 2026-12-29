import { Dialog } from "@base-ui/react";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useMatchRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { X } from "lucide-react";
import {
  createContext,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { currentUserQuery, instanceConfigQuery } from "../../api/query/options";
import { goUp, pageAbove, returnTo } from "../../app/router/tabs";
import { AppConfirmDialog } from "../../components/journiv/AppConfirmDialog";
import { Button } from "../../components/ui/button";
import { IconButton } from "../../components/ui/icon-button";
import { type LeaveAttempt, useLeaveGuard } from "../../lib/useLeaveGuard";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { usePhone } from "../../lib/usePhone";
import { useKeyboardInset } from "../editor/useKeyboardInset";
import { BackIcon } from "../shell/NavigationButton";
import { UpdatesLicensePage } from "./admin/UpdatesLicensePage";
import { UsersPage } from "./admin/UsersPage";
import { AppSettingsPage } from "./app/AppSettingsPage";
import { ReminderPage } from "./reminder/ReminderPage";
import { AppearancePage } from "./appearance/AppearancePage";
import { ExportPage } from "./backup/ExportPage";
import { ImportPage } from "./backup/ImportPage";
import { IntegrationsPage } from "./integrations/IntegrationsPage";
import { MarkdownSyncPage } from "./markdownSync/MarkdownSyncPage";
import { ProfilePage } from "./profile/ProfilePage";
import { SettingsIndex, SettingsNavigation } from "./SettingsNavigation";
import { SettingsPageTitle } from "./SettingsSection";
import { SecurityPage } from "./security/SecurityPage";
import { type SettingsNavItem, settingsItem } from "./settingsNav";
import { AboutPage } from "./support/AboutPage";
import { HelpPage } from "./support/HelpPage";
import "./settings.css";

/** The route the modal knows how to show. `AppShell` reads it from route
 *  `staticData` and only mounts this component when one is present. */
export type SettingsSection = "index" | SettingsNavItem["id"];

/** Above this width Settings is a centred modal; at or below it is a
 *  full-screen routed flow (docs/features/settings.md). Matches the app's own
 *  persistent-pane breakpoint (DESIGN.md). */
export const SETTINGS_DESKTOP_QUERY = "(min-width: 1101px)";

/** What the modal's fixed action bar needs to render a page's primary Save. */
type SettingsSaveState = {
  pending: boolean;
  canSave: boolean;
  /** Resting label, default "Save changes". */
  label?: string;
  /** Label while pending, default "Saving…". */
  pendingLabel?: string;
};

type SettingsFormContextValue = {
  /** A page with an editable form calls this as its dirty state changes. The
   *  modal then guards every dismissal — X, Escape, backdrop, section switch,
   *  browser Back. */
  setDirty: (dirty: boolean) => void;
  /** Latest primary-save handler for the modal action bar. Held in a ref so a
   *  page can pass a fresh closure every render without re-arming effects. */
  saveRef: MutableRefObject<(() => void) | null>;
  /** Publishes (or clears, with null) the action bar's button state. */
  setSaveState: (state: SettingsSaveState | null) => void;
};

const SettingsFormContext = createContext<SettingsFormContextValue>({
  setDirty: () => {},
  saveRef: { current: null },
  setSaveState: () => {},
});

/** Registers a page's unsaved-changes state with the modal's dismissal guard.
 *  Clears itself on unmount so a discarded page cannot keep the guard armed. */
export function useSettingsDirty(dirty: boolean) {
  const { setDirty } = useContext(SettingsFormContext);
  useEffect(() => {
    setDirty(dirty);
    return () => setDirty(false);
  }, [dirty, setDirty]);
}

/**
 * A settings page with one primary Save calls this instead of `useSettingsDirty`.
 * It arms the dismissal guard AND surfaces the Save control in the modal's fixed
 * action bar (docs/features/settings.md) — the page keeps its own `<form>` and
 * submit logic; the bar just calls `onSave`. Every field is a primitive or a
 * ref-held closure, so passing a fresh object each render is fine.
 */
export function useSettingsForm(options: {
  dirty: boolean;
  pending: boolean;
  canSave: boolean;
  onSave: () => void;
  label?: string;
  pendingLabel?: string;
}) {
  const { setDirty, saveRef, setSaveState } = useContext(SettingsFormContext);
  const { dirty, pending, canSave, onSave, label, pendingLabel } = options;

  // Keep the newest handler without making effects depend on its identity.
  saveRef.current = onSave;

  useEffect(() => {
    setDirty(dirty);
    return () => setDirty(false);
  }, [dirty, setDirty]);

  useEffect(() => {
    setSaveState({ pending, canSave, label, pendingLabel });
    return () => setSaveState(null);
  }, [pending, canSave, label, pendingLabel, setSaveState]);
}

export function SettingsModal({ section }: { section: SettingsSection }) {
  const { t } = useLingui();
  const router = useRouter();
  const navigate = useNavigate();
  const matchRoute = useMatchRoute();
  const phone = usePhone();
  const desktop = useMediaQuery(SETTINGS_DESKTOP_QUERY);
  const onIntegrationsDetail = Boolean(
    matchRoute({ to: "/settings/integrations/$provider" }),
  );
  const dirtyRef = useRef(false);
  const [dirty, setDirtyState] = useState(false);
  const saveRef = useRef<(() => void) | null>(null);
  const [saveState, setSaveState] = useState<SettingsSaveState | null>(null);
  const currentUser = useQuery(currentUserQuery());
  const isAdmin = currentUser.data?.role === "admin";
  const instanceConfig = useQuery(instanceConfigQuery());
  const markdownSyncAvailable =
    instanceConfig.data?.markdown_sync_available === true;

  const setDirty = useCallback((next: boolean) => {
    // The guard is asked before React has rendered again.
    dirtyRef.current = next;
    setDirtyState(next);
  }, []);

  const formContext = useMemo<SettingsFormContextValue>(
    () => ({ setDirty, saveRef, setSaveState }),
    [setDirty],
  );

  // One guard for every path out of a dirty form: the section links, the
  // programmatic close below, and browser Back all pass through it. The native
  // reload prompt is left off — the guard is for in-app dismissal.
  const [leaving, setLeaving] = useState<LeaveAttempt | null>(null);
  useLeaveGuard({
    enableBeforeUnload: false,
    unsaved: dirty,
    shouldAsk: () => dirtyRef.current,
    onAttempt: setLeaving,
  });

  const settingsFrom = router.state.location.state.settingsFrom;

  const close = useCallback(() => {
    if (settingsFrom) returnTo(router.history, settingsFrom);
    else if (phone) router.history.replace("/more");
    else navigate({ to: "/timeline", search: { q: "" } });
  }, [settingsFrom, phone, router, navigate]);

  // Desktop never sits on the bare index (the route redirects); a viewport that
  // grows past the breakpoint while `/settings` is open is the one exception.
  useEffect(() => {
    if (section === "index" && desktop) {
      navigate({
        to: "/settings/profile",
        search: { q: "" },
        state: (prev) => prev,
        replace: true,
      });
    }
  }, [section, desktop, navigate]);

  // Administration is absent from navigation for ordinary users. A direct
  // deep link is also returned to Profile before the admin query can mount.
  useEffect(() => {
    if (
      (section === "users" || section === "updatesLicense") &&
      currentUser.data &&
      !isAdmin
    ) {
      navigate({
        to: "/settings/profile",
        search: { q: "" },
        state: (prev) => prev,
        replace: true,
      });
    }
  }, [currentUser.data, isAdmin, navigate, section]);

  const sectionLabel =
    section === "index"
      ? t`Settings`
      : onIntegrationsDetail
        ? "Immich"
        : t(settingsItem(section).label);

  // Only while there is something to save. A page whose changes were undone by
  // hand is as clean as one that was never touched.
  const showActionBar = saveState != null && (dirty || saveState.pending);
  const frameRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);

  return (
    <SettingsFormContext.Provider value={formContext}>
      <Dialog.Root
        open
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop className="z-[42] fixed inset-0 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
          {/* Always "Settings", whichever page the heading below names. */}
          <Dialog.Popup
            className="jv-settings-popup"
            aria-label={t`Settings`}
            // A page on a phone, so it starts at its name. On the arrow, a tap
            // on the row before would leave a focus ring there.
            initialFocus={phone ? titleRef : undefined}
          >
            <SettingsFrame frameRef={frameRef} active={!desktop}>
              {/* The window's own header — a flex sibling above the one scroll
                  owner, never sticky (DESIGN.md). A phone has one way out of
                  every page, the arrow, which does what the swipe and
                  Android's Back do. Wider windows close from anywhere. */}
              <div className="jv-settings__topbar">
                {(phone || section !== "index") && (
                  <IconButton
                    label={
                      phone
                        ? t`Back`
                        : onIntegrationsDetail
                          ? t`Back to integrations`
                          : t`Back to settings`
                    }
                    className="jv-settings__back"
                    onClick={() =>
                      goUp(
                        router.history,
                        pageAbove(router.history.location.pathname) ?? "/more",
                        { state: { settingsFrom } },
                      )
                    }
                  >
                    <BackIcon />
                  </IconButton>
                )}
                <h1 className="jv-settings__title" ref={titleRef} tabIndex={-1}>
                  {desktop ? t`Settings` : sectionLabel}
                </h1>
                {!phone && (
                  <IconButton
                    label={t`Close settings`}
                    className="jv-settings__close"
                    onClick={close}
                  >
                    <X aria-hidden="true" size={18} />
                  </IconButton>
                )}
              </div>

              {desktop && (
                <div className="jv-settings__nav">
                  <SettingsNavigation
                    isAdmin={isAdmin}
                    markdownSyncAvailable={markdownSyncAvailable}
                  />
                </div>
              )}

              <main
                className="jv-settings__content"
                ref={contentRef}
                tabIndex={-1}
                aria-label={sectionLabel}
              >
                <SettingsPageTitle.Provider
                  value={desktop ? null : sectionLabel}
                >
                  <div className="jv-settings__scroll">
                    {section === "index" && (
                      <SettingsIndex
                        isAdmin={isAdmin}
                        markdownSyncAvailable={markdownSyncAvailable}
                      />
                    )}
                    {section === "profile" && <ProfilePage />}
                    {section === "security" && <SecurityPage />}
                    {section === "appearance" && <AppearancePage />}
                    {section === "app" && <AppSettingsPage />}
                    {section === "reminder" && <ReminderPage />}
                    {section === "integrations" && <IntegrationsPage />}
                    {section === "users" && isAdmin && <UsersPage />}
                    {section === "updatesLicense" && isAdmin && (
                      <UpdatesLicensePage />
                    )}
                    {section === "import" && <ImportPage />}
                    {section === "export" && <ExportPage />}
                    {section === "markdownSync" && <MarkdownSyncPage />}
                    {section === "help" && <HelpPage />}
                    {section === "about" && <AboutPage />}
                  </div>
                </SettingsPageTitle.Provider>
                {showActionBar && (
                  <SaveBar
                    state={saveState}
                    contentRef={contentRef}
                    onSave={() => saveRef.current?.()}
                  />
                )}
              </main>
            </SettingsFrame>
          </Dialog.Popup>
        </Dialog.Portal>
        <AppConfirmDialog
          open={leaving !== null}
          onOpenChange={(open) => {
            if (!open) setLeaving(null);
          }}
          title={t`Discard your changes?`}
          description={t`The changes on this page aren’t saved yet.`}
          confirmLabel={t`Discard changes`}
          cancelLabel={t`Keep editing`}
          destructive
          onConfirm={() => {
            setLeaving(null);
            leaving?.proceed();
          }}
        />
      </Dialog.Root>
    </SettingsFormContext.Provider>
  );
}

/** Above the keyboard while one is open: the Save bar is the bottom of what can
 *  be seen, and the field being typed in stays in view. */
function SettingsFrame({
  frameRef,
  active,
  children,
}: {
  frameRef: RefObject<HTMLDivElement | null>;
  active: boolean;
  children: ReactNode;
}) {
  useKeyboardInset(frameRef, active, showFocusedField);
  return (
    <div className="jv-settings" ref={frameRef}>
      {children}
    </div>
  );
}

function showFocusedField(within: HTMLElement) {
  const field = document.activeElement;
  if (
    field instanceof HTMLElement &&
    within.contains(field) &&
    field.matches("input, textarea, select")
  )
    field.scrollIntoView({ block: "nearest" });
}

/**
 * The page's one primary Save. A flex sibling of the scroll owner, never a
 * layer over it (DESIGN.md). Pages register it with `useSettingsForm`.
 */
function SaveBar({
  state,
  contentRef,
  onSave,
}: {
  state: SettingsSaveState;
  contentRef: RefObject<HTMLElement | null>;
  onSave: () => void;
}) {
  const { t } = useLingui();
  const barRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = barRef.current;
    const content = contentRef.current;
    // The bar takes its room from the page, so the field that was just changed
    // may now be behind it.
    if (content) showFocusedField(content);
    return () => {
      // It goes once everything is saved. Pressed with the keyboard, it would
      // take the focus with it.
      if (bar?.contains(document.activeElement))
        content?.focus({ preventScroll: true });
    };
  }, [contentRef]);
  return (
    <div className="jv-settings__actionbar" ref={barRef}>
      <Button
        type="button"
        variant="default"
        className="data-disabled:pointer-events-none data-disabled:opacity-50"
        disabled={!state.canSave || state.pending}
        // A browser takes the focus from a disabled button, out of Settings.
        focusableWhenDisabled
        onClick={onSave}
      >
        {state.pending
          ? (state.pendingLabel ?? t`Saving…`)
          : (state.label ?? t`Save changes`)}
      </Button>
    </div>
  );
}
