import { forgetAccounts, sessionStore } from "../../api/auth/session";
import { closeOfflineDb, offlineKv } from "../../app/offline/db";
import { teardownOfflineCache } from "../../app/offline/offlineCache";
import { STORAGE_TIMEOUT_MS, withTimeout } from "../../lib/withTimeout";
import { openPageAfresh } from "../../platform/openPage";
import { getServerUrl, saveServerUrl } from "../../platform/serverUrl";
import { oidcReturnToStore } from "../auth/oidc";
import { forgetSharedContent } from "../editor/sharedContent";

/**
 * Makes `url` the app's server and starts over on its sign-in page. The page
 * is loaded afresh so nothing in memory, such as an access token, can be sent
 * to the new server.
 */
export async function connectToServer(url: string): Promise<void> {
  // Also when the saved address couldn't be read: what is stored here may
  // belong to another server.
  if (getServerUrl() !== url) {
    // What was shared with nobody signed in still waits for who comes next.
    if (sessionStore.getLastAccount())
      await withTimeout(forgetSharedContent(), STORAGE_TIMEOUT_MS).catch(
        () => {},
      );
    await forgetAccounts();
    teardownOfflineCache();
    await withTimeout(offlineKv.clear(), STORAGE_TIMEOUT_MS);
    await closeOfflineDb();
    oidcReturnToStore.clear();
  }
  await saveServerUrl(url);
  openPageAfresh("/login");
}
