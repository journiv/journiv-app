import { apiBaseUrl } from "../api/client/baseUrl";
import { nativePlatform } from "../platform/env";

/**
 * Media URL helpers that are not tied to the Quill document.
 *
 * Journiv serves every attachment from `/api/v1/media/<id>/signed?…`, where the
 * `uid/exp/sig` query string is a short-lived credential that differs between
 * two fetches of the same file. Anything that needs to compare or de-duplicate
 * media across surfaces must key on the path, which is stable.
 *
 * The API always sends these addresses root-relative, and that is the form
 * documents, queries and drafts hold. The page is not always served by the
 * Journiv server (the mobile app bundles it), so an address is completed with
 * the server's own only at the moment it reaches the DOM: `resolveMediaUrl` on
 * the way in, `canonicalMediaUrl` on the way back out.
 */

/** The configured server address, normalized as the browser reports it, with
 *  no trailing slash. Empty when the page and the API share an origin. */
function serverBase(): string {
  const base = apiBaseUrl();
  if (!base) return "";
  const url = new URL(base, window.location.origin);
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** Answered by the Android shell (MediaRelay.kt). */
const RELAY_PATH = "/_journiv_media_/";

/**
 * Where the page can load the server's media from: the server, except in the
 * Android app when the server has no HTTPS. That page is `https:`, and the
 * WebView then blocks images, sound and video from an `http:` IP address,
 * whatever the app allows. The shell gets them for it.
 */
function mediaBase(): string {
  const base = serverBase();
  return base.startsWith("http://") && nativePlatform() === "android"
    ? `${window.location.origin}${RELAY_PATH}${base.slice("http://".length)}`
    : base;
}

/** A root-relative address from the API at the server itself, for requests.
 *  Use `resolveMediaUrl` for what an element or style loads. */
export function serverAddress(path: string): string {
  return `${serverBase()}${path}`;
}

/**
 * The address the browser should load for a media URL from the API.
 *
 * Only root-relative addresses are completed. Local previews (`blob:`) and
 * absolute addresses, such as an identity provider's profile picture, are
 * already loadable and pass through.
 */
export function resolveMediaUrl(source: string): string;
export function resolveMediaUrl(
  source: string | null | undefined,
): string | undefined;
export function resolveMediaUrl(source: string | null | undefined) {
  if (!source?.startsWith("/")) return source ?? undefined;
  return `${mediaBase()}${source}`;
}

/** Undo `resolveMediaUrl`: the root-relative form the API sent. */
export function canonicalMediaUrl(source: string): string {
  for (const base of [mediaBase(), serverBase()]) {
    if (base && source.startsWith(`${base}/`)) return source.slice(base.length);
  }
  return source;
}

/** Parse a media URL that belongs to this Journiv server, or null for any
 *  other address. The result never includes a sub-path the server is under. */
export function serverMediaUrl(source: string): URL | null {
  const base = new URL(serverBase() || window.location.origin);
  const folder = base.pathname.replace(/\/$/, "");
  try {
    // Read as the browser will read it, from the page: `https:host/…` is a
    // path on an https page and another host everywhere else. `//host/…` names
    // another server, so it is not root-relative.
    const path = canonicalMediaUrl(source);
    const url = new URL(
      path.startsWith("/") && !path.startsWith("//")
        ? serverAddress(path)
        : path,
      window.location.href,
    );
    if (url.origin !== base.origin) return null;
    if (!folder) return url;
    // Something else may run beside Journiv on the same host.
    if (!url.pathname.startsWith(`${folder}/`)) return null;
    url.pathname = url.pathname.slice(folder.length);
    return url;
  } catch {
    return null;
  }
}

/** CSS `background-image` value for a media URL. */
export function mediaBackgroundImage(source: string): string {
  const url = resolveMediaUrl(source).replace(/["\\\n]/g, encodeURIComponent);
  return `url("${url}")`;
}

/** Path portion of a media URL — stable across re-signing and across the
 *  resolved and root-relative forms. */
export function mediaPath(source: string): string {
  return new URL(canonicalMediaUrl(source), window.location.origin).pathname;
}
