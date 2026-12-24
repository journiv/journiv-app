import { sessionStore } from "../api/auth/session";
import { initBootMode } from "../app/offline/offlineMode";

/** Starts the app as main.tsx does for someone who signed in earlier, while
 *  the server can't be reached. Keeps the session hint a test has written. */
export async function bootOffline() {
  if (!localStorage.getItem("journiv.session-hint.v1")) {
    localStorage.setItem(
      "journiv.session-hint.v1",
      JSON.stringify({
        version: 1,
        userId: "user-1",
        signedInAt: new Date().toISOString(),
      }),
    );
  }
  const fetch = globalThis.fetch;
  globalThis.fetch = () => Promise.reject(new TypeError("Failed to fetch"));
  try {
    initBootMode(await sessionStore.restore());
  } finally {
    globalThis.fetch = fetch;
  }
}
