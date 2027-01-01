# Journiv mobile app

The iPhone and Android apps: the web app from [`../frontend`](../frontend), bundled in a
[Capacitor](https://capacitorjs.com) shell. It connects to a Journiv server you
choose. What the page expects from the shell is in
[`../frontend/docs/features/mobile-app.md`](../frontend/docs/features/mobile-app.md).

## Install a release

Journiv releases have the apps attached to them: see
[Releases](https://github.com/journiv/journiv-app/releases). The app's version is
the server's. Use an app that is as new as your server, or newer.

- **Android:** install `journiv-android-….apk`. For updates, add
  `https://github.com/journiv/journiv-app` to
  [Obtainium](https://github.com/ImranR98/Obtainium).
- **iPhone:** in [AltStore](https://altstore.io) Classic or
  [SideStore](https://sidestore.io), add this source, then install Journiv from it:
  `https://github.com/journiv/journiv-app/releases/latest/download/altstore.json`

AltStore and SideStore sign the app with your own Apple ID, and renew that every
7 days. A free Apple ID allows only a few apps and app parts, so this version has
no share sheet entry, no widgets and no health data. To have those, build the app
yourself, as described next.

## Build the iPhone app

You need a Mac with Xcode 26 and the Node version from `frontend/package.json`.

```bash
cd frontend && npm ci && npm run build:native
cd ../mobile && npm ci && npm run sync:ios
npm run open:ios
```

In Xcode, pick a simulator and press Run. After changing the frontend, repeat
`npm run build:native` and `npm run sync:ios`.

### Run it on your iPhone

A free Apple ID is enough. An app signed with one stops opening after 7 days;
run it from Xcode again to renew it.

1. In Xcode → Settings → Accounts, add your Apple ID. Select it, choose Manage
   Certificates, and add an "Apple Development" certificate.
2. Find your team ID, the value after `OU=`:

   ```bash
   security find-certificate -c "Apple Development" -p | openssl x509 -noout -subject
   ```

3. Create `ios/App/Local.xcconfig` with your team ID and a bundle ID of your
   own. Git ignores this file.

   ```
   DEVELOPMENT_TEAM = ABCDE12345
   JOURNIV_BUNDLE_ID = com.example.journiv
   ```

   Don't use `com.journiv.app`, and don't choose a team in Xcode's Signing tab:
   that writes it into the project file. `npm run check` fails if it is there.
4. Connect the iPhone with a cable, unlock it, and trust the Mac. Turn on
   Settings → Privacy & Security → Developer Mode, which restarts the phone.
5. In Xcode, pick your iPhone and press Run.
6. The first time, allow the app on the phone: Settings → General → VPN & Device
   Management → your Apple ID → Trust.

In the app, enter the address you use to open Journiv in the phone's browser.
`localhost` means the phone itself, so for a server on your Mac use the Mac's
address on your network, such as `http://192.168.1.10:8000`. iOS then asks
whether Journiv may find devices on your local network; allow it.

## Build the Android app

You need Android Studio (which has the Java 21 it needs) with Android SDK
platform 37, and the Node version from `frontend/package.json`.

```bash
cd frontend && npm ci && npm run build:native
cd ../mobile && npm ci && npm run sync:android
npm run open:android
```

In Android Studio, pick an emulator or a connected phone and press Run. After
changing the frontend, repeat `npm run build:native` and `npm run sync:android`.
The app runs on Android 8 and later with Android System WebView 111 or later.

In the emulator, `http://10.0.2.2:8000` is port 8000 of your computer.

To build without Android Studio, tell Gradle where its Java and the SDK are:

```bash
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
export ANDROID_HOME="$HOME/Library/Android/sdk"
cd mobile/android && ./gradlew :app:assembleDebug
```

`:app:assembleRelease` builds the release app without signing it, which
`scripts/release-android.sh` does with the key it is given. Never add a
signing key or its password to the repository: whoever has them can replace the
app on people's phones. `npm run check` looks for them.

## What is where

| Path | Contents |
| --- | --- |
| `capacitor.config.ts` | App ID and web view settings. The page's address must never change: servers allow it by name, and drafts are stored under it. |
| `plugins/journiv-shell/` | Signing in, secure storage, where the build came from, and changing saved files in place |
| `ios/App/App/` | The iPhone app's screen, icon, launch screen and permission texts |
| `ios/App/Share/` | "Journiv" in the share sheet of other apps |
| `ios/App/Widgets/` | Widgets for the Home Screen, the Lock Screen and Control Center |
| `ios/App/Journiv.xcconfig` | Version, bundle ID and distribution channel |
| `ios/App/*.entitlements` | What Apple has to allow: `App` for the app, `Journiv` for its share sheet entry |
| `ios/App/CapApp-SPM/` | Written by `cap sync`; don't edit it |
| `android/app/src/main/` | The Android app's screen, widget, share sheet entry, icon, launch screen, permissions, and network and backup rules |
| `android/gradle.properties` | Version and distribution channel |
| `scripts/release-*.sh` | Build what a release has attached (`.github/workflows/mobile-release.yml`) |
| `android/capacitor.settings.gradle`, `android/app/capacitor.build.gradle` | Written by `cap sync`; don't edit them |

## Releases

`.github/workflows/mobile-release.yml` builds both apps from a release's tag and
attaches them. The version comes from `pyproject.toml` (`scripts/version.mjs`); the
one in the project files is only for builds of your own.

The Android key is in the repository secrets `ANDROID_KEYSTORE_BASE64` and
`ANDROID_KEYSTORE_PASSWORD`. Android installs an update only if it is signed with
the same key: without it, everyone has to remove the app first, and loses what
wasn't saved to the server.

## Checks

```bash
npm run check
npm run test:android
cd plugins/journiv-shell
xcodebuild test -scheme JournivShell-Package -destination 'platform=iOS Simulator,name=iPhone 17 Pro'
```

Capacitor's versions must match the frontend's, and the app's version must match
the server's; `npm run check` compares both.
