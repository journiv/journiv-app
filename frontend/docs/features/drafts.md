# Drafts feature contract

`/drafts` lists every entry that was started and not finished. The Timeline
hides draft Entries, so this is the only place to find, resume, or delete one.
Read [the editor contract](editor.md), "Local and server drafts", first.

It is a Library-style workspace (`LibraryWorkspace`) linked from the sidebar's
Views group. Opening a draft goes to the ordinary editor, not a third pane.

## One row per unfinished entry

The editor does not autosave, so a server draft usually holds media and details
while its prose is only in this browser. `buildDraftList` joins the two by Entry
or Moment id, shows the local writing, and says when it is only on this device.
A local draft with no server side is listed as well. A local record whose Entry
is not in the loaded drafts is never listed: that Entry may be published.

A local record can name a Moment but no Entry, because creating the Entry can
succeed without its answer arriving. Those Moments are looked up before the row
is called "Only on this device". If the lookup fails, the row says only that the
writing is on this device, and deleting it looks again first.

An unfinished voice note of a new entry gets a row of its own when no draft is
left for it: the editor offers it only under that draft's id, so nothing else
leads back to it. Opening the row opens the editor with that id, and Cancel keeps
the voice note, as for any draft opened from here.

If this browser's stored writing cannot be read, the page says so and offers a
retry. It never shows that as "No drafts". The same goes for a failed user lookup,
since stored writing is filed by user.

| The draft has | Opens |
| --- | --- |
| a local copy filed under a `localDraftId` | `/timeline/new?draft=…&fromDrafts=true` |
| anything else | `/timeline/$momentId/edit?fromDrafts=true` |

The tap is the answer, so `fromDrafts` opens the stored writing without asking
"Recover or discard?". The question stays when opening has a cost: the entry has
changed elsewhere since, or files of the draft are gone. An opened draft counts
as unchanged, so leaving it asks nothing and leaves the stored copy as it was;
once it is changed, leaving asks as usual, and Discard puts the copy back.

## Deleting

Delete is the row's only action, so it is always visible, and it always asks
first. It deletes the Entry, not the Moment, as the reader and editor do: photos
and logged details stay, and the backend removes a Moment left with nothing.
The local copies and any unfinished voice notes go too. Voice notes are
looked up before anything is deleted, so a failure there can be retried.

Deletion sends `draft_only=true`. The list may be old, and another device may
have published the entry, so the backend checks and deletes in one transaction
and answers 409 if it is no longer a draft. Nothing local is removed then.

The header also offers "Delete all drafts…" (or "Delete loaded drafts…" when
more pages exist; disabled when empty or in offline-restricted mode), which
confirms with the loaded count and deletes each draft through the same
`deleteDraft` path so published entries (409) are still protected and failed
deletes can be retried cleanly.

## Known gaps

- The list cannot show that a draft holds photos; `GET /entries/drafts` does not
  report media.
- Offline, `/drafts` lists only what is entirely on this device, and says so. A
  finished entry that waits for the server says "Waiting for your server"; one
  the server refused says that it couldn't be added
  ([editor.md](editor.md#writing-without-a-connection)).
