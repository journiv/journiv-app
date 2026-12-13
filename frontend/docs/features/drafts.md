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

| The draft has | Opens |
| --- | --- |
| a local copy filed under a `localDraftId` | `/timeline/new?draft=`, which offers to recover it |
| anything else | `/timeline/$momentId/edit` |

## Deleting

Delete is the row's only action, so it is always visible, and it always asks
first. It deletes the Entry, not the Moment, as the reader and editor do: photos
and logged details stay, and the backend removes a Moment left with nothing.
The local copies and any unfinished voice notes go too.

The Entry is read again immediately before deletion and refused if it is no
longer a draft. The list may be old, and another device may have published it.

## Known gaps

- There is no bulk delete.
- The list cannot show that a draft holds photos; `GET /entries/drafts` does not
  report media.
- Like all Library routes, `/drafts` is unavailable in offline-restricted mode.
