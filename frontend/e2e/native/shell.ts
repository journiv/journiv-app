import type { SharedItem } from "../../src/platform/nativePlugins";

/**
 * A stand-in for the app shell, running in Node: what the page can't do for
 * itself. It follows the contract in docs/features/mobile-app.md, so its
 * requests are real ones, sent as `mobile`, and the refresh token stays here.
 */
export class TestShell {
  readonly preferences = new Map<string, string>();
  /** The phone's secure storage: server address to refresh token. */
  readonly secureStorage = new Map<string, string>();

  /** Addresses opened in the phone's browser. */
  readonly openedPages: string[] = [];
  /** The app's cache and its folder for draft copies: path to content. */
  readonly files = new Map<string, Buffer>();
  /** What a shortcut asked for, until the page takes it. */
  launchAction?: "newEntry" | "newVoiceNote" | "share";
  /** Whether the phone's owner allows notifications when asked. */
  allowsNotifications = true;
  private mayNotify = false;
  /** What the phone will show each day, by id. */
  readonly notifications = new Map<number, Record<string, unknown>>();
  /** How long before the page takes it that was, in milliseconds. */
  launchActionAge = 0;
  /** `isOwner` is whether the phone recognises who is holding it. */
  appLock = { available: true, enabled: false, isOwner: true };
  /** What the share sheet left. Its files are in `files`, under "/shares/". */
  shares: SharedItem[] = [];
  /** Handed to the page. What it hasn't cleared is offered to the next one. */
  private taken: SharedItem[] = [];
  /** What the iPhone's speech models would hear, and the languages it has. */
  speech: { installed: string[]; text: string } = { installed: [], text: "" };
  /** What Apple Health or Health Connect answers, and how often it was asked. */
  health: object = { status: "done", items: [] };
  healthReads = 0;
  /** Whether the page asked to go on recording with the screen off. */
  isRecording = false;
  /** Files handed to the share sheet, by name. */
  readonly shared = new Map<string, Buffer>();

  /** Without a connection the shell's own requests get no answer. */
  offline = false;

  /** Calls that will be refused once, and in which words. */
  readonly failing = new Map<string, string>();

  constructor(
    private readonly version: string,
    private readonly channel: string,
  ) {}

  private download: Buffer | undefined;

  /** Every download from now on is this, whatever its address. */
  answerDownloadsWith(content: Buffer) {
    this.download = content;
  }

  failNext(name: string, message: string) {
    this.failing.set(name, message);
  }

  /** Answers one plugin call, as the bridge does. */
  async call(name: string, options: Record<string, string>): Promise<unknown> {
    const failure = this.failing.get(name);
    if (failure) {
      this.failing.delete(name);
      throw new Error(failure);
    }
    if (/^(Filesystem|FileTransfer|Share)\.|SavedFile$/.test(name))
      return this.fileCall(name, options);
    const { serverUrl } = options;
    switch (name) {
      case "App.getInfo":
        return { version: this.version };
      case "App.addListener": // The back button, which no browser has.
        return {};
      case "LocalNotifications.requestPermissions":
        this.mayNotify = this.allowsNotifications;
        return this.call("LocalNotifications.checkPermissions", {});
      case "LocalNotifications.checkPermissions":
        return { display: this.mayNotify ? "granted" : "denied" };
      case "LocalNotifications.createChannel":
        return {};
      case "LocalNotifications.schedule":
      case "LocalNotifications.cancel": {
        const { notifications } = options as unknown as {
          notifications: { id: number }[];
        };
        for (const notification of notifications)
          if (name.endsWith("cancel"))
            this.notifications.delete(notification.id);
          else this.notifications.set(notification.id, notification);
        return { notifications };
      }
      case "Preferences.get":
        return { value: this.preferences.get(options.key) ?? null };
      case "Preferences.set":
        this.preferences.set(options.key, options.value);
        return {};
      case "Preferences.keys":
        return { keys: [...this.preferences.keys()] };
      case "Preferences.remove":
        this.preferences.delete(options.key);
        return {};
      case "JournivShell.getDistributionChannel":
        return { channel: this.channel };
      case "JournivShell.setAppLock":
        if (this.appLock.isOwner)
          this.appLock.enabled = Boolean(options.enabled);
        return this.call("JournivShell.getAppLock", {});
      case "JournivShell.getAppLock": {
        const { available, enabled } = this.appLock;
        return { available, enabled };
      }
      case "JournivShell.takeLaunchAction": {
        if (options.pageStarted) this.offerAgain();
        const action = this.launchAction;
        this.launchAction = undefined;
        return action
          ? { action, requestedAt: Date.now() - this.launchActionAge }
          : {};
      }
      case "JournivShell.setRecording":
        this.isRecording = Boolean(options.recording);
        return {};
      case "JournivShell.takeSharedContent":
        this.taken.push(...this.shares);
        return { shares: this.shares.splice(0) };
      case "JournivShell.discardSharedContent":
        this.shares.length = 0;
        for (const file of this.files.keys())
          if (file.startsWith("/shares/")) this.files.delete(file);
        return {};
      case "JournivShell.clearSharedContent":
        for (const path of options.paths as unknown as string[])
          this.files.delete(path);
        return {};
      case "JournivHealth.isAvailable":
        return { available: true };
      case "JournivHealth.getDay":
        this.healthReads += 1;
        return this.health;
      case "JournivSpeech.getLanguages":
        return { languages: ["de-DE", "en-US"], preferred: "en-US" };
      case "JournivSpeech.install":
        this.speech.installed.push(options.language);
        return { status: "ready" };
      case "JournivSpeech.transcribe": {
        const file = `speech/${options.file}`;
        if (!this.files.get(file)?.length)
          throw new Error(`No recording: ${file}`);
        this.files.delete(file);
        return this.speech.installed.includes(options.language)
          ? { status: "done", text: this.speech.text }
          : { status: "needsDownload" };
      }
      case "Browser.open":
        this.openedPages.push(options.url);
        return {};
      case "JournivAuth.probeServer": {
        const response = await this.send(`${serverUrl}${options.path}`);
        return response
          ? {
              status: response.status,
              body: await response.text(),
              location: response.headers.get("location") ?? undefined,
            }
          : { errorKind: "refused" };
      }
      case "JournivAuth.login":
        return this.signIn(serverUrl, "login", {
          email: options.email,
          password: options.password,
        });
      case "JournivAuth.changePassword":
        return this.signIn(
          serverUrl,
          "change-password",
          {
            current_password: options.currentPassword,
            new_password: options.newPassword,
          },
          options.accessToken,
        );
      case "JournivAuth.refresh": {
        const refresh_token = this.secureStorage.get(serverUrl);
        if (!refresh_token) return { status: "unauthenticated" };
        const response = await this.send(`${serverUrl}/api/v1/auth/refresh`, {
          refresh_token,
        });
        if (response?.status === 401) {
          this.secureStorage.delete(serverUrl);
          return { status: "unauthenticated" };
        }
        if (!response?.ok) return { status: "offline" };
        const { access_token } = await response.json();
        return { status: "restored", accessToken: access_token };
      }
      case "JournivAuth.clearSession":
        this.secureStorage.delete(serverUrl);
        return {};
      default:
        throw new Error(`The test shell has no ${name}`);
    }
  }

  private async fileCall(name: string, options: Record<string, unknown>) {
    const path = String(options.path);
    switch (name) {
      case "Filesystem.mkdir":
        return {};
      case "Filesystem.stat":
        return { size: this.files.get(path)?.length };
      case "Filesystem.getUri":
        return { uri: `file:///cache/${path}` };
      case "Filesystem.writeFile": {
        const encoding = options.encoding === "utf8" ? "utf8" : "base64";
        this.files.set(path, Buffer.from(String(options.data), encoding));
        return {};
      }
      case "Filesystem.appendFile":
        this.files.set(
          path,
          Buffer.concat([
            this.files.get(path) ?? Buffer.alloc(0),
            Buffer.from(String(options.data), "base64"),
          ]),
        );
        return {};
      case "Filesystem.readFile": {
        const { offset = 0, length = -1 } = options as Record<string, number>;
        return {
          data: this.files
            .get(path)
            ?.subarray(offset, length > 0 ? offset + length : undefined)
            .toString(options.encoding === "utf8" ? "utf8" : "base64"),
        };
      }
      case "Filesystem.readdir":
        return {
          files: [...this.files.keys()]
            .filter((file) => file.startsWith(`${path}/`))
            .map((file) => ({ name: file.slice(path.length + 1) })),
        };
      case "Filesystem.deleteFile":
        this.files.delete(path);
        return {};
      case "Filesystem.rmdir":
        for (const file of this.files.keys())
          if (file.startsWith(`${path}/`)) this.files.delete(file);
        return {};
      case "FileTransfer.downloadFile": {
        // No headers and no cookies: the address has to be enough.
        const response = await fetch(String(options.url));
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        this.files.set(
          path.replace("file:///cache/", ""),
          this.download ?? Buffer.from(await response.arrayBuffer()),
        );
        return { path };
      }
      case "JournivShell.overwriteSavedFile": {
        const file = this.files.get(path);
        if (!file || !path.startsWith("downloads/"))
          throw new Error("Not a saved file");
        for (const change of options.changes as {
          at: number;
          data?: string;
          length?: number;
        }[])
          (change.data === undefined
            ? Buffer.alloc(change.length ?? 0)
            : Buffer.from(change.data, "base64")
          ).copy(file, change.at);
        return {};
      }
      case "Share.share":
        for (const uri of options.files as string[]) {
          const file = uri.replace("file:///cache/", "");
          const content = this.files.get(file);
          if (!content) throw new Error(`No such file: ${file}`);
          this.shared.set(file.split("/").at(-1) ?? "", content);
        }
        return {};
      default:
        throw new Error(`The test shell has no ${name}`);
    }
  }

  /** As `ShareInbox.offerAgain`: the files only. */
  private offerAgain() {
    for (const { files } of this.taken.splice(0)) {
      const left = files.filter(({ path }) => this.files.has(path));
      if (!left.length) continue;
      this.shares.push({ files: left });
      this.launchAction ??= "share";
    }
  }

  private async signIn(
    serverUrl: string,
    endpoint: string,
    body: object,
    accessToken?: string,
  ) {
    const response = await this.send(
      `${serverUrl}/api/v1/auth/${endpoint}`,
      body,
      accessToken,
    );
    if (!response) return { errorKind: "refused" };
    if (!response.ok)
      return { status: response.status, body: await response.text() };
    const { access_token, refresh_token, user } = await response.json();
    this.secureStorage.set(serverUrl, refresh_token);
    return { accessToken: access_token, user };
  }

  private async send(url: string, body?: object, accessToken?: string) {
    if (this.offline) return null;
    try {
      return await fetch(url, {
        method: body ? "POST" : "GET",
        redirect: "manual",
        headers: {
          "Content-Type": "application/json",
          "X-Journiv-Client": "mobile",
          "X-Journiv-App-Version": this.version,
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: body && JSON.stringify(body),
      });
    } catch {
      return null;
    }
  }
}

/** The plugins and methods the page may call. */
export const SHELL_PLUGINS = {
  App: ["getInfo", "addListener"],
  LocalNotifications: [
    "requestPermissions",
    "checkPermissions",
    "createChannel",
    "schedule",
    "cancel",
    "addListener",
  ],
  Preferences: ["get", "set", "keys", "remove"],
  Browser: ["open"],
  FileTransfer: ["downloadFile"],
  Filesystem: [
    "mkdir",
    "getUri",
    "stat",
    "writeFile",
    "appendFile",
    "readFile",
    "readdir",
    "deleteFile",
    "rmdir",
  ],
  Share: ["share"],
  JournivShell: [
    "getDistributionChannel",
    "overwriteSavedFile",
    "getAppLock",
    "setAppLock",
    "takeLaunchAction",
    "setRecording",
    "takeSharedContent",
    "clearSharedContent",
    "discardSharedContent",
    "addListener",
  ],
  JournivHealth: ["isAvailable", "getDay"],
  JournivSpeech: ["getLanguages", "getSupport", "install", "transcribe"],
  JournivAuth: [
    "probeServer",
    "login",
    "refresh",
    "changePassword",
    "clearSession",
  ],
};
