# Settings feature contract

Settings is a secondary contextual activity over the running journal, not a
third persistent pane. Read the engineering contract for route metadata and
the design contract for overlay rules.

## Routes and navigation

Settings routes are real. They declare the existing settings route metadata;
AppShell mounts SettingsModal over the ordinary background workspace. Direct
links open the requested section. Add a section by registering its route,
adding settings-nav data, and implementing the page; do not add modal-local
state or pathname parsing.

Above 1100px Settings is a centred two-column routed modal. At or below 1100px
it is a full-screen routed flow: the index lists sections, in the More tab's
rows (`GroupedRows`), and a section has a back control. On a phone
(`usePhone()`) every page, the index included, has the back arrow and no close
button: one way out, which leads where the iPhone's swipe and Android's Back
lead. After a link there is nothing to go back to, and `pageAbove` in
`app/router/tabs.ts` names the page above for both the arrow and Android's Back. The one matchMedia read at index navigation is deliberate,
one-shot route selection; all other presentation is CSS.

Opening from the app records the origin href. Close, escape, and backdrop return
there, or /timeline after a deep link. Section changes and dismissal share the
existing unsaved-changes guard (`useLeaveGuard` with an `AppConfirmDialog`). Successful saves do not close Settings. Never
store password or API-key fields in drafts or persistent client storage.

## Presentation

The modal is a real overlay with one close control and restrained navigation.
Its content pane is a single plain surface — no muted canvas, no per-section
card. The page has one `h1` in the bar (the window's name on desktop, the page's below)
and one `main`. A section is an `h2` heading, left out where it would repeat the
bar, an optional one-line intro, and its
controls, with a hairline separating adjacent sections (`SettingsSection`). The
design contract's "Settings and management surfaces" section is authoritative
for the surface, measure, hierarchy, and row rules; this file only adds
feature-specific behaviour.

Form content is left-anchored (not centred). A structural measure (~690px)
bounds headings, dividers, rows, empty states and the footer rule; a tighter
field measure (~480px) bounds a single input or select. Data tables take the
whole content pane (`jv-settings__body--wide`) and choose their own layout.
Settings rows use `Item` and `Field` and stack label/help above the control by
default;
`SettingsRow inline` is for toggles only.

Each editable section registers its one primary Save through `useSettingsForm`;
the modal renders it in a fixed action bar (a flex sibling of the scroll owner)
with a single primary button and no Cancel, only while something is unsaved: it
goes once the change is saved or undone by hand. Below the desktop width the
window is pinned to the visible area while the keyboard is open
(`useKeyboardInset`), so the bar stays above it and the field in view. Escape, ✕, backdrop and Back all
dismiss and pass through the unsaved-changes guard. A section's own settled
actions (Connect, Start import, register a license) live in that section's
footer, not the action bar. Desktop and compact share one visual grammar;
compact only narrows the pane inset to 16px and runs primary buttons full-width
— the action bar and section footers alike, a multi-button footer stacking with
its primary last.

Selection is accent plus brand rail and aria-current. Do not stack large
modals: edit in place, reserving small confirmation only for actual
confirmation.

## Implemented sections

- Profile uses current-user and user-settings queries for display name and
  timezone; email and avatar remain read-only until API support exists.
- Security is capability-aware: local accounts can change password, OIDC users
  see provider guidance. A password change uses `POST /auth/change-password`:
  it signs out every other device and adopts the new access token and refresh
  cookie it returns, so this browser stays signed in. Every account
  type can sign out all devices with `POST /auth/revoke-all`, and can
  permanently delete itself via `DELETE /users/me`; deletion requires the exact typed `DELETE` confirmation,
  clears the local session only after a success response, then returns to login.
  An uncertain request stays open with an honest retry/sign-in message because
  a failed response is not proof that deletion did not complete.
- Daily reminder is only in the mobile app ([`mobile-app.md`](mobile-app.md)).
- Install & offline is Server & offline in the mobile app: the connected server
  replaces the install section ([`mobile-app.md`](mobile-app.md)).
- Appearance writes account theme defaults, time format, and first day together.
  It does not silently replace the existing per-device sidebar theme override.
- Integrations is catalogue then detail, both routed. The frontend registry
  names providers because the backend has no provider-list endpoint. Immich
  reads config and status, connects with import mode, supports sync/disconnect,
  keeps secrets ephemeral, and invalidates status after mutation.
- Import/export starts explicit background jobs, polls only while active, shows
  progress and human failure states, and never auto-downloads. Each section
  lists its recent jobs newest-first with keyset pagination (`items` plus
  `next_cursor_created_at` / `next_cursor_id`, mirroring moments); a **Load
  older jobs** control fetches the next page. The legacy Flutter client still
  receives its offset-paginated bare array unless it opts into `format=page`.
  History lives in the content pane's own Table, so a job resumes after a reload
  or a section switch and a finished export re-downloads through a fresh signed
  URL. Every export row opens a details overlay with its scope, timing, archive
  size, progress, media setting, warnings, and all recorded content totals; the
  shared adaptive overlay presents as a dialog on regular screens and a bottom
  sheet on compact screens. A settled job can be deleted (`DELETE`, confirmed). A `pending` or
  `running` job can be cancelled (`POST /export/{id}/cancel`, `POST
  /import/{id}/cancel`, confirmed); cancellation is cooperative — the worker
  stops at its next progress checkpoint and the job moves to `cancelled`, which
  reads as a neutral end state, not a failure. Export has an output format
  (`export_format`): a re-importable Journiv archive (`.zip` with `data.json`
  plus media, the default), a Markdown vault (`.zip` with one Markdown file
  per Moment, openable as an Obsidian vault), or a PDF — orthogonal to scope,
  and shown on the finished job's details overlay. A PDF export makes one PDF
  per journal: a single journal downloads as a bare `.pdf`, several as a `.zip`
  (the download action says which, from the job's `result_data.pdf_count`). It
  supports an optional inclusive calendar date range (`start_date` / `end_date`,
  compared against each Moment's local `logged_date_tz` and printed on the cover
  page when set) and adds "Include Moments without an entry" (`include_entryless`, off
  by default), offered only under the Everything scope because such Moments
  belong to no journal and become a separate "Moments without an entry" PDF. A
  journal over the server's entry limit (`PDF_EXPORT_MAX_ENTRIES_PER_JOURNAL`)
  is skipped rather than truncated: the job ends `partial` with the skipped
  journal named in `warnings` — which the completed panel lists and the details
  overlay lists alongside any recorded `errors` — or `failed` when nothing was
  left to export (a single oversized journal), where "View details" on the
  failure notice shows the recorded reason. Export scope is full or a chosen
  set of journals (archived included, marked). The completed panel reads the
  job's `result_data` — export item/size/missing-media counts, import
  created-vs-skipped totals with the warning list behind a disclosure. The
  archive picker is the shared `Dropzone` primitive; the source row carries a
  one-line "how to produce this export" hint per supported source (`journiv`,
  `dayone`, `daylio`).
- Markdown sync (`/settings/data/markdown-sync`) keeps a Markdown vault up to
  date in a folder under the server's `JOURNIV_SYNC_ROOT`; when the instance
  has none (`instance/config.markdown_sync_available` false) the page is a
  StatusView. One target per account (`/sync-targets`), edited as one form
  through the modal's action bar. Changes that alter the output are refused
  (409) while a run is queued or running; the page shows the server's reason
  for any refused save or start. A turned-off target does not sync at all, so
  its Activity actions are disabled with a note. Status is polled only while a
  run is active, and the target (last synced, note and media totals) is
  refreshed when the run stops. The header pill reads Disabled, Syncing,
  Attention needed, Not yet synced, Synced with warnings (last run `partial`)
  or Synced. Rebuild vault is confirmed with its cost but is not destructive.
- On a phone, on the website too, Personalize leaves out the boxes with theme
  code. Colours from a theme imported earlier keep working there, and a Remove
  theme row takes them away without touching fonts and sizes.
- Texts say "this device" in the apps and "this browser" only on the website,
  where the browser is what matters.
- Appearance → Personalize includes a per-device preference for suggesting
  photo dates and GPS from uploaded image files. Parsing stays in the browser,
  and extracted values are only saved when the writer accepts an editor
  suggestion.
- Support reads available public version/config/license information. Administration
  owns version checking and Plus license registration: it shows cached update
  state, controls automatic checks, permits a rate-limit-aware manual check,
  and lets an administrator register a license. License reset/unbinding is a
  separate destructive lifecycle flow and is intentionally not exposed here.
- Admin Users is role-gated before its list query. It fetches the documented
  offset pages, searches/pages locally, sends only changed fields, respects
  last-admin protections, and refreshes user/session queries when needed.

## Known gaps

- Integration pause/resume, test-connection, provider metadata, and provider
  icons have no backend contract.
- Admin user pagination exposes neither a total nor continuation token, so the
  complete collection is fetched before local search/paging.
