# Reader feature contract

Read this with [the Moments domain contract](../domain/moments.md) for Reader
work, including signed media, deleting an Entry, and deleting an audio clip
or a video.

## Reading surface

Reader has one scroll owner and a compact PageBar with Back, journal badge, and
Edit or Write. Its centred column is bounded by the reader measure. EntryHeader
renders the display-only date, title, and reader metadata; QuillReader renders
prose without raw HTML. People and tags sit above the final rule.

When a Moment has `prompt_id`, the Reader resolves that prompt and shows its
text as a read-only "Written from a prompt" banner below the header. A missing
or deleted prompt is quiet supplementary context; it never blocks the Moment.

Malformed stored content falls back visibly to plain text. An untitled Moment
uses its date as h1. Reader does not edit metadata.

In a shared journal the header names the author and the last editor. Edit,
Delete entry, media deletion and the favourite star appear only when the viewer
may use them; a viewer gets a read-only page. See [sharing.md](sharing.md).

## Moment actions

Reader PageBar actions are `Edit` (or `Write`) and a `Moment actions` overflow
menu built from the shared `AppAdaptiveMenu` (anchored menu on regular widths,
bottom action sheet when compact). The menu is the one place a reader acts on
what is in front of them, so it is **not** entry-scoped: it appears whenever it
has anything to hold, including on a Moment with no Entry at all. An empty menu
renders nothing. It holds:

- **Download PDF** (named after the date and the title) — downloads the Entry as a PDF (`GET /entries/{entry_id}/pdf`)
  and starts a browser download. Present only when the Moment has an actual
  Entry. While the request is in flight the item is disabled; the menu closes on
  select, so pending state is carried by a transient toast. The browser starting
  the download is the only success signal. Failure surfaces as a transient error
  toast with a Retry action that re-runs the same download and keeps the
  in-flight guard.
- **Delete entry…** — separated below Download and styled destructive. Opens the
  existing `AppConfirmDialog` confirmation (open state owned by the reader); the
  dialog stays open with a human error on failure.
- **Delete audio clip…** — one destructive item per deletable audio attachment,
  in gallery order, separated below the entry items. When the gallery shows
  more than one audio row, each item carries its row number among them. The
  name adds the alt text, else the length: `Delete audio clip 2 (0:42)…`. A
  recording still processing takes a row but is not on offer. The confirmation
  title repeats that name. A lone audio row is not numbered. See "Audio clips
  and videos" below.
- **Delete video…** — the same, for each deletable video in the gallery,
  below the audio items: `Delete video 2 (0:08)…`, numbered among the video
  rows only. A video still processing takes a row but is not on offer.

DELETE /entries/{entry_id} deletes writing, not Moment context. Refetch the
Moment after success; it becomes the matching quick-log kind. If the backend
pruned an otherwise empty Moment and refetch is 404, return to the same list
mode, search, and scope. Invalidate affected moment lists, Calendar, media
library, journal count, and tag previews. There is no Undo because the API has
no restore contract.

## Media

Inline media stays in prose. The gallery — `components/journiv/MomentMediaGallery`
(`variant="content"`, the default) with `useMomentMedia` — shows only attached
media not referenced by prose. The same component in `variant="tray"` is the
Editor's attachment tray (docs/features/editor.md); the Reader never uses that.
The moment response supplies thumbnails and media_count; the gallery fetches the
detailed moment-media endpoint only when media_count is positive. When the two
disagree, a fetched list beats a positive count. A zero count beats the list
fetched before it: `useMomentMedia` reports no items and no loading, error or
success state while disabled. The Editor tray follows the same gate.
Reader passes no `renderItemAction`, so the gallery is display-only there.

The backend hydrates stored media ids to signed relative URLs for inline Delta
content. Render that URL, but never write it back in place of the durable id.
Only media from this Journiv server is rendered; unsafe or unsupported embeds
fall back visibly to plain text.

The page can have a different address than the server (`VITE_API_BASE_URL`, and
the mobile app). Queries, documents and drafts always hold the
root-relative address the API sent. Complete it only where it reaches the DOM,
with `resolveMediaUrl` or `mediaBackgroundImage` from
[`mediaUrl.ts`](../../src/lib/mediaUrl.ts); `npm run lint:design` rejects a raw
one. The media blots do this for the prose, and turn it back when the document
is read.

Where media is content, show it uncropped: one column, intrinsic ratio (3:2
fallback), object-fit contain, bounded height, and reserved layout space.
From four photos and videos on (`GRID_FROM`), the gallery is a grid of square
thumbnails instead, each opening the whole photo in the viewer: a column of
twelve photos would put many screens between the title and the text. Recordings
stay below it as rows, played in place. Thumbnails may use object-fit cover
because they lead to the full photo or Moment.

### Audio clips and videos

A recording logged on its own is a media-only Moment, and before this the reader
could play it but never remove it. Deleting one is a `Delete audio clip…` item
in the PageBar `Moment actions` menu, not a control on the player. It is the
corner a reader already looks in, it is the same menu an Entry uses, and the
gallery row is one control-height line with no room for another control. A
video follows the same path as a `Delete video…` item, so the one menu holds
every delete the reader can make. Below, "clip" covers both kinds.

The command confirms through `AppConfirmDialog` and calls
`DELETE /media/{media_id}`. A failure keeps the confirmation open with a reason. A 404
counts as success, because another surface already deleted the clip. Success
invalidates the Moment, its media list, the moment lists, Calendar, and the
media library. The confirmation closes only after the Moment and its media list
refetch, so the clip is gone when the dialog goes. The other caches refresh in
the background. Moving to another Moment closes an open confirmation. Once the
Moment reports no media, no clip is offered (see "Media" above). There is no
Undo, because the API has no restore contract.

Deleting media never prunes its Moment. The reader stays where it is and loses
the clip. A Moment whose only media was that recording becomes marker-only and
shows the write invitation.

**Only clips the prose does not embed are offered.** `DELETE /media/{media_id}`
does not read the Delta, so deleting an embedded clip would break the writing.
Knowing which they are needs the entry in hand and readable: a pending entry has
reported nothing yet, and an unreadable document falls back to plain text
without saying what it embeds. Until both hold, no clip is offered. A clip still
`pending` or `processing` is never offered; one that failed to upload is, since
it is the item a reader most wants to be rid of. Removing media the prose does
use stays the Editor's prose-save orphan path (docs/features/editor.md), which
is also the only other surface that deletes an attached recording. The Editor
tray has no delete for a video; the reader is the only surface that deletes an
attached video.

The prose follows the entry query: a saved copy may be drawn first and is
replaced when the server's answer differs. An answer that only re-signs media
does not redraw the document, unless some of its media had failed to load.

### Full-screen viewer

Activating a gallery image, or an inline prose image, opens the moment's media
in a full-screen viewer (`components/journiv/media/MediaViewer`, backed by
`yet-another-react-lightbox` and lazy-loaded). Gallery images are real buttons;
inline prose images (rendered by Quill) are given `role="button"` + a tab stop
and activate on click, Enter or Space. A gallery `<video>` keeps its native
controls and gets a small corner "expand" control instead; an inline prose
`<video>` has no expand affordance. Feature code speaks `MediaViewerItem`
(`momentMediaToViewerItems`), never the library's slide types or a raw API
response.

The collection is **ready media only**: `image` and `video`, upload complete,
signed URL present, inline and attached, in document order. Audio, `unknown`,
and anything still processing or failed stay in the Reader gallery and never
become a slide position. A slide that was ready but whose URL breaks at runtime
keeps its position and shows an in-place error with a retry (`brokenIds` on the
viewer), so the slide count never shifts mid-session.

The open item is `?media=<mediaId>` on the reader route. Opening pushes one
history entry; prev/next replace it; the close control steps back over the
pushed entry (or just drops the param when the viewer was deep-linked). A
`?media=` id is stripped from the URL only once the moment media query has
*definitively* resolved without it — never while it is still loading, so a
valid deep link survives a temporarily empty list. Load failures route through
`useMomentMedia.reportLoadFailure` (the capture-phase handler also covers the
Video plugin's `<source>`/`<video>`, which carry no `onError`); the viewer is
keyed by media id, so a re-signed URL reloads the slide in place.

The toolbar's share button (`shareMedia.ts`) asks for a fresh signed address and
hands the file to the phone's share sheet in the apps, or to the browser's where
it takes files. Otherwise, and for videos in a browser, it is a download. What
went wrong is said inside the viewer, because everything outside it is inert. A
photo is shared without the place it was taken (`lib/withoutPlace.ts`), which
phones store in the file, but still says which way is up. A download and a video
in a browser stay as the server has them.

A video in the apps loses its place too (`lib/placeInVideo.ts`), in MP4 and MOV.
Only its index is read, and what says the place is overwritten where it stands:
the file keeps its size, and picture and sound are not touched. That covers the
notes Android, Apple and 3GPP write, XMP, and positions recorded over time, as
action cameras and drones do. For any other kind (WebM, AVI), a damaged file or
positions that can't be reached, the viewer asks whether to share it anyway. A no,
or leaving the video, deletes the copy.

On a touch screen the viewer is fully black and has no arrows: swiping moves
between photos, and swiping down closes. The arrows stay in the accessibility
tree. A single photo has neither arrows nor a counter anywhere. File names are
not shown. While it is open, `<html>` carries `data-media-viewer` and the page
behind turns black, which is where both apps read the colour of the status bar.

The library owns its own modal semantics — `role="dialog"`, `aria-modal`,
accessible name from `labels.Lightbox`, sibling `inert`, focus-in on open and
focus-restore on close. `controller.aria` is a deprecated no-op in 3.32 and is
not set. `carousel.finite` is deliberately `true` (no wrap past the last item).

- alt_text is only image alt text, never a visible caption. Without one, the
  photo is named by its place and date (`mediaDescription.ts`), and so are videos
  and recordings, inside the writing too.
- pending or processing media has a Processing frame; failed media has an
  unavailable frame.
- image, video and audio render inline; a `media_type` of `unknown` renders as a
  plain "Attachment" frame rather than vanishing.
- Audio is a waveform player (`components/journiv/media/WaveformPlayer`) drawn
  from the item's `waveform_peaks`, with a named play control and a keyboard
  seek slider (arrows ±5s, PageUp/PageDown ±15s, Home/End). With no peaks yet
  (still processing, or audio that predates them) it falls back to the plain
  `<audio>` element, so a missing waveform never means missing playback. It
  paints from the server `duration` because a browser recording reports none in
  its container. Inline audio placed in the prose by hand keeps the native
  `<audio>` of its blot.
- A failed gallery request is an inline retry notice, not a pane-filling error.
- A successful empty list with nonzero media_count is quiet stale data.
- One failed item never hides successful items.

Signed URLs are refreshed once proactively near expiry and once reactively on
image load failure. A second failure is genuinely broken; never loop. Inline
media needs one entry refetch because its URLs live in the document.

## Known gaps

- PDF export (backend follow-up): `GET /entries/{entry_id}/pdf`
  does not declare its binary `application/pdf` response, so the generated client
  types the body as `unknown`; the client wrapper parses the Blob defensively as
  a workaround. The endpoint should declare the response properly.
- Reader PageBar can be visually bare for journal-less quick logs.
- The full-screen viewer is wired on the Reader only. The Media Library grid
  still navigates to the moment; wiring it to open the viewer in place needs a
  by-id media lookup for items outside the loaded page (`/api/v1/media/{id}/info`
  returns an untyped body, so there is no contract for it yet).
- Legacy absolute third-party media URLs intentionally fall back to plain text.
- Existing media alt text cannot be edited without a backend update endpoint.
