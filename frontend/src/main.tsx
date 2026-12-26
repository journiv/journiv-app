import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "@lingui/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import "./styles/index.css";
import { setInAppBack } from "./platform/backButton";
import { followBackSwipe } from "./platform/backSwipe";
import { isNativeApp, nativePlatform } from "./platform/env";
import { initPlatform, markNativeDocument } from "./platform/initPlatform";
import { hasServer } from "./platform/serverUrl";
import { router } from "./app/router";
import { canSwipeBack, goBackOnPhone } from "./app/router/tabs";
import { isPhone } from "./lib/usePhone";
import { createAppQueryClient } from "./app/queryClient";
import { applyTheme, followDeviceTheme, readTheme } from "./app/theme";
import { applyUserTheme } from "./features/theme/applyUserTheme";
import { readUserTheme } from "./features/theme/themeStorage";
import {
  applyUiExperiment,
  readUiExperiment,
} from "./features/theme/uiExperiment";
import { restoreDrafts } from "./features/editor/restoreDrafts";
import { restoreRecordings } from "./features/editor/restoreRecordings";
import { finishErasing } from "./features/editor/unsavedWriting";
import { startLaunchActions } from "./app/launchActions";
import { retireRootFlutterWorker } from "./app/retireRootFlutterWorker";
import {
  hydrateOfflineCache,
  purgeOfflineCache,
  revalidatePersistedQueries,
  subscribeOfflineCache,
  teardownOfflineCache,
} from "./app/offline/offlineCache";
import {
  getBootMode,
  initBootMode,
  subscribeBootMode,
} from "./app/offline/offlineMode";
import { registerServiceWorker } from "./app/pwa/registerServiceWorker";
import {
  registerOfflineCachePurge,
  registerOfflineCacheSubscribe,
  sessionStore,
} from "./api/auth/session";
import { Toaster } from "./components/ui/toast";
import {
  activateEnglish,
  activateStartupLanguage,
  i18n,
} from "./app/i18n/i18n";

markNativeDocument();

// iOS shows `:active` only on a page that listens for touches (touch.css).
document.addEventListener("touchstart", () => {}, { passive: true });

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Missing application root");
const root = createRoot(rootElement);
const queryClient = createAppQueryClient();
// English is bundled and active from the start (docs/architecture/i18n.md).
activateEnglish();
applyTheme(readTheme());
followDeviceTheme();
// Personalization layer (colour / font / text size) — a <style> we render from
// the stored structured theme. Applied after applyTheme so there is no flash.
applyUserTheme(readUserTheme());
// TEMPORARY: UI-feel A/B experiment layer (docs/features/personalization.md). Softened primitives
// and pane separation, toggled from Settings → Appearance. Appended after the
// user theme so it wins while active. Remove with uiExperiment.ts.
applyUiExperiment(readUiExperiment());

// The offline cache module has no dependency on session.ts (avoids a
// cycle); session.ts calls back through these registrations instead: purge
// on logout / a definite 401, and (re)subscribe from adopt() -- a fresh
// sign-in has no hint yet at boot, so without this the subscription boot
// started never learns the userId and nothing gets persisted for it.
registerOfflineCachePurge((userId) => {
  teardownOfflineCache();
  return purgeOfflineCache(userId).catch(() => {
    // Session teardown must complete even if browser storage cannot be erased.
  });
});
registerOfflineCacheSubscribe((userId) => {
  subscribeOfflineCache(queryClient, userId);
});

/** Restoring goes on after this; the app only stops waiting for it. */
const RESTORE_TIMEOUT_MS = 2000;

/** A phone's own ways back lead through the tabs. */
function followBackGestures() {
  const { history } = router;
  setInAppBack(() => (isPhone() ? goBackOnPhone(history) : undefined));
  if (nativePlatform() !== "ios") return;
  followBackSwipe({
    canGoBack: () => isPhone() && canSwipeBack(history),
    onPageChange: (listener) => {
      history.subscribe(listener);
      router.subscribe("onRendered", listener);
    },
  });
}

async function boot() {
  // The app's server address, which every request below needs.
  await initPlatform();
  // The app has no service workers: its files are already on the device.
  // Must finish before the service worker registers and before the session
  // restore request goes out, so a stale root-scoped Flutter worker can
  // never intercept either.
  if (!isNativeApp()) await retireRootFlutterWorker();

  // Until a server is chosen there is no session to restore, and an earlier
  // user's cached content must not show.
  const connected = hasServer();
  const hint = connected ? sessionStore.readHint() : null;
  // Concurrent, not sequential: an offline cold launch must paint cached
  // content in well under a second, not stare at the splash for the full
  // restore timeout before hydration even starts (docs/features/pwa.md).
  const [restoreResult] = await Promise.all([
    connected ? sessionStore.restore() : ("unauthenticated" as const),
    hydrateOfflineCache(queryClient, hint?.userId),
    // Load the chosen language before first render, so the first frame is
    // already in it. A catalog that fails or is slow (offline, or a deploy
    // changed its chunk) never holds the app back: it starts in English.
    activateStartupLanguage(),
    // Before any screen lists or opens drafts and unfinished recordings.
    Promise.race([
      Promise.all([restoreDrafts(), restoreRecordings()]),
      new Promise((resolve) => setTimeout(resolve, RESTORE_TIMEOUT_MS)),
    ]),
  ]);
  // Waits for the rest of the restore itself.
  void finishErasing();
  initBootMode(restoreResult);
  // An authenticated boot must use IndexedDB as stale-while-revalidate, not
  // as a second source of truth. Mark only the allowlisted persisted queries
  // stale before render; a later offline -> normal upgrade does the same and
  // immediately refreshes any active cached screen.
  if (getBootMode() === "normal") {
    void revalidatePersistedQueries(queryClient);
  }
  const unsubscribeBootMode = subscribeBootMode((mode) => {
    if (mode === "normal") void revalidatePersistedQueries(queryClient);
  });
  const unsubscribeOfflineCache = subscribeOfflineCache(
    queryClient,
    sessionStore.getUserId(),
  );
  void unsubscribeBootMode; // kept alive for the app's lifetime
  void unsubscribeOfflineCache; // kept alive for the app's lifetime

  followBackGestures();
  root.render(
    <StrictMode>
      <I18nProvider i18n={i18n}>
        <QueryClientProvider client={queryClient}>
          <Toaster>
            <RouterProvider router={router} />
          </Toaster>
        </QueryClientProvider>
      </I18nProvider>
    </StrictMode>,
  );

  void startLaunchActions(router);

  // After first render, not before: a registration competing with the boot
  // restore request above would slow down the launch the user sees.
  if (!isNativeApp()) registerServiceWorker();
}

void boot();
