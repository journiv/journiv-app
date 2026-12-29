import { handleBackButton } from "./backButton";
import { pauseSoundInBackground } from "./backgroundSound";
import { loadDistributionChannel } from "./distribution";
import { isNativeApp, nativePlatform } from "./env";
import { openExternalLinksInBrowser } from "./externalLinks";
import { loadAppVersion } from "./request";
import { clearSavedFiles } from "./saveFile";
import { loadServerUrl } from "./serverUrl";
import { followTextSize } from "./textSize";

/** Marks the document so CSS can tell the app from a browser, and applies the
 *  phone's text size. Synchronous, so both hold before anything renders. Does
 *  nothing in a browser. */
export function markNativeDocument() {
  if (!isNativeApp()) return;
  const { dataset } = document.documentElement;
  dataset.native = "true";
  const platform = nativePlatform();
  if (platform) dataset.platform = platform;
  followTextSize();
}

/**
 * Loads what the app must know before its first request. Does nothing in a
 * browser. Never rejects: without a readable address the app starts as if no
 * server had been chosen, a missing version only leaves out a header, and an
 * unknown channel only hides Plus offers.
 */
export async function initPlatform(): Promise<void> {
  if (!isNativeApp()) return;
  // Asks the system not to clear drafts and recordings when storage runs low.
  // iOS refuses, so both also have a second copy (secondCopies.ts).
  void navigator.storage?.persist?.().catch(() => {});
  openExternalLinksInBrowser();
  pauseSoundInBackground();
  void clearSavedFiles().catch(() => {});
  if (nativePlatform() === "android") {
    void handleBackButton().catch((error) =>
      console.error("The back button isn't handled", error),
    );
  }
  const results = await Promise.allSettled([
    loadServerUrl(),
    loadAppVersion(),
    loadDistributionChannel(),
  ]);
  for (const result of results) {
    if (result.status === "rejected") {
      console.error("App startup step failed", result.reason);
    }
  }
}
