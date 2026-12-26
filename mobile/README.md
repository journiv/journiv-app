# Journiv mobile app

The iPhone app: the web app from [`../frontend`](../frontend), bundled in a
[Capacitor](https://capacitorjs.com) shell. It connects to a Journiv server you
choose. What the page expects from the shell is in
[`../frontend/docs/features/mobile-app.md`](../frontend/docs/features/mobile-app.md).

## Build it

You need a Mac with Xcode 26 and the Node version from `frontend/package.json`.

```bash
cd frontend && npm ci && npm run build:native
cd ../mobile && npm ci && npm run sync:ios
npm run open:ios
```

In Xcode, pick a simulator and press Run. After changing the frontend, repeat
`npm run build:native` and `npm run sync:ios`.

## Run it on your iPhone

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

## What is where

| Path | Contents |
| --- | --- |
| `capacitor.config.ts` | App ID and web view settings. The page's address must never change: servers allow it by name, and drafts are stored under it. |
| `plugins/journiv-shell/` | Signing in, secure storage, and where the build came from |
| `ios/App/App/` | The app's screen, icon, launch screen and permission texts |
| `ios/App/Share/` | "Journiv" in the share sheet of other apps |
| `ios/App/Journiv.xcconfig` | Version, bundle ID and distribution channel |
| `ios/App/CapApp-SPM/` | Written by `cap sync`; don't edit it |

## Checks

```bash
npm run check
cd plugins/journiv-shell
xcodebuild test -scheme JournivShell-Package -destination 'platform=iOS Simulator,name=iPhone 17 Pro'
```

Capacitor's versions must match the frontend's, and the app's version must match
the server's; `npm run check` compares both.
