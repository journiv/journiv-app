import {
  type ProbeAnswer,
  type ProbePath,
  probeServer,
} from "../../platform/authBridge";
import type { NativeErrorKind } from "../../platform/nativePlugins";
import { normalizeServerUrl } from "../../platform/serverUrl";

/** The first server release the app can sign in to. Shown to people only; the
 *  app decides by `REQUIRED_CAPABILITIES`, never by comparing versions. */
export const MIN_SERVER_VERSION = "0.1.0-beta.33";
const REQUIRED_CAPABILITIES = ["mobile_auth_v1", "mobile_cors_v1"];

const CONFIG_PATH = "/api/v1/instance/config";
const PROBE_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;

export type ConnectionSecurity = "encrypted" | "privateHttp" | "publicHttp";

export type ServerCheck =
  | { kind: "ok"; url: string; security: ConnectionSecurity }
  | { kind: "invalidAddress" }
  /** Journiv answers here, but only under the name in its `DOMAIN_NAME`. */
  | { kind: "wrongName" }
  | { kind: "tooOld"; version?: string }
  | { kind: "notJourniv" }
  /** Something in front of the server wants its own sign-in. */
  | { kind: "blocked" }
  | { kind: "serverError" }
  | { kind: "unreachable"; reason: NativeErrorKind };

/** Hosts that are only reachable from the same home or private network. */
function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host.includes(":"))
    return host === "::1" || /^(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(host);
  const octets = host.split(".");
  if (octets.length === 4 && octets.every((part) => /^\d{1,3}$/.test(part))) {
    const [a, b] = octets.map(Number);
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      // Tailscale and other carrier-grade NAT addresses.
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  return (
    !host.includes(".") ||
    /\.(local|localhost|lan|internal|home\.arpa|ts\.net)$/.test(host)
  );
}

export function connectionSecurity(serverUrl: string): ConnectionSecurity {
  const { protocol, hostname } = new URL(serverUrl);
  if (protocol === "https:") return "encrypted";
  return isPrivateHost(hostname) ? "privateHttp" : "publicHttp";
}

function parseObject(body: string | undefined): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(body ?? "");
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Where a redirect moved the server to, when it is still the same request
 *  and doesn't give up encryption. */
function redirectedServer(from: string, answer: ProbeAnswer): string | null {
  if (!answer.location) return null;
  let target: URL;
  try {
    target = new URL(answer.location, `${from}${CONFIG_PATH}`);
  } catch {
    return null;
  }
  if (from.startsWith("https:") && target.protocol !== "https:") return null;
  if (!target.pathname.endsWith(CONFIG_PATH) || target.search) return null;
  return normalizeServerUrl(
    `${target.origin}${target.pathname.slice(0, -CONFIG_PATH.length)}`,
  );
}

const ask = (serverUrl: string, path: ProbePath) =>
  probeServer(serverUrl, path, PROBE_TIMEOUT_MS);

async function serverVersion(
  serverUrl: string,
  config: Record<string, unknown>,
): Promise<string | undefined> {
  if (typeof config.server_version === "string") return config.server_version;
  const version = parseObject(
    (await ask(serverUrl, "/api/v1/health")).body,
  )?.version;
  return typeof version === "string" ? version : undefined;
}

async function checkAddress(
  serverUrl: string,
  redirects = 0,
): Promise<ServerCheck> {
  const answer = await ask(serverUrl, CONFIG_PATH);
  const { status = 0 } = answer;
  if (answer.errorKind || !status)
    return { kind: "unreachable", reason: answer.errorKind ?? "other" };
  if (status >= 300 && status < 400) {
    const next = redirectedServer(serverUrl, answer);
    return next && next !== serverUrl && redirects < MAX_REDIRECTS
      ? checkAddress(next, redirects + 1)
      : { kind: "notJourniv" };
  }
  if (status === 400 && /invalid host header/i.test(answer.body ?? ""))
    return { kind: "wrongName" };
  if (status === 401 || status === 403) return { kind: "blocked" };
  if (status >= 500) return { kind: "serverError" };

  const config = status === 200 ? parseObject(answer.body) : null;
  // `oidc_enabled` has been in this answer since long before the app.
  if (typeof config?.oidc_enabled !== "boolean") return { kind: "notJourniv" };
  const capabilities = Array.isArray(config.capabilities)
    ? config.capabilities
    : [];
  if (!REQUIRED_CAPABILITIES.every((name) => capabilities.includes(name)))
    return { kind: "tooOld", version: await serverVersion(serverUrl, config) };
  return {
    kind: "ok",
    url: serverUrl,
    security: connectionSecurity(serverUrl),
  };
}

/** Journiv answered, even if this app can't use it. */
const isJourniv = (check: ServerCheck) =>
  check.kind === "ok" || check.kind === "tooOld" || check.kind === "wrongName";

/** How much a failure says about the server; lower is more. One that answered
 *  says more than one that didn't, except that a certificate problem hides the
 *  real server while plain HTTP may reach something else on the same host. */
function failureRank(check: ServerCheck): number {
  if (check.kind === "blocked" || check.kind === "serverError") return 0;
  if (check.kind === "unreachable") return check.reason === "tls" ? 1 : 3;
  return 2;
}

/**
 * Finds the Journiv server behind what someone typed: an address copied from
 * the browser, with or without `https://`, or with a page's path at the end.
 * Sends nothing private, so trying plain HTTP here is safe; the caller asks
 * before using it.
 */
export async function checkServer(input: string): Promise<ServerCheck> {
  // Journiv's own pages have `?q=` in their address.
  const address = input.replace(/[?#].*$/s, "");
  const typed = normalizeServerUrl(address);
  if (!typed) return { kind: "invalidAddress" };

  const candidates = [typed];
  // A page's address: the server may be at any level above it.
  const { origin } = new URL(typed);
  for (let url = typed; url !== origin; ) {
    url = url.slice(0, url.lastIndexOf("/"));
    candidates.push(url);
  }
  // Without a scheme we guessed https; many home servers have only http.
  if (!address.includes("://"))
    candidates.push(
      ...candidates.map((url) => url.replace(/^https:/, "http:")),
    );

  // All at once, so a port that never answers is waited for only once. The
  // order still decides: https wins over http.
  const checks = candidates.map((candidate) => checkAddress(candidate));
  let failure: ServerCheck | undefined;
  for (const pending of checks) {
    const check = await pending;
    if (isJourniv(check)) return check;
    if (!failure || failureRank(check) < failureRank(failure)) failure = check;
  }
  return failure ?? { kind: "invalidAddress" };
}
