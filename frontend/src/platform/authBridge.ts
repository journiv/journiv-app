import type { LoginResponse } from "../api/generated/types.gen";
import { ApiError } from "../api/client/errors";
import type {
  JournivAuthPlugin,
  NativeAnswer,
  NativeErrorKind,
} from "./nativePlugins";
import { getServerUrl, ServerNotChosenError } from "./serverUrl";

/**
 * The mobile app's sign-in, done by the shell's own `JournivAuth` plugin.
 *
 * The plugin keeps the refresh token in the phone's secure storage and never
 * hands it to the page. The page gets only what a browser page gets: a
 * short-lived access token (docs/features/mobile-app.md).
 */

/** The user closed the single sign-on window. Not a failure to report. */
export class SignInCancelledError extends Error {
  constructor() {
    super("Sign-in was cancelled");
    this.name = "SignInCancelledError";
  }
}

/** The module, not the plugin: a plugin answers to every method name, `then`
 *  included, so awaiting one directly never finishes. */
const plugins = () => import("./nativePlugins");

function chosenServer(): string {
  const serverUrl = getServerUrl();
  if (!serverUrl) throw new ServerNotChosenError();
  return serverUrl;
}

function parseBody(body: string | undefined): unknown {
  if (!body) return undefined;
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

/** Turns a refusal into the error the generated client would have thrown, so
 *  callers need not know which of the two sent the request. */
function toError(answer: NativeAnswer): Error {
  if (answer.errorKind === "cancelled") return new SignInCancelledError();
  const body = parseBody(answer.body);
  const detail = (body as { detail?: unknown } | undefined)?.detail;
  return new ApiError(typeof detail === "string" ? detail : "Request failed", {
    status: answer.errorKind ? undefined : answer.status,
    body,
    cause: answer.errorKind,
  });
}

/** The page's session from one sign-in call. If the shell itself fails, no
 *  server gave an answer, and callers are told exactly that. */
async function signIn(
  call: (plugin: JournivAuthPlugin, serverUrl: string) => Promise<NativeAnswer>,
): Promise<LoginResponse> {
  const serverUrl = chosenServer();
  const { JournivAuth } = await plugins();
  const answer = await call(JournivAuth, serverUrl).catch(
    (cause): NativeAnswer => {
      console.error("The app's sign-in plugin failed", cause);
      return { errorKind: "other" };
    },
  );
  if (!answer.accessToken || !answer.user) throw toError(answer);
  return {
    access_token: answer.accessToken,
    token_type: "bearer",
    user: answer.user,
  };
}

export function signInInApp(email: string, password: string) {
  return signIn((plugin, serverUrl) =>
    plugin.login({ serverUrl, email, password }),
  );
}

/** Opens the identity provider in the phone's browser and finishes sign-in.
 *  `oidcOrigin` is the address the provider sends the browser back to. */
export function signInWithSsoInApp(oidcOrigin?: string | null) {
  return signIn((plugin, serverUrl) =>
    plugin.startOidc({
      serverUrl,
      oidcOrigin: oidcOrigin || new URL(serverUrl).origin,
    }),
  );
}

export function changePasswordInApp(
  accessToken: string,
  currentPassword: string,
  newPassword: string,
) {
  return signIn((plugin, serverUrl) =>
    plugin.changePassword({
      serverUrl,
      accessToken,
      currentPassword,
      newPassword,
    }),
  );
}

export type RefreshAnswer =
  | { accessToken: string }
  | "unauthenticated"
  | "offline";

/** A new access token from the stored session. "unauthenticated" only when
 *  there is none or the server refused it; anything else is "offline". */
export async function refreshInApp(timeoutMs: number): Promise<RefreshAnswer> {
  try {
    const serverUrl = chosenServer();
    const answer = await withTimeout(
      (await plugins()).JournivAuth.refresh({ serverUrl }),
      timeoutMs,
    );
    if (answer.status === "unauthenticated") return "unauthenticated";
    return answer.status === "restored" && answer.accessToken
      ? { accessToken: answer.accessToken }
      : "offline";
  } catch {
    return "offline";
  }
}

/** Deletes the stored session for the chosen server from this phone. */
export async function clearSessionInApp(): Promise<void> {
  const serverUrl = chosenServer();
  await (await plugins()).JournivAuth.clearSession({ serverUrl });
}

export type ProbePath = "/api/v1/instance/config" | "/api/v1/health";

export type ProbeAnswer = {
  status?: number;
  body?: string;
  location?: string;
  errorKind?: NativeErrorKind;
};

/** Asks an address whether Journiv is there. The shell sends the request, so
 *  the answer is readable even when the server refuses the app's page. */
export async function probeServer(
  serverUrl: string,
  path: ProbePath,
  timeoutMs: number,
): Promise<ProbeAnswer> {
  try {
    return await withTimeout(
      (await plugins()).JournivAuth.probeServer({ serverUrl, path }),
      timeoutMs,
    );
  } catch (error) {
    return { errorKind: error instanceof TimeoutError ? "timeout" : "other" };
  }
}

class TimeoutError extends Error {}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TimeoutError()), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
