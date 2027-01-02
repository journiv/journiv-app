import { type PluginListenerHandle, registerPlugin } from "@capacitor/core";

/**
 * The mobile app's native features. Import this only with `import()` from code
 * that runs in the app: it keeps the packages out of the web app's bundle
 * (checked by scripts/build-native.mjs). Types may be imported normally.
 */
export { Capacitor } from "@capacitor/core";
export { App } from "@capacitor/app";
export { Browser } from "@capacitor/browser";
export { FileTransfer } from "@capacitor/file-transfer";
export { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
export { Haptics, ImpactStyle } from "@capacitor/haptics";
export { LocalNotifications } from "@capacitor/local-notifications";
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

/** What a shortcut outside the app, such as Siri, or the share sheet asked it to
 *  open. */
export type LaunchAction = "newEntry" | "newVoiceNote" | "onThisDay" | "share";

/** One use of the share sheet. */
export type SharedItem = {
  /** For a web page, its title. */
  text?: string;
  url?: string;
  /** `type` is a MIME type. */
  files: { path: string; name: string; type: string }[];
};

/** `available` is false on a phone without a passcode or screen lock. */
export type AppLock = { available: boolean; enabled: boolean };

/** What only the shell knows about itself. */
export interface JournivShellPlugin {
  getDistributionChannel(): Promise<{ channel: DistributionChannel }>;
  /** Writes over parts of a file, with `data` (Base64) or with `length` zeros.
   *  `path` is in the cache, and refused outside its `downloads`. */
  overwriteSavedFile(options: {
    path: string;
    changes: { at: number; data?: string; length?: number }[];
  }): Promise<void>;
  getAppLock(): Promise<AppLock>;
  /** Asks for the phone's owner, and answers with how it is afterwards. */
  setAppLock(options: { enabled: boolean }): Promise<AppLock>;
  /** Android only, while the app is on screen: it would otherwise silence the
   *  microphone soon after the app is left. iOS sees by itself who records. */
  setRecording(options: { recording: boolean }): Promise<void>;
  /** Each request is answered once, and none while the app is locked. The event only says there is one.
   *  `requestedAt` is when the person asked, in milliseconds since 1970. */
  takeLaunchAction(options: {
    /** A page that just started hasn't been told about any share yet. */
    pageStarted: boolean;
  }): Promise<
    | { action: LaunchAction; requestedAt: number }
    | { action?: undefined; requestedAt?: undefined }
  >;
  /** Everything shared since the last call, once. */
  takeSharedContent(): Promise<{ shares: SharedItem[] }>;
  /** The page is done with these files of it, so the shell can delete them. It
   *  offers the others again when the next page starts. */
  clearSharedContent(options: { paths: string[] }): Promise<void>;
  /** Deletes everything shared, also what the page never took. */
  discardSharedContent(): Promise<void>;
  addListener(
    event: "launchAction",
    listener: () => void,
  ): Promise<PluginListenerHandle>;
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

/** `kind` is one the page has words for, or "workout". Sleep, mindfulness and
 *  each workout have `minutes`, steps have `count`. */
export type HealthItem = { kind: string; minutes?: number; count?: number };

/** iOS doesn't tell whether reading is allowed: a refusal looks like a day
 *  without anything. */
export type HealthAnswer =
  | { status: "done"; items: HealthItem[] }
  | { status: "notAllowed" };

/** Apple Health and Health Connect. Never writes to them. */
export interface JournivHealthPlugin {
  isAvailable(): Promise<{ available: boolean }>;
  /** Asks for permission first if nobody has answered yet. All times are in
   *  milliseconds since 1970; the night is where this day's sleep may be. */
  getDay(options: {
    start: number;
    end: number;
    nightStart: number;
    nightEnd: number;
  }): Promise<HealthAnswer>;
}

export const JournivShell = registerPlugin<JournivShellPlugin>("JournivShell");
export const JournivAuth = registerPlugin<JournivAuthPlugin>("JournivAuth");
export const JournivSpeech =
  registerPlugin<JournivSpeechPlugin>("JournivSpeech");
export const JournivHealth =
  registerPlugin<JournivHealthPlugin>("JournivHealth");
