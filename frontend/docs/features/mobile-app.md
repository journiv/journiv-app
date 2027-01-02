# Mobile app contract

Read this for anything that behaves differently inside the Journiv mobile app:
`src/platform/`, `src/features/connect/`, signing in, the server address, request
credentials, `dist-native/`, or the app's Content Security Policy.

The app is the same build as the web app, bundled in a Capacitor shell. The page
lives at `https://localhost` (Android) or `capacitor://localhost` (iOS) and talks
to a Journiv server the user chooses. Both shells are in
[`../../../mobile`](../../../mobile/README.md).

## Telling the app from a browser

`isNativeApp()` reads `window.Capacitor`, which the shell defines before any page
script runs. It is synchronous, and false in every browser. `<html>` carries
`data-native="true"` and `data-platform="ios" | "android"` for CSS.

`main.tsx` calls `initPlatform()` before anything else that makes a request. It
loads the server address and the app version, and does nothing in a browser. The
app skips the service worker and the old Flutter worker clean-up.

Native features live in `src/platform/nativePlugins.ts`. Import that file only
with `import()`: the web app must not download it at startup, which
`npm run native:package` checks. Never return or `await` a plugin itself: it
answers to every method name, `then` included, so the promise never settles.
Return the module, as `authBridge.ts` does.

## Server address

`apiBaseUrl()` is the one source of the address, for requests and for media
([`reader.md`](reader.md)). In the app it returns the saved server and throws
`ServerNotChosenError` when there is none. It must never fall back to an empty
address: the app's own files answer every path with the page.

`saveServerUrl()` changes only what the next page load reads. Load a page afresh
after it (`openPageAfresh()`). Changing the address under a running page could
send one server's access token to another.

Plain HTTP is allowed in the app. The HTTPS rule for `VITE_API_BASE_URL` protects
the refresh cookie, and the app sends none.

On Android the page may send requests to an `http:` server, but the WebView
never lets an `https:` page load images, sound or video from an `http:` IP
address. So `resolveMediaUrl()` returns an address on the page's own origin,
`/_journiv_media_/<server>/…`, which the shell answers with the server's file
(`MediaRelay.kt`). It answers with nothing but media, because anything from there
has the page's own rights. Use `resolveMediaUrl()` only for what an element or a
style loads, and `serverAddress()` for requests and downloads.

The Android app targets SDK 36. From 37 on, Android asks people before an app may
reach their home network. Before raising it, the shell has to ask, and report a
"no" as `localNetwork`, as the iOS shell does.

## Connecting

`/connect` exists only in the app. Sign-in, sign-up and every signed-in page
redirect there until a server is chosen; it redirects away while signed in.

`checkServer()` asks `GET /api/v1/instance/config` through the shell, which can
read answers a page may not. It sends nothing private.

- Without a scheme it tries both `https://` and `http://`, and prefers `https://`.
  It never replaces an `https://` someone typed.
- It also tries without the path, and ignores a query, for an address copied from
  a page.
- It follows up to three redirects, only to the same API path and never from
  HTTPS to HTTP, and saves the final address.
- A server needs `mobile_auth_v1` and `mobile_cors_v1` in `capabilities`. The
  minimum version is only shown to people, never compared.

An unencrypted address needs a confirmation. A public one also needs a checkbox.

Choosing a different server clears the session, every account hint and all
offline content before the new address is saved (`connectToServer()`). Unsaved
drafts and recordings stay on the device, filed under their account. Settings →
Server & offline says how many there are and can delete them.

### The second copy of drafts and recordings

iOS may clear the page's storage when the phone is almost full, and refuses
`navigator.storage.persist()` to apps. So the app also keeps each unsent draft
and each unfinished recording as files in `Library/NoCloud`, which iOS neither
clears nor backs up (`secondCopies.ts`, `draftCopies.ts`, `recordingCopies.ts`).
On Android they are in the app's private files, and the app is left out of
Android's backups.

- `draftRepository` and `recordingRepository` are the source of truth and the
  only callers that save or delete copies. Every new way to delete from them
  must delete the copies too: they are private, and a draft can hold another
  member's text.
- `restoreDrafts()` and `restoreRecordings()` run at every start, before the
  first screen. They restore copies only if the database is new. Otherwise a copy
  that the database doesn't know was finished, and it is deleted. A copy that was
  cut off is skipped. If one can't be read at all, the others are restored,
  nothing is deleted, and the next start tries again.
- The first screen waits at most two seconds for them. Reading, listing or
  deleting drafts and recordings waits until everything is brought back, however
  long that takes: an editor that opened earlier would replace a draft it never
  offered. Reading one file has a limit instead, so a restore can't hang.
- Audio is copied in pieces as it is recorded. A piece whose copy failed is
  copied at the next start. If the database is lost before that, the recording
  comes back incomplete, and the editor offers only to discard it.
- Deleting an account notes that its writing has to go (`eraseUnsavedWriting`),
  in browsers too. What fails or is cut short is finished at the next start. The
  app keeps the note in its own settings, which iOS doesn't clear. An account
  that is signed in again, on a server restored from a backup, keeps its writing.

## Signing in and staying signed in

The refresh token never reaches the page. The shell's `JournivAuth` plugin sends
every request whose answer contains one, keeps it in the phone's secure storage,
and returns only the access token and user. `authBridge.ts` is the only caller,
`nativePlugins.ts` has the types, and [`authentication.md`](authentication.md)
describes the session itself. The plugin must:

- store one refresh token per `serverUrl`, and send it only there;
- send `X-Journiv-Client: mobile` and `X-Journiv-App-Version`, and no cookies;
- resolve with `status` and the raw `body` for a refusal, and with `errorKind`
  when there was no answer; reject only when the shell itself fails;
- report `refresh` as `unauthenticated` only when there is no stored token or
  the server answered 401, and delete it then. Everything else is `offline`;
- give up on a request that gets no answer within 30 seconds, as `timeout`. The
  page has its own, shorter limit only for `refresh` and `probeServer`;
- report redirects from `probeServer` without following them;
- run single sign-on in the phone's browser with its own PKCE verifier, opening
  `oidcOrigin`, the address the provider returns to. The first sign-in to a
  server may use the browser's session at the provider. Later ones, and any
  after a refused account, must not: it would bring the same person back, with
  no way to choose another. A 401 from the exchange is such a refusal too, and
  reaches the page as `account_inactive`. `clearSession` is no sign of a sign-out here, as the
  page also calls it for a server someone has just chosen;
- after `clearSession`, even one that failed, report `refresh` as
  `unauthenticated` until the next sign-in, also after a restart. The page's own
  note of a sign-out is lost when iOS clears its storage.

Signing out calls `clearSession`. If that fails, the sign-out tombstone keeps the
session from being restored until it succeeds. Switching servers writes the
tombstone too, so a session left behind by a failed sign-out is deleted if
someone returns to that server. Single sign-out at the provider
is not done in the app, because its page would replace the app; the next single
sign-on asks who signs in instead.

## Requests

Use `requestCredentials()` and `appVersionHeaders()` from
`src/platform/request.ts` for any request that does not go through the generated
client. The app never uses cookies, because servers answer its origins without
allowing credentials. It adds `X-Journiv-App-Version`, which browsers must not
send: a server's `CORS_ORIGINS` policy does not list it. A new header needs to be
allowed by every supported server first (`app/core/cors.py`).

## The edges of the screen

The app places the page below the clock and, in landscape, beside the camera.
It colours the strips around it with the background of the first element in
`#root`, or of `body` if that has none, and picks a light or dark clock to match.
So `.jv-shell` and `.jv-auth` each need the background that shows at their top.
On a phone that differs between a list and an entry (`.jv-shell.is-detail`).
What dims or covers the page (`[data-slot$="-overlay"]`, the photo viewer) is
added to that colour, frame by frame while it fades. A new kind of overlay needs
such a `data-slot`, or the strips stay bright.
The page handles the bottom edge itself, with `env(safe-area-inset-bottom)`. On
Android with a WebView older than 140, which reports that edge wrongly, the shell
keeps the page above it and the keyboard, and the value is 0.

Opening the app again retries the server if the page is showing offline content
(`offlineMode.ts`): the phone may have joined a VPN without going offline. Entries
written meanwhile are sent then, while the app is open; nothing is sent in the
background ([editor.md](editor.md#writing-without-a-connection)).

## Starting

The phone's own launch screen stays until the page shows its first screen, so
there is one logo in one place and nothing blank in between. The shells wait for
an element in `#root` other than `#splash` (`index.html`), then for two frames:
after only one, the page may not have been painted yet. On iOS a native view
with the same picture takes over from the launch screen (`LaunchCover`); on
Android the launch screen itself is held. There is no fade, because it would only
make starting slower.

## Text size

The iPhone app follows the phone's text size, also while it is open
(`textSize.ts`): it sets the root font size, so everything in `rem` grows,
spacing included. It stops at 150%, where a small phone still has room for a few
words per line. iOS itself goes up to 310%. Android's web view follows the system
by itself, and enlarges only text. So don't fix the height of anything that
holds text, and let text wrap.

## Going back

Android's back button (`backButton.ts`) closes the topmost dialog, drawer or menu
by sending it Escape, and otherwise goes one page up. From the first page of
another tab it goes to the timeline. On the sign-in page and on the timeline
without a filter it leaves the app, which stays open in the background. An overlay
that doesn't close on Escape would not close on Back either.

On iPhone a swipe from the left edge goes back (`backSwipe.ts`). It is the web
view's own gesture, so it follows the finger. The web view has to be told
beforehand when it may: not on a tab's first page, under a sheet, or while an
entry has unsaved changes (`data-unsaved` on `<html>`, set by `useLeaveGuard`),
because it would leave without asking.

## Touch feedback

`lightTap()` (`haptics.ts`) gives a light tap for saving, favoriting, choosing
a mood and opening an entry's menu by holding it, and for nothing else. The phone's own setting turns it off.

## Coming back to the app

Going to the background and returning fires `visibilitychange`, also in the iOS
app, so TanStack Query refetches what is on screen once it is older than its
`staleTime`. Signed media URLs last 5 minutes by default, and a server can
shorten that (`MEDIA_SIGNED_URL_TTL_SECONDS`). Keep `staleTime` well below the
default for any query that returns them, and where the answer says when they
expire, go by that. Code that keeps signed URLs outside
a query has to renew them on `visibilitychange` itself
(`useSignedThumbnails.ts`).

## Press and hold

In the iOS app, pressing and holding does not open Safari's link and image menus
and in both apps it does not select the text of buttons, menu items and
rows (`base.css`). Entry text (`.jv-prose`) and the
full-size media viewer keep the menus. Rows of the timeline open a menu of their
own ([timeline](timeline.md)), on the website too. Give new surfaces that show what people
wrote one of these classes.

## Saving files

A WebView has no downloads. `src/platform/saveFile.ts` puts the file in the app's
cache and opens the share sheet; closing that sheet is not an error.

- `saveUrlInApp()` streams to a file, for exports of any size. The address must
  carry its own permission, because no headers are sent. The media viewer shares
  photos and videos with it, too, and removes the place from the copy first
  ([reader.md](reader.md)). The plugin's 60-second timeout is for silence, not
  for the whole download.
- `JournivShell.overwriteSavedFile()` writes over parts of a saved file, however
  large, which Capacitor's own plugin can't. The shell must refuse paths that
  lead out of the cache's `downloads` folder, also through `..` or a link, and
  parts that don't fit in the file.
- `saveBlobInApp()` is for small files already in memory, such as one entry's
  PDF.

Saved files hold journal content, so each launch deletes what earlier ones left.
They can't be deleted right after sharing: on Android the other app may still be
reading them.

Always pass an export's signed link through `exportDownloadUrl()`. The server
builds it from what it sees, which behind a reverse proxy can be `http://` or an
internal name.

## Links to other sites

One listener (`externalLinks.ts`) opens every `http(s)` link to another site in
the phone's browser view, over the app. New links need nothing, including links
people wrote in entries. Other schemes, such as `mailto:`, are left to the
system. Don't use `window.open`, which it can't see.

## Speech to text

`src/platform/speechToText.ts` turns a voice note into text on the phone, for
the editor to offer ([editor.md](editor.md), Voice notes). The audio must never leave the phone for this: no
speech service, and no fallback to one. When the phone can't do it, the voice
note is saved as usual.

Only the iPhone app offers it, from iOS 26 on, through the shell's
`JournivSpeech` plugin and Apple's own models. The plugin must:

- name languages as in `en-US`, and offer only those a model on this phone knows;
- download a model only when `install` is called. The page asks people first;
- resolve `transcribe` with `needsDownload`, `unsupported` or `unreadableAudio`
  for what the page can explain, and reject only when the shell itself fails;
- accept only the name of a file in the folder `speech` of the app's cache,
  delete that file afterwards, and empty the folder when the app starts.

iOS can't open WebM, so the iPhone app records MP4.

## App Store and Google Play builds

The stores don't allow an app to point to buying Journiv Plus elsewhere, or to
take a license key. The shell's `JournivShell` plugin says where the build came
from: `sideload`, `appstore` or `play`. `canOfferPlus()` is true in a browser and
for `sideload`. If the shell doesn't say, it is false.

Anything that mentions getting Plus must check `usePlusCapability().canOffer`.
Without it, say only that the feature isn't available on this server, or show
nothing. A feature the server has works in every build, and an active license is
shown in every build.

The old Flutter interface is not offered in the app: it is on the web server, not
among the app's files.

## Siri, shortcuts and widgets

"New Entry" and "New Voice Note" are offered to Siri, Spotlight, the Shortcuts
app and the Action button by `mobile/ios/App/App/Shortcuts.swift`, and by the
widgets below. On Android they are also in the menu of the app's icon
(`res/xml/shortcuts.xml`). They only open the app and leave a request, which `src/app/launchActions.ts` takes with
`JournivShell.takeLaunchAction` at start and after each `launchAction` event. The
shell keeps the request until then and answers it once.

An entry being written is never replaced: the voice note goes into a new entry
that is already open. The microphone must never be started by an address, only by
such a request (`voiceNoteRequest.ts`), and not when signing in or a slow start
came between: the shell says when the person asked, and the request expires 30
seconds after that. It is also dropped when its entry is left, or being saved.
Someone without a journal creates one first: its form covers the editor, and
nothing may record behind it. English and German phrases are in
`AppShortcuts.xcstrings`.

The widgets have those two buttons and today's date. Never show anything of the
journal in one, not even a count: others can see it, also with app lock on, and
it stays there after signing out.

- iPhone (`mobile/ios/App/Widgets/`): a small and a medium one for the Home
  Screen, a round one per button for the Lock Screen, and from iOS 18 on a button
  each for Control Center. `Intents.swift` is built into both the app and the
  widgets, because iOS runs it in the app and refuses to if it isn't there.
- Android (`TodayWidget.kt`): one for the home screen. It and the icon's menu go
  through `RequestActivity`, which must stay unexported: the main activity is open
  to every app, and none may start a recording.

## Sharing to Journiv

Journiv is in the share sheet of other apps, for photos, videos, a link and text.
What puts it there has no account and no network. It copies what was shared to a
folder of its own (`ShareInbox`) and opens the app, which leaves the request
`share` as for a shortcut.

On iPhone that is `mobile/ios/App/Share/`, for up to 20 photos and 5 videos. The
folder is one it has in common with the app. iOS has no direct way for a share sheet to open its app; if that fails, it says to open
Journiv, and the app looks in the folder each time it comes to the front.

On Android it is `ShareActivity.kt`. It is open to every app, so it takes only
`content:` addresses: any other could name one of the app's own private files. It
copies at once, because the permission to read them ends with it, and shows
nothing of the journal, because it is there before app lock asks.

`src/features/editor/sharedContent.ts` adds it below what is written in a new
entry, one that is already open or else an empty one. It waits there through
signing in, or until someone who chose to stay in another entry starts a new one.
It never waits for another account: signing out, switching servers or signing in
as someone else deletes it. A session the server ended doesn't. The app
remembers whose session that was, also after a restart. Something shared after
signing out is for whoever signs in next.
An entry that is being saved takes nothing: the share then waits for the next.
The shell hands it over once. The editor keeps the files until an upload has them,
doesn't save before that, and gives them back if it is left while they are read.
The shell keeps its copy of each file until the page says it is done with it
(`releaseSharedFile`): it is uploaded, or the writer gave it up. Files left over
because the app was closed are offered again when the next page starts, without the
text, which is in the draft. That happens twice at most, so that a file the page
can't cope with doesn't stop the app at every start. A share is limited to 500 MB
because the page holds the files in memory.

The iPhone's folder is `JOURNIV_APP_GROUP` in `Journiv.xcconfig`. A build signed without
it works, but offers no sharing.

## Recording with the screen off

A voice note goes on when the screen goes off or another app opens. The page
records it either way, and the phone has to allow that:

- **Android** silences the microphone a few seconds after the app is left, and
  the page can't tell: the recording goes on, without sound. So the page calls
  `JournivShell.setRecording` when it starts and stops. Meanwhile
  `RecordingService.kt` runs, with a notification that says only that a voice
  note is being recorded. It ends with the recording, with the page and when the
  app is swiped away.
- **Android's web view** also stops a page a while after it was hidden: 5 minutes
  in older versions, 1 in version 159. The sound would then only be in memory, and
  lost if the app ended before it was opened again. So a second after the app is
  left, `JournivShellPlugin.kt` tells the web view that a page that records can be
  seen, and `document.visibilityState` is `visible` until the recording ends or
  the app is left again. Older versions went on anyway, because they take the
  silent output of the level meter for sound: a test there proves nothing.
- **iPhone** pauses the whole app unless `UIBackgroundModes` in `Info.plist` has
  `audio`. WebKit does the rest. The Simulator can't show it: WebKit has no right
  to record in the background there, so the recording ends as interrupted.
  Not checked on a real iPhone yet.

This would also let a voice note play on aloud, or start from the lock screen
where app lock doesn't ask. `backgroundSound.ts` pauses everything while the app
isn't on screen.

An app store asks why the app does this: it is only for voice notes that the
writer started.

## Health data

Moment details in the editor can show what the phone knows about the entry's day:
workouts, sleep, steps and, on iPhone, mindful minutes. `JournivHealth.getDay`
reads Apple Health (`HealthData.swift`) or Health Connect (`HealthData.kt`).

- It is read only when the writer asks, and never kept: not in a cache, not on
  the server. A tap adds one line of plain text to the entry (`HealthSection`),
  so nothing gets into a shared journal unless the writer puts it there.
- It doesn't choose activities or complete goals: nothing says which of the
  writer's own activities is the one for running.
- The day is the entry's, in the entry's timezone. Its night lasts from 18:00 the
  evening before (`healthDay`). What two apps recorded at the same time counts
  once, except workouts, which are listed as they are.
- iOS never tells an app that reading was refused, so an empty day says where to
  check. Android stops asking after two refusals, and the page then names the
  settings. Android also gives only the 30 days before permission was given.
- Android shows no app's question without a screen about privacy:
  `HealthPrivacyActivity.kt`.
- The app never writes health data. On iPhone it needs the HealthKit entitlement
  (`App.entitlements`), which a free Apple ID can sign in Xcode. The app for
  AltStore and SideStore goes without it, and doesn't offer health data.

## App lock

Settings → Security has a lock for this phone, off at first. The shell keeps the
setting and draws the lock above everything, so it is there before the page runs
and also covers share sheets and photo pickers. It asks for a face, a
fingerprint or the phone's passcode when the app starts and each time it was left
(`AppLock` in `mobile/plugins/journiv-shell`, drawn by `SceneDelegate.swift` and
`MainActivity.kt`). Turning it on or off asks as well.

- It covers the screen. It encrypts nothing, and the session and offline entries
  are stored as without it.
- The page keeps running behind it, so nothing may open there, and above all
  nothing may record: `takeLaunchAction` answers with nothing while the app is
  locked, and unlocking sends `launchAction` again.
- A phone whose passcode was removed opens without asking. Removing it took the
  passcode, and staying locked would keep people from writing that was never sent.
- On an iPhone the cover is also there whenever the app isn't in front, such as in
  the app switcher or under a notice from iOS. Android shows no picture of the app
  among the recent ones; before Android 13 that also stops screenshots.
- Android opens the camera, the photo picker and the share sheet as other apps.
  Coming back from them within two minutes doesn't ask.

## Reminders

Settings → Reminders has two (`src/platform/reminder.ts`): one notification a day,
and "On this day", on days with an entry from an earlier year. The phone sends them
by itself with `@capacitor/local-notifications`: there is no push service, and the
server doesn't know about them.

- Their text is always the same, because others can read it on a locked phone.
  Never put anything from the journal in it.
- "On this day" needs to know the days ahead. The app asks the server for the next
  30 (`GET /moments/memories/days`) on each day it is used, so the notifications
  stop if it isn't opened for a month. An older server doesn't have the request;
  the switch then says so.
- Tapping the daily one opens an empty entry, or the one already being written; "On
  this day" opens the timeline. On iPhone a tap that starts the app comes before the
  plugin listens, so `SceneDelegate.swift` passes it on as a shortcut.
- Notifications are asked for only when it is turned on. If the phone refuses, it
  stays off and the page says where to allow them.
- They belong to the phone. Signing out turns them off, because whoever has the phone
  next couldn't. A session the server ended doesn't.
- Each start schedules the daily one anew, in the language used now.
- On Android they can come up to an hour late: exact alarms need a permission of
  their own, which the manifest removes. Their icon is `res/drawable/reminder.xml`,
  named in `capacitor.config.ts`.

## Script rules

`npm run build:native` builds the web app and copies it to `dist-native/` with a
Content Security Policy in `index.html`. Scripts may come only from the app's own
files: no inline scripts, no `eval`, no other hosts. The script fails if that
policy is loosened. Put anything that must run before the bundle in a file in
`public/`, as `theme-init.js` does.

## Tests

`npm run test:e2e:native` runs `dist-native/` in Chromium at the Android app's
own address, against a real server, with a stand-in for the shell
([`../../e2e/README.md`](../../e2e/README.md)). CI runs it against this commit's
server and against the oldest supported release, `MIN_SERVER_VERSION` in
`checkServer.ts`. Raise that version only when support for a release ends.
