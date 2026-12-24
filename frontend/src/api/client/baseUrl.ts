import { isNativeApp } from "../../platform/env";
import { getServerUrl, ServerNotChosenError } from "../../platform/serverUrl";

function isLoopbackHostname(hostname: string) {
  const normalized = hostname.toLowerCase();
  const octets = normalized.split(".");
  const isIpv4Loopback =
    octets.length === 4 &&
    octets[0] === "127" &&
    octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255);
  return (
    normalized === "localhost" ||
    isIpv4Loopback ||
    normalized === "[::1]" ||
    normalized === "::1"
  );
}

function validateCredentialedApiBaseUrl(baseUrl: string) {
  if (!baseUrl) return;

  const pageOrigin = globalThis.location?.origin;
  let parsed: URL;
  try {
    parsed = new URL(baseUrl, pageOrigin ?? "http://localhost");
  } catch {
    throw new Error("VITE_API_BASE_URL must be a valid URL");
  }

  if (
    parsed.protocol === "http:" &&
    !isLoopbackHostname(parsed.hostname) &&
    (!pageOrigin || parsed.origin !== pageOrigin)
  ) {
    throw new Error(
      "VITE_API_BASE_URL must use HTTPS for credentialed cross-origin requests; " +
        "HTTP is allowed only for loopback or a same-origin server configured with " +
        "ALLOW_INSECURE_COOKIE_AUTH_OVER_HTTP=true",
    );
  }
}

/** The Journiv server's address. Empty when it also serves this page. */
export function apiBaseUrl(): string {
  if (isNativeApp()) {
    // An empty address would send requests to the app's own bundled files,
    // which answer every path with the page. The HTTPS rule below protects the
    // refresh cookie, which the app doesn't use, so plain HTTP is allowed.
    const serverUrl = getServerUrl();
    if (!serverUrl) throw new ServerNotChosenError();
    return serverUrl;
  }
  const baseUrl = import.meta.env.VITE_API_BASE_URL ?? "";
  validateCredentialedApiBaseUrl(baseUrl);
  return baseUrl;
}
