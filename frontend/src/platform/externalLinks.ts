/** Where a link leads if it leaves the app, or null. */
function externalUrl(link: HTMLAnchorElement): string | null {
  let url: URL;
  try {
    url = new URL(link.href);
  } catch {
    return null;
  }
  // Other schemes, such as mailto:, are the system's to open.
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return url.origin === window.location.origin ? null : url.href;
}

/**
 * Opens links to other sites in the phone's browser view on top of the app
 * (Safari View Controller, Chrome Custom Tabs), so closing it returns to where
 * the reader was. One listener covers every link, including those people wrote
 * in their entries.
 */
export function openExternalLinksInBrowser() {
  document.addEventListener(
    "click",
    (event) => {
      const link =
        event.target instanceof Element
          ? event.target.closest<HTMLAnchorElement>("a[href]")
          : null;
      // A click on a link in the editor places the cursor.
      if (!link || link.isContentEditable) return;
      const url = externalUrl(link);
      if (!url) return;
      event.preventDefault();
      void import("./nativePlugins")
        .then(({ Browser }) => Browser.open({ url }))
        .catch((error) => console.error("A link couldn't be opened", error));
    },
    // Before components that stop the click from reaching the document.
    { capture: true },
  );
}
