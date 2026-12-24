import { forgetAccounts } from "../../api/auth/session";
import { closeOfflineDb, offlineKv } from "../../app/offline/db";
import { teardownOfflineCache } from "../../app/offline/offlineCache";
import { openPageAfresh } from "../../platform/openPage";
import { getServerUrl, saveServerUrl } from "../../platform/serverUrl";
import { oidcReturnToStore } from "../auth/oidc";

/**
 * Makes `url` the app's server and starts over on its sign-in page. The page
 * is loaded afresh so nothing in memory, such as an access token, can be sent
 * to the new server.
 */
export async function connectToServer(url: string): Promise<void> {
  const current = getServerUrl();
  if (current && current !== url) {
    await forgetAccounts();
    teardownOfflineCache();
    await offlineKv.clear();
    await closeOfflineDb();
    oidcReturnToStore.clear();
  }
  await saveServerUrl(url);
  openPageAfresh("/login");
}
