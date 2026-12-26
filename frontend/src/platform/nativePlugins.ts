import { registerPlugin } from "@capacitor/core";

/**
 * The mobile app's native features. Import this only with `import()` from code
 * that runs in the app: it keeps the packages out of the web app's bundle
 * (checked by scripts/build-native.mjs). Types may be imported normally.
 */
export { App } from "@capacitor/app";
export { Browser } from "@capacitor/browser";
export { FileTransfer } from "@capacitor/file-transfer";
export { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
export { Preferences } from "@capacitor/preferences";
export { Share } from "@capacitor/share";

/** Why a request got no answer. "cancelled" is the user closing single
 *  sign-on; "localNetwork" is iOS refusing access to the home network. */
export type NativeErrorKind =
  | "offline"
  | "dns"
  | "refused"
  | "timeout"
  | "tls"
  | "localNetwork"
  | "cancelled"
  | "other";

/**
 * Methods resolve for every outcome the page can act on, and reject only when
 * the shell itself fails. A server's refusal carries `status` and the raw
 * `body`; no answer at all carries `errorKind`.
 */
export type NativeAnswer = {
  accessToken?: string;
  user?: { [key: string]: unknown };
  status?: number;
  body?: string;
  errorKind?: NativeErrorKind;
};

/** The contract for the shell's own plugin: docs/features/mobile-app.md. */
export interface JournivAuthPlugin {
  /** One GET. Redirects are reported, not followed. */
  probeServer(options: { serverUrl: string; path: string }): Promise<{
    status?: number;
    body?: string;
    location?: string;
    errorKind?: NativeErrorKind;
  }>;
  login(options: {
    serverUrl: string;
    email: string;
    password: string;
  }): Promise<NativeAnswer>;
  startOidc(options: {
    serverUrl: string;
    oidcOrigin: string;
  }): Promise<NativeAnswer>;
  refresh(options: { serverUrl: string }): Promise<{
    status: "restored" | "unauthenticated" | "offline";
    accessToken?: string;
  }>;
  changePassword(options: {
    serverUrl: string;
    accessToken: string;
    currentPassword: string;
    newPassword: string;
  }): Promise<NativeAnswer>;
  clearSession(options: { serverUrl: string }): Promise<void>;
}

/** Where the installed build came from. */
export type DistributionChannel = "sideload" | "appstore" | "play";

/** What only the shell knows about itself. */
export interface JournivShellPlugin {
  getDistributionChannel(): Promise<{ channel: DistributionChannel }>;
}

/** "needsDownload" means the phone's maker has a model for the language, but it
 *  isn't on this phone yet. */
export type SpeechSupport = "ready" | "needsDownload" | "unsupported";

export type SpeechAnswer =
  | { status: "done"; text: string }
  | { status: "needsDownload" | "unsupported" | "unreadableAudio" };

/** Speech to text on the phone. Not in the Android shell yet. */
export interface JournivSpeechPlugin {
  /** `preferred` is the first of the phone's own languages that is offered. */
  getLanguages(): Promise<{ languages: string[]; preferred?: string }>;
  getSupport(options: { language: string }): Promise<{ status: SpeechSupport }>;
  install(options: { language: string }): Promise<{ status: SpeechSupport }>;
  /** `file` is a name in the folder "speech" of the app's cache. */
  transcribe(options: {
    file: string;
    language: string;
  }): Promise<SpeechAnswer>;
}

export const JournivShell = registerPlugin<JournivShellPlugin>("JournivShell");
export const JournivAuth = registerPlugin<JournivAuthPlugin>("JournivAuth");
export const JournivSpeech =
  registerPlugin<JournivSpeechPlugin>("JournivSpeech");
