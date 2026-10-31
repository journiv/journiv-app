# Editor feature contract

Read this with [the Moments domain contract](../domain/moments.md) for Editor
work. It owns editing behaviour, drafts, attachments, metadata writes, and the
Quill boundary.

## Editing surface

Reading and writing use the same EntryHeader and prose styles. PageBar has a
journal selector when needed, the save status, one Cancel, and one Done primary.
The title is a growing textarea with an optional-title invitation. When the
PageBar shows the journal selector the header passes `showJournal={false}` so the
journal is not named twice; the reader has no such bar and keeps it in the
header. Toolbar controls keep a 30px visual size and 44px targets; pointer-down
prevention on toolbar buttons preserves the editor selection and must remain —
including on the More trigger, which opens over live writing.

The save status is one control (`SaveStatus`) in the PageBar at every width — an
icon plus a few words that say where the writing is (`Saved on this device` /
`Not saved yet` / `Saved to your journal` / `Saving…` / `No changes`), with the
full sentence in a popover and as the button's accessible name. "Saved on this
device" appears only once a copy is stored, and then stays while newer copies are
written, so it doesn't flicker with every pause. On compact it is a quiet line
under the journal selector. It folds in what
was the separate "saved on this device as you write" line; only a local-copy
*failure* still gets a loud in-flow alert below the header (`LocalDraftStatus`).
Tone is carried by icon and words, never colour alone.

The word count is document metadata, not a toolbar control. It shares one
bracketed footer unit (`.jv-editor__foot`) with the people and tag chips below
the prose — the count as a quiet line, then the same chips the reader shows
(`~N min read` is appended only once there is a minute's worth of words). The
whole footer is absent until there is writing to count or a chip to show, so a
blank entry is pure writing canvas. It is not a live region — it must never be
announced on every change.

The toolbar is a non-scrolling flex sibling of the scroll owner, like PageBar —
never a sticky layer over the prose. At the regular width it is a full-width band
directly under PageBar; at the compact width it re-orders (CSS `order`) below the
scroll owner and docks at the bottom, above the on-screen keyboard, and stays there
while the text has no focus, so photos and Moment details are always in reach. `useKeyboardInset`
tracks `window.visualViewport` and writes its offset and height to `--jv-vv-top`
/ `--jv-vv-height` (and `data-kbd="open"`) on the editor root — imperatively,
never as React state, so viewport churn cannot re-render the page. While the
keyboard is up, `editor.css` pins the whole editor (PageBar, scroll owner,
toolbar) to the visual viewport, so iOS panning the page to reveal the caret can
neither scroll the PageBar off the top nor leave the toolbar behind the
keyboard. "Keyboard up" is judged by how much shorter the visual viewport is than
the layout viewport, never by where its bottom edge sits: iOS pans the visual
viewport to the bottom of the page when writing low in the body, which would
otherwise read as "no keyboard". On the transition to pinned, the caret is
scrolled back inside the (now shorter) scroll owner once. This is a bounded
exception to DESIGN.md's "no JS layout state": it drives no React reflow.

Because the band sits outside the scrollport at both widths, the scroll-padding
is only a breathing gutter, and a small one at the compact width: more would
scroll the date and title of a new entry away when the keyboard opens. Both the
browser's own caret tracking and Quill's `scrollRectIntoView` honour it.

### Toolbar fit

The toolbar holds more controls than a narrow pane can show at 30px, and
shrinking them is not an option. This resolves two ways by width:

- **Regular width:** `toolbarFit.ts` measures the bar's own container and gives
  up groups to a "More actions" popover worst-earned first: list nesting is kept
  longest, then headings, undo/redo, ordered list, blockquote, underline/strike,
  and last the Markdown-help control. Bold, Italic, Bullet, Checklist, Link and
  the insert group never move. The insert group leads the bar — Add media, then
  Voice note, then Moment details, then (only while the entry is still empty) Write from a prompt
  (docs/features/prompts.md); `toolbarPlan` reserves that button's width via
  `hasPromptCta` only while it is shown, and the microphone's via `hasDictation`
  whenever the host offers voice notes (`DICTATE_WIDTH`, 32px) — it is part of the
  fixed insert group, not a `ToolbarGroup`, so it can never fall into More. With the word count gone from this
  group, the whole formatting set fits inline in the three-pane editor pane at
  1440 with no More control at all.
- **Compact width:** no collapse and no More popover — every control stays on the
  bar and the row scrolls horizontally, the standard mobile toolbar pattern.
  `EditorToolbar` reads `useCompactViewport()` and passes `scrollable` to
  `toolbarPlan`, which then returns every group. Controls are 44px, and the row
  starts with the most used ones (insert, bold, italic, bullet, checklist), since
  about seven fit at once. The row fades at an edge it continues past
  (`useEdgeFade`). The scrollbar is hidden and
  overscroll is contained so a swipe past the end does not fire the browser back
  gesture.

Nesting is ranked first because it is the only *contextual* group: at the moment
it exists at all, it is what the writer is doing, and on touch it is the only
route to nesting there is. The cost is that the caret entering a list line can
push the lowest-ranked group into the popover. That displacement is
unavoidable — 64px has to come from somewhere — and the alternatives are worse:
reserving the space permanently costs a real group at every width, and ranking
nesting last buries Outdent/Indent in the popover even on a 1920px screen.

Each group is rendered in exactly ONE place per width — on the bar or in the
popover, never both with one copy hidden, which would put two controls with the
same accessible name in the tree. That is why this is measured rather than a
container query: the choice is not presentational. It measures its own
container — the centred inner row of the band (`.jv-toolbar__inner`), not the
full-width band chrome and not the window — which DESIGN.md allows as "a
component reflowing at its own width" (`features/media/useVirtualGrid.ts`
follows the same reasoning). An unmeasured width, and the compact scrolling bar,
show every group.

### Typing cost

Nothing in the editor may do work proportional to the document on every
keystroke, and a keystroke must not re-render the editor page:

- `QuillSurface` hands `onStateChange` a new `EditorState` only when one of its
  fields actually changed. Typing a letter into a paragraph alters no format, no
  selection length and no selected embed, so it produces no host render.
- The word count is recomputed on an interval (`WORD_COUNT_INTERVAL_MS`), not
  per keystroke: counting words reads the whole document. It settles within one
  interval of the last keystroke.
- `onInlineMediaChange` fires only for a change that could alter the document's
  embeds — an embed insert or a deletion — and only when the resulting paths
  differ. Ordinary typing never reads the document for it.
- `initialContent` is cloned when a surface is built, never on render.
- The caret's media kind is read off the blot at that position, not by slicing a
  Delta out of the document.

`EditorToolbar` takes the surface as a **ref**, not as `ref.current` read during
render. The handle is published during commit, so a render-time read is `null`
on first render and only corrected by some later re-render — which the rules
above deliberately removed.

A NEW entry opens on its journal's entry template (docs/features/journals.md)
when that journal has one: the template's lines are seeded as plain paragraphs
(`templateSeed.ts`), under a prompt heading when the entry was opened from a
prompt. An untouched template is not the writer's edit: the body is not dirty,
Cancel leaves without asking, "Write from a prompt" is still offered, and a body
that holds only the template is not kept as a local draft. While the body is
untouched it follows the template of the chosen journal: picking another journal
swaps the document for that journal's template, or a blank page, and so does a
journal list that arrives after the editor opened with the one kept on this
device (`QuillSurface.replaceSeed`, an "api" change with history cleared, which
never takes the focus). Once the writer has changed the body, or while it is
being saved, nothing is swapped. A recovered draft, an existing entry and a
Quick Log handoff are never templated — they bring their own body.

`/timeline/$momentId/edit` and its journal-scoped twin also take a `seedNote`
search flag from Quick Log's "Continue as full entry" — see
[quicklog.md](quicklog.md) for what it does.

The editor date is EntryDateControl: a Calendar in a popover, or in a bottom
sheet on compact (`AppAdaptivePopover`), with native month/year
selection and time field. A new Entry uses browser timezone and sends UTC plus
that zone. Editing a Moment preserves its recorded zone and interprets picked
wall time in that zone. Date changes on an existing Moment persist immediately,
refresh ordering, and do not mark prose dirty. There is no arbitrary timezone
selector. Date conversion helpers own DST behaviour; never persist the
browser-local Date serialization.

## Markdown input

Markdown is an *input method*, never a stored format. Typed shorthand is
rewritten into the same Delta the toolbar would produce; persisted content stays
a Quill Delta. Two pieces cooperate:

- **`markdownShortcuts.ts`** owns headings (`#`/`##`/`###`), the quote marker
  (`>`) and the inline runs (`**b**`/`__b__`, `*i*`/`_i_`, `~~s~~`,
  `[text](url)`). Its allowlist test pins it to the Gate-1 formats so a rule can
  never widen what the editor saves. It is installed by `QuillSurface` on the
  writing surface only; the read-only reader never rewrites. Rewrites apply
  synchronously inside the triggering text-change — nothing is deferred, because
  this module never performs a `<p>`→`<ol>` block-blot swap, which is the one
  thing Quill will not do mid-text-change.
- **Lists are Quill's own `list autofill` keyboard binding**, not this module.
  `QuillSurface` replaces that binding with a Journiv handler keyed on
  `^\s*?(1\.|-|\*|\[ ?\]|\[x\])$`: `- ` / `* ` → bullet, `1. ` → ordered (Quill
  renumbers the items itself), `[ ] ` → `unchecked`, `[x] ` → `checked`. `2. `
  and `10. ` stay literal — the ordered trigger is a bare `1.` only. Whitespace
  the marker was typed after sets the nesting level: one tab, or every two
  spaces, is one `indent` step, capped at 5.

These are typing shortcuts, not a CommonMark parser:

- **Boundaries / escaping are positional.** A heading or quote marker fires only
  when the text from line start to caret is *exactly* the marker plus one space,
  so `\# `, `  # ` and `a > b ` stay literal. An inline run fires only when its
  opening delimiter is at line start or right after whitespace, so `foo_bar_`,
  `2*3*4`, `word**x**` and a delimiter after `(` stay literal. A `\` before a
  delimiter blocks the match because it is non-whitespace; backslashes are never
  consumed or interpreted. Four or more hashes, `***x***`, `**_x_**`, `****`,
  `` `code` ``, `![img]()` and malformed or unsafe links (`[x]()`,
  `[x](javascript:…)`, `[x](ftp:…)`) are left completely literal — never
  partially transformed.
- A line that already carries a block format is left alone.
- Each `markdownShortcuts.ts` rewrite is one `"user"` change bracketed by
  `history.cutoff()`, so a single undo of a bare marker restores the literal
  characters; if content was already typed after the marker, the first undo
  removes that content and the second reverts the format. Quill's list binding
  brackets its transform the same way.
- The toolbar's "Markdown shortcuts" control opens `MarkdownHelpDialog`, a
  reference shown through the shared adaptive overlay. Formatting-toggle
  `aria-pressed` state stays in sync because the rewrite re-emits editor state.

Inline `code` and code blocks are deliberately out of scope: they need a Gate-1
contract expansion (this document, `deltaProfile.ts`, the backend guard, prose
styles, and the reader) before an input shortcut for them can exist.

## Lists

The `list` line attribute has four values: `bullet`, `ordered`, `unchecked`,
`checked`. A separate `indent` line attribute (integer 1–5) nests a list line;
it is a **list-only modifier** — `deltaProfile.ts` rejects `indent` on any line
that is not a list line, and `QuillSurface.getContents()` runs
`stripOrphanIndent` so a nested item turned into a heading cannot carry one into
a save. Blockquote stays single-level.

The toolbar carries Bullet, Ordered and Checklist toggles (the Checklist toggle
owns both task states) plus Indent / Outdent controls that appear only while the
caret is on a list line. `Tab` / `Shift+Tab` do the same nesting from the
keyboard, clamped to the 0–5 range. Ticking a task box is a `checked` ⇄
`unchecked` line-format change like any other toolbar toggle — there is no
document-history entry beyond the normal one.

The reader renders task boxes and nested lists for reference only: its Quill
instance is disabled, so the checkbox is inert and there is no prose-write path
to persist a tick. Server-side rendering (`app/utils/render_engine.py`, used by
PDF export) emits `<ul class="checklist">` with disabled `<input type="checkbox">`
and a real nested `<ul>` / `<ol>` tree.

## Attachments

Server identity comes first. On a new Entry, the first media attachment or
metadata write creates the draft Moment and draft Entry; simply opening the
editor creates nothing. Done finalizes the draft.

The attachment pipeline is:

    capture caret -> ensure draft -> placeholder -> upload/import ->
    durable reference -> save

Capture the caret before a picker opens. Placeholders carry only an upload id;
object URL, filename, and status stay in the side registry. A successful swap is
one Delta operation. If the live placeholder is gone when an upload completes,
delete the uploaded media rather than reinserting it. Release object URLs on
unmount, not placeholder removal, because undo can restore a blot.

Once a placeholder is swapped for a real embed there is nothing left to find by
upload id, so Retry and Remove act on the embed itself
(`QuillSurface.removeEmbedForMediaId`, matched by the durable media id in its
signed-URL source). Retry on a placed item is not one thing: a stalled poll
(the window elapsed with no terminal state) just resumes polling, since the
file may still finish; a definitive server-side failure has no "reprocess this
row" request, so it re-imports (Immich, upserting the existing row) or
re-uploads (device, a new row swapped in where the old embed was, with the
failed row deleted) instead. The two are tracked as attachment state
(`failureReason`), never inferred from a message string. Remove on a placed
item deletes its embed, marks the document dirty, and deletes its row: these
are this session's own attachments, and the save's orphan cleanup only
collects media the previously saved document referenced, so an unsaved one
would otherwise stay on the Moment as an "unavailable" attachment. Remove is
only offered for failed items, so this never deletes media that existed before
the edit. Leaving the editor without saving is the exception: that sweep
aborts anything still uploading or importing but passes `keepPlacedMedia` for
everything already placed, because marking the document dirty there would
re-arm and resurrect the local draft the same flow just explicitly discarded.

Only upload/import blocks Done; server processing does not. Use the isolated
XHR upload helper for progress, never another API client or Axios. Use formats
returned by the media-formats endpoint, with wildcards only while it loads.
Drop and paste call the same attach entry point. Keep Quill's uploader disabled
and reject foreign image embeds; stored documents use durable relative media
references, never base64 or third-party URLs.

Removing prose media is dirty and becomes deletion after save through the
backend's orphan handling. Clear Quill history after successful save so undo
cannot restore a deleted reference. Cancel aborts active uploads and discards
this-session draft identity, but keeps attached photos as a media-only Moment.
Never delete media that existed before the edit.

Media already attached to an existing Moment is shown above the prose by the
shared `components/journiv/MomentMediaGallery` in `variant="tray"`: a labelled
panel ("On this moment") of small cropped thumbnail tiles, deliberately *not*
the reader's full-bleed content treatment, so it never reads as if the photos
are already in the entry. The editor passes a per-item "Add to entry" control
(a `+` `IconButton`) through `renderItemAction`.

"Add to entry" calls `QuillSurface.insertMedia` with the item's signed URL — the
same durable-embed shape an upload produces, which the backend maps back to the
media id on save (`normalize_delta_media_ids`, which only ever remaps an id
already on the Moment), so no second media record is created. `insertMedia` also
scrolls the new embed into view and rings it briefly (`.jv-prose__media-flash`,
collapsed by the global reduced-motion reset), and re-adds the trailing newline
a block embed placed at the document end would otherwise leave off. The source
tile then flips to an "Added" state (dimmed, check badge, no action) rather than
disappearing, so the before/after is legible; once every addable attachment is
added the tray collapses to a one-line summary with a Show toggle. Tray dedup is
by `excludePaths` fed from `QuillSurface.onInlineMediaChange` — in tray mode it
*marks* rather than *hides* (content mode still hides).

It is not session media: opening or cancelling the editor never deletes it, and
it stays attached to the Moment (and in the reader gallery) until a save drops it
from the document. The first save of a note-only Moment is `entry_create` and
runs no orphan check; a later `entry_update` that no longer references the item
hits `delete_orphaned_media_for_delta` (old delta sources minus new), which
deletes the `MomentMedia` row, its file, and decrements `media_count` — the same
one-way path as any other prose media. Media never inserted is never in a delta,
so it is never collected. Nothing is inserted automatically — "Write about this
moment" carries the note, never the media.

"Add to entry" is offered only for `media_type` the editor can embed inline —
`image` (Quill's own blot), `video` and `audio` (Journiv's, in mediaBlots.ts),
which is exactly `INLINE_MEDIA_KINDS` and the document guard's allowlist. A
`media_type: "unknown"` attachment still renders as a tray tile (paperclip
glyph) and stays on the Moment; it is never offered and never inserted.

The optional Immich path is feature-gated by instance configuration. It uses
the same draft, placeholder, cancellation, processing-poll, and durable-media
rules as device upload. The asset endpoint is paged, newest-first, and has no
server filtering; do not invent one in the client.

Uploaded image files may offer `DateTimeOriginal` and GPS suggestions. The
browser reads EXIF from the original file locally; it does not send EXIF as a
separate upload. The first available capture date and first GPS-bearing image in
selection order are offered separately. Accepting a suggestion is explicit and
never silently replaces existing Moment metadata. A per-device switch is under
Settings → Appearance → Personalize. When the photo's UTC offset matches the
browser's time zone at capture, the suggestion uses that named zone. Otherwise
it keeps the photo's fixed offset (for example, `+02:00`), which is stored with
the entry. The date suggestion names the zone only when it isn't this device's.
The location suggestion shows no coordinates; its place name is looked up only
after someone accepts it, and coordinates stand in when that fails. Immich media is outside this feature.

## Voice notes

The Voice note control (a microphone toggle at the end of the Insert group, after
Add media) records speech and attaches it to the Moment. **A voice note is an
audio attachment and nothing else. No text is ever inserted into the entry by
itself.** Where the phone can turn it into text, that is offered (below). Audio
is not searchable: Moment search matches the note, the entry title and the entry
text (`_apply_search_filter`), so what was said can be found once it was added.

The code keeps this feature's original name, "dictation" (`useDictation`,
`DictationBar`, `dictationFormat.ts`, the `jv-dictation` classes); the product
name is Voice note, and that is the only name a writer sees.

**A voice note does not insert an inline embed.** The recording becomes ordinary
Moment media — a waveform in the editor tray while writing and the reader
gallery while reading — and the prose is never touched. An entry is often built
from several short sessions; a run of audio players between paragraphs would bury
the writing the reader comes back to months later (DESIGN.md: reading content
stays quiet). A writer who does want one recording in the prose can still put it
there by hand with the tray's "Add to entry", which is unchanged and makes the
choice reversible per recording.

    capture anchor -> record (chunks staged as they arrive) -> stop ->
    assemble -> upload as a Moment attachment -> delete the staged copy

Files: `useDictation` composes `useDictationRecorder` (microphone,
`MediaRecorder`), `recordingRepository` (IndexedDB staging), and
`useDictationAttachment` (upload). `DictationBar` is the one surface that speaks
for all of it. `dictationFormat.ts` holds the pure rules.

**Availability is explained, never hidden.** `getUserMedia` needs a secure
context, and plain HTTP is a real self-hosting configuration
([pwa.md](pwa.md)). The control is always present; pressing it on an insecure
page, in a browser with no supported recorder, with the microphone blocked, or
with no microphone, shows that reason as an alert in `DictationBar`
(`insecure-context`, `unsupported`, `permission-denied`, `no-microphone`,
`failed`) and never opens the microphone. It is never a disabled button with no
reason.

**Starting.** The microphone is not open the instant the control is pressed. The
browser's permission prompt can stay open indefinitely, and staging then opens
IndexedDB before the recorder runs. Until it does there is nothing captured, so
`DictationBar` shows "Waiting for the microphone…" with a single **Cancel
recording** control — not Stop or Discard, and nothing to confirm. Pressing the
toolbar control again does the same. A cancelled start goes back to idle
immediately and never goes on to record: whatever it was holding (the stream,
and any staged session it had opened) is released when the pending step settles,
and the next press waits for a cancelled prompt that is still open rather than
asking for a second microphone. While starting, Done is not blocked and Cancel
does not warn about a recording, because there is none.

**Recording.**

- The container is negotiated in order `audio/webm;codecs=opus`, `audio/webm`,
  `audio/mp4`, `audio/aac`. None supported means unavailable — the recorder never
  records into a container it did not pick. The `File` carries the recorder's own
  `mimeType`, not the requested string, and an extension from it.
- It asks for 32 kbps and hands data over every 4 seconds (`TIMESLICE_MS`), so
  little is lost if the page dies.
- The duration cap is derived, never invented: `max_file_size_mb` from
  `GET /instance/config`, times a safety margin, over the recorder's reported
  bitrate; a running byte total is a second guard. An unknown limit means
  uncapped, because a recording that turns out too large fails at upload and
  stays staged, while a wrong cap silently truncates speech. The last minute is
  announced, and at the limit the recording stops cleanly **and is kept and
  attached** with a notice. The same is true when a microphone track ends on its
  own (unplugged, taken by a call): what exists is kept, never dropped.
- Elapsed time and the live waveform go through an external store, so the
  ~4 Hz tick re-renders only `DictationBar`'s recording row — never the editor
  page, whose typing-cost invariants forbid it. The live waveform is a rolling
  window resampled for display, because the final length is unknown while
  recording; the server's waveform replaces it once processed. A Web Audio
  failure only removes the meter, never the recording.
- Every microphone track is stopped on stop, on error, on discard and on
  unmount. A live microphone indicator left on is a trust bug.
- Done is refused while a recording is running or uploading. A new entry also
  cannot be saved while a failed upload or recoverable voice note remains: the
  writer must retry or discard it before that entry's local draft key disappears.
  Leaving says what happens to an unfinished voice note: on a new entry it is
  discarded (its draft key is never seen again, so nothing staged under it could
  be recovered); on an existing entry it stays on this device and is offered
  again the next time that entry is edited. Keep draft keeps it with the
  writing. A draft reopened from Drafts counts as an existing entry here.

**As text.** In the iPhone app from iOS 26 on
([mobile-app.md](mobile-app.md), Speech to text), a stopped or recovered recording
is also turned into text on the phone, beside its upload. `useVoiceNoteText`
holds what is offered, `VoiceNoteTextRow` shows it in `DictationBar`:

- The writer reads the text and taps Add to entry or Dismiss. It goes where the
  caret was when the recording started, after anything typed there since
  (`trackPosition`). A recovered recording uses its anchor, or the end of the
  entry if the text there changed.
- Another language can be chosen, which tries again. It is remembered on the
  phone once it worked.
- A language that Apple's model is missing for is downloaded only after a yes.
  Not now also counts for later voice notes, until the app restarts.
- Text that was not added is gone after saving or leaving; the recording is not.
  So it never blocks Done and is not asked about.
- Where the device can't do it, nothing is said. The recording and its upload
  never depend on any of this.

**The anchor.** When recording *starts* — before anything can steal focus — the
caret index and 32 characters of text on each side (`getSelectionIndex`,
`getTextAround` on the surface handle) are captured. The index alone means
nothing once the document has changed, so the context is what makes it
trustworthy (`anchorMatches` compares it). It says where in the entry the text of
a recovered recording goes. The copies kept per media id are not read yet.

It is **device-local**: it lives only in the `anchors` store of
`journiv-recordings`, keyed by media id, and is never sent to the server or
placed in the Delta. Its lifecycle is:

- *Created* when the recording's upload succeeds, per media id (before that it is
  held with the staged session).
- *Kept* when the staged audio is cleaned up after that upload. That is
  deliberate: the staged copy is upload plumbing, the anchor belongs to the
  media.
- *Removed* once its media is no longer on its Moment. The anchor is
  pruned against the media list the editor and the reader already hold
  (`useAnchorPruning`, `recordingRepository.pruneAnchors`). This is how it goes
  when a save drops a recording that was placed inline, since the backend
  orphan-collects the media. An item still `pending` or `processing` is in that
  list and is kept. A list is trusted only once settled — never while loading,
  refetching or after an error — and a Moment with `media_count` 0, whose media
  list is never fetched, counts as an empty list. An anchor less than a minute
  older than the list is kept, because an upload can finish while a list request
  is in flight. With IndexedDB unavailable it does nothing and says nothing.

Pruning runs when this device opens the Moment, so an anchor whose media was
deleted on another device is removed the next time this device loads that Moment,
and one for a Moment this device never opens again is not reached.

**Crash-safe staging.** Losing the only copy of someone's speech is the worst
failure this feature can have (a PWA killed by the OS, a suspended tab, a
reload, an upload that fails after Stop). `recordingRepository.ts` therefore
writes every chunk to IndexedDB as it arrives, in a database of its own,
`journiv-recordings` (version 1: `sessions`, `chunks`, `anchors`) — not a store
in `journiv` (drafts) or `journiv-offline`, whose version ladders belong to
other modules. Never Cache Storage: no `/api`, `/media` or `/pub` response may
enter it. Chunks are stored as `ArrayBuffer`, the value every IndexedDB stores
reliably.

- The staged copy is deleted **only after the upload succeeds**. A failed upload
  leaves it, with Retry and a confirmed Discard.
- An unfinished session for the entry being edited (matched on the editor's
  local-draft key) is offered as "Recover unfinished recording?" with Recover and
  a confirmed Discard, the same offer-never-apply stance as draft recovery. It
  attaches to the entry you are editing now; it is never applied silently.
  One that another tab's editor still has (`recordingLocks`) is not offered.
  One with missing audio (`isIncomplete`) says so and can only be discarded.
- If IndexedDB is unavailable, or no signed-in user exists to key on, recording
  still works from memory and `DictationBar` says the browser cannot keep a
  safety copy. It never promises crash-safety it lacks.

**Attachment.** `useDictationAttachment` is the *document-free* attachment
shape: the shared `mediaUpload.ts` transport (`uploadMedia` +
`runWithConcurrency`), with no caret capture, placeholder or blot. It is a third
caller of that one transport beside `useMediaAttachments` and
`useQuickLogMedia`, and dictation must never call `useMediaAttachments.attach()`.
The upload item exists before the draft Moment is resolved, so a failure to
prepare the entry (no journal chosen yet, offline) leaves a retryable item rather
than stranding the audio. A NEW entry's first recording creates the draft Moment
and marks the draft dirty, so Cancel protects it like any draft-creating write;
the media id is tracked as session media so Cancel keeps the recording.

**The tray.** `momentMediaQuery` polls while an item is `pending` or
`processing`, but it cannot *start* polling from a tray that is empty, and the
tray is gated on the Moment's denormalised `media_count`. So a successful upload
invalidates `queryKeys.moment(id)` once (its prefix covers the media list); the
existing poll takes over from there. Do not add a second poll. Audio takes a
full-width row in the tray, in every state, so a recording that finishes
processing does not jump from a square tile into a row. A NEW entry gets a tray
only once something attached to it is not in the writing (a recording), so a new
entry whose only media is inline photos keeps no tray, as before.

**The recording survives every save.** It was never in the Delta, so
`delete_orphaned_media_for_delta` (old sources minus new) never sees it. Deleting
prose must never delete a recording; removal is an explicit action. An audio
attachment still in the tray has a confirmed "Delete voice note" action. It
deletes the server media through `deleteMomentMedia`, shared with the reader.
Both surfaces treat a 404 as done. Both wait for the Moment and its media list
to refetch before the confirmation closes, so the tile is gone when the dialog
goes. Moment lists, Calendar and the media library refresh in the background.
The tray loads nothing for a Moment whose `media_count` is zero. An audio item
already placed inline is removed through the existing prose-save orphan path so
the document cannot retain a broken embed. The reader offers the
same deletion from its PageBar menu, under the same rule
([reader.md](reader.md), "Audio clips and videos"), so a writer does not have
to open the editor to be rid of a recording. The reader deletes an attached
video the same way; the tray offers no delete for one.

**Server processing.** libmagic reports `video/webm` / `video/mp4` for an
audio-only container, so the worker decides audio-vs-video from the streams
(ffprobe), moves the file to the audio directory, and fills `duration` and
`waveform_peaks` (400 buckets, 0-100). A `MediaRecorder` WebM carries no
container duration, so the decoded length is the fallback. Until peaks exist
(`waveform_peaks` is `null`) the player is a plain `<audio>`: a missing waveform
never means missing playback.

**Stored as AAC.** iOS Safari does not reliably play WebM voice notes: on
iOS 18 a WebM from any recorder (desktop Chrome or Safari itself) raises
`MEDIA_ERR_NETWORK` and never starts, while AAC in MP4 plays everywhere. So the
worker re-encodes Opus/Vorbis audio to AAC-LC in an M4A (64 kbps per channel,
`+faststart`) and stores that instead: the record becomes `audio/mp4`,
`.m4a`, with the upload's `checksum` kept for deduplication. AAC, MP3 and PCM
uploads are left as they are. A failed conversion keeps the original file
rather than losing the recording. Except in the iPhone app
([mobile-app.md](mobile-app.md)), the recorder still records WebM/Opus where it
can — Chrome's AAC `MediaRecorder` fails on ordinary mono microphone input — so
this conversion is what makes a recording playable on every device. Media
responses and byte ranges are never gzip-encoded
(`app/middleware/compression.py`).

### Voice note known gaps

- Only a new or recovered recording is offered as text, and only in the iPhone
  app. One that is already attached is only played.
- Anchor pruning runs against the media list this device loads, so an anchor can
  outlive media deleted elsewhere until this device next opens that Moment.
- In the mobile app a recording goes on in the background
  ([mobile-app.md](mobile-app.md), Recording with the screen off).
- iOS Safari and Android Chrome behaviour — a recorder that ends when the tab is
  backgrounded, the `audio/mp4` container, and the keyboard-inset interplay — is
  implemented against the platform contracts but has not been verified on a real
  device. What was captured is staged and offered for recovery.
- Voice notes stored as WebM before AAC conversion existed are not converted and
  still fail to play on iOS 18 Safari. Re-uploading identical bytes reuses that
  stored WebM through deduplication.

## Local and server drafts

Server and local drafts solve different problems:

| Server draft | Local IndexedDB draft |
| --- | --- |
| owns a Moment and media | preserves unsaved writing Delta |
| created on first attachment/metadata intent | debounced after meaningful editing |
| visible across devices as draft identity | device-local |
| finalized by Done or session discard | retired on save or explicit discard |

### Starting to write

Opening the editor for something that has no entry yet puts the caret in the
text, after a seeded prompt or note. Editing an existing entry does not: that is
as likely to be about its details, and the keyboard would cover them.

Someone without a journal to write in is asked for one first. `JournalFormDialog`
opens by itself (with a name already filled in for the very first journal), then
the caret goes to the text. If they close it, the editor stays usable and says
calmly what is still needed; Done opens the form again instead of failing.

### Saving without a connection

Done with no answer from the server (`isUnreachable`: no response, or 502, 503
or 504 from a proxy) is a state, not an error. `SaveUnsent` appears under the
PageBar, above the scroll area, says that the entry is saved on this device, and
offers **Save again**; it changes its words when the connection returns. It says
the entry is stored only after `useLocalDraft.keep()` confirmed it. When this
device could not store a copy either, it becomes a warning and offers to copy the
text. The save uses `networkMode: "always"`: the default would hold a save made
offline and show "Saving…" for as long as it takes. An edit of an existing entry
is not sent again by itself. A new entry offers **Send it later**, which does what
Done does offline.

### Writing without a connection

A new entry can be started and finished in offline-restricted mode, in the app
and in the browser. It is text only: photos, voice notes, prompts and details
need the server, and the editor says so. Done stores the entry as a local draft
marked `send.waiting` (`useLocalDraft.keepForSending`) with the date it was
written for. `useSendWaiting`, mounted by the shell, sends it when the server can
be reached: on start, on `online`, when the page is shown again, when the page
changes, and every 30 seconds while something waits.

- Only the signed-in account's entries are sent, and never the one open in the
  editor. Editing a waiting entry makes it an ordinary draft until Done.
- Every try of a new entry, from Done or later, carries the same
  `Idempotency-Key` (`sendEntry.ts`), stored with the draft. A lost answer
  therefore can't add the entry twice. The server answers a repeat with what it
  saved first, so text changed since then is sent once more as an update.
- No answer, a 5xx, 401, 408 or 429 leaves the entry waiting. Any other 4xx is a
  refusal, for example of a journal that is gone: the entry stays in Drafts with
  a new key, says so, and isn't tried again by itself.
- If the entry was saved, its answer got lost and it was then deleted on another
  device, sending it again brings it back. Nothing is lost, so this is accepted.

### Leaving

Cancel, a link, Back, a swipe back and Android's Back button all ask the same
question (`LeaveEditorDialog`): **Keep draft**, **Discard** or **Keep editing**.
Closing the question any other way keeps the person writing. It is asked when
there are unsaved edits or an unfinished voice note, never when the session has
ended, and never for the editor's own `?draft=` navigation.

- Keep draft is offered only after `useLocalDraft.keep()` has confirmed that
  the copy is stored. When this device could not store it, the question says that
  leaving loses the writing.
- Discard does the cleanup described below, then goes where the person was going:
  the page they chose, or for Cancel the page the editor belongs to.
- `useLeaveGuard` refuses the navigation at once and repeats it after the answer.
  A dialog cannot hold a navigation open the way `window.confirm` did, and on
  Back the browser already shows the previous address, where an editor write to
  the URL would replace the wrong history entry.

[Drafts](drafts.md) lists both, joined into one row per entry. A draft opened
from there opens at once, without the recovery question, unless the entry changed
elsewhere or a file was lost or is still uploading. Leaving it asks only after a
change. It is not owned by the session: Done publishes it, Discard drops only
the new edits, and Cancel returns to the list. For a local copy that means writing back
the record the editor opened with. `fromDrafts` in the URL is what tells this
apart from a new entry recovered after a reload, which Discard still removes.
If writing it back fails, the editor stays open with a retry and goes on keeping
edits; nothing else is discarded first.

Server drafts do not autosave prose. Local drafts store durable media ids only,
never signed URLs, object URLs, or base64. Draft canonicalization is the sole
translation layer that knows media signing.

The debounce bounds what a crash or a killed page can lose. Navigating
away, the session ending, and hiding or closing the page all write pending edits
at once. The editor does this from a layout cleanup, the last moment its document
can be read, and the write commits explicitly, because a closing page never sees
an ordinary transaction finish. Only edits not yet stored are written on leaving,
and nothing is written after Discard, not even the edits it makes when it
removes unfinished uploads.

Recovered drafts continue the same session. Never allow a recovered local draft
to claim or cancel an existing saved Moment. Verify its recorded Moment before
using it; only a definite 404 means it is gone. Only
Discard deletes the local draft, unless it was opened from Drafts. A retired record stays
retired.

## Conflicts, errors, and metadata

For existing Entries, send expected_updated_at. A 409 leaves writing intact and
offers Copy my text, Open saved version, Save as new entry (someone else's
entry becomes a new one of yours, without their media) and Save anyway, which overwrites. For your own entry that request
leaves out `expected_updated_at`; for someone else's it sends the 409's
`current_updated_at`. The message names `last_edited_by` when the server sends
it. It scrolls into view after every refused save, since it sits
below the prose. There is no merge or diff because the backend has no history. Editing
someone else's entry saves only its title and text; see
[sharing.md](sharing.md). Do not send the version for a draft Entry this session
created. A draft reopened from [Drafts](drafts.md) does send it, because another
device may have changed or published it.

ApiError preserves status. Never read an unavailable request as a resource
absence. Use the shared UUID helper rather than direct crypto.randomUUID so
plain-HTTP self-hosting remains supported.

Moment details is one control in the toolbar, opening a popover, or a bottom
sheet on compact (`AppAdaptivePopover`). The field group itself is the
shared `components/journiv/MomentDetailsPanel` (Quick Log is its second
consumer — [quicklog.md](quicklog.md)); the editor keeps only the popover shell
and injects its Immich people-suggestion strip through the panel's
`renderPeopleSuggestions` slot. It lazily ensures a Moment then writes mood,
activities, location, weather, people, and tags through their actual
operations. Header metadata and foot chips refresh after success. Existing
Moment metadata writes are immediate and not prose-dirty; new-entry writes are
dirty so Cancel protects the created draft. Every failed user action reaches the
screen with a human message.

Mood is identity colour plus name, not a guessed Lucide icon or valence scale.
Location search and current-location reverse lookup keep documented fields;
weather requires coordinates and shows an enabled-service failure without
saving. People writes replace the complete set; tags add by name and remove by
id. Immich people suggestions are add-only, never automatic, and a suggestion
fetch failure is a quiet retry state rather than a failed save.

Activities write as a full-replace set on the moment's `mood_activity` link
rows, reconstructed from the moment's current rows so a toggle only touches
the one activity, never any other-origin row (a Daylio-import mood pairing,
say) that happened to share the set. Attaching an activity is the actual
mechanism that can complete a Library goal built on it — the backend resolves
goal logs for the moment's date as a side effect of the same write and returns
the result in `completed_goals`. The panel diffs that against the moment as it
stood immediately before the write and reports any newly-completed goal as a
success toast; goal creation, editing, and history stay entirely in Library
(docs/features/library.md).

## Quill boundary

Prose styles target semantic elements, never Quill. The Quill adapter stylesheet
and media blots are the only Quill-aware styling/code boundary. `QuillSurface`,
`QuillReader`, `deltaProfile.ts`, and `markdownShortcuts.ts` are the only
Quill-aware code. Reader and Editor share the same accepted-document guard.
Every media kind accepted by the guard must be in EDITOR_FORMATS; a test
protects this coupling.

## Known gaps

- The standalone export viewer (`journiv-viewer`, separate repo) has its own
  client-side Delta renderer and does not yet draw task boxes or nested lists;
  exported ZIPs carry the `checked`/`unchecked`/`indent` deltas regardless.
- Reader task boxes are display-only; there is no way to tick one from the
  reader.
- Caret preservation through the file chooser, pending-upload save refusal, and
  placeholder-removal races have Chromium coverage at compact width. The
  `visualViewport` keyboard docking for the compact toolbar is implemented but
  still needs real-device verification on iOS Safari and Android Chrome, along
  with the physical-device media picker.
- Conflict resolution is refuse-or-overwrite; no merge exists.
- Recovering the same local draft in two tabs can race on draft-Moment finalization.
- Logged date has no arbitrary timezone selector.
- Immich has no asset search, type/date/album filters, duration/dimension data,
  or in-picker preview.
- Immich people sync_enabled is import-time only; suggestions are synchronous
  and unexplained when no eligible person appears; normalized people lack an
  appearance count.
