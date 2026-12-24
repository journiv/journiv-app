# Mobile app contract

Read this for anything that behaves differently inside the Journiv mobile app:
`src/platform/`, the server address, request credentials, `dist-native/`, or the
app's Content Security Policy.

The app is the same build as the web app, bundled in a Capacitor shell. The page
lives at `https://localhost` (Android) or `capacitor://localhost` (iOS) and talks
to a Journiv server the user chooses. The shell itself is not in this repository
yet, and neither are the screens for choosing a server and staying signed in.

## Telling the app from a browser

`isNativeApp()` reads `window.Capacitor`, which the shell defines before any page
script runs. It is synchronous, and false in every browser. `<html>` carries
`data-native="true"` and `data-platform="ios" | "android"` for CSS.

`main.tsx` calls `initPlatform()` before anything else that makes a request. It
loads the server address and the app version, and does nothing in a browser. The
app skips the service worker and the old Flutter worker clean-up.

Native features live in `src/platform/nativePlugins.ts`. Import that file only
with `import()`: the web app must not download it at startup, which
`npm run native:package` checks.

## Server address

`apiBaseUrl()` is the one source of the address, for requests and for media
([`reader.md`](reader.md)). In the app it returns the saved server and throws
`ServerNotChosenError` when there is none. It must never fall back to an empty
address: the app's own files answer every path with the page.

`saveServerUrl()` and `forgetServerUrl()` change only what the next launch
reads. Reload the page after either one. Changing the address under a running
page could send one server's access token to another.

Plain HTTP is allowed in the app. The HTTPS rule for `VITE_API_BASE_URL` protects
the refresh cookie, and the app sends none.

## Requests

Use `requestCredentials()` and `appVersionHeaders()` from
`src/platform/request.ts` for any request that does not go through the generated
client. The app never uses cookies, because servers answer its origins without
allowing credentials. It adds `X-Journiv-App-Version`, which browsers must not
send: a server's `CORS_ORIGINS` policy does not list it. A new header needs to be
allowed by every supported server first (`app/core/cors.py`).

## Script rules

`npm run build:native` builds the web app and copies it to `dist-native/` with a
Content Security Policy in `index.html`. Scripts may come only from the app's own
files: no inline scripts, no `eval`, no other hosts. The script fails if that
policy is loosened. Put anything that must run before the bundle in a file in
`public/`, as `theme-init.js` does.

## Tests

`npm run test:e2e:native` runs `dist-native/` in Chromium at the Android app's
own address, against a real server, with a stand-in for the shell
([`../../e2e/README.md`](../../e2e/README.md)).

## Known gaps

- Signing in lasts until the page reloads. Restoring a session needs the shell's
  own secure storage, because the app has no refresh cookie.
- A first launch shows "Sign in unavailable" until there is a screen for
  choosing the server.
