# Timeline feature contract

Read this with [the Moments domain contract](../domain/moments.md).

The header names the real scope: a journal title and colour mark, or All
journals, never a generic Timeline title. Below 1100px PageBar carries the
scope so it is not repeated.

Rows show time, optional kind chip and pin, title or body-weight moment text, a
two-line excerpt, then the domain metadata budget. Do not use a single-line
ellipsis for a two-line row. Media thumbnails are 68px, 80px on mobile, with a
count badge; they are navigational and can crop. The tile is the newest
attachment that has a thumbnail. An attachment is never invisible: when none has
a thumbnail — audio never does, and a video or photo may not yet — the row shows a
placeholder tile with an icon for the type (music note if any audio is attached,
otherwise the newest attachment's own type). A picture tile
carries a small music-note mark when audio is attached as well. A thumbnail
URL that fails to load (the file is gone or unreachable) falls back to the same
placeholder instead of a broken-image box.

This is a content list: no dividers or surrounding panel. Selection is the
global accent surface plus brand rail. Calendar and media-list rules belong to
the Moments domain contract.

`momentsQuery` keeps the previous page visible (marked `aria-busy`, with "Load
more" disabled) while a search narrows within the same scope, but never across
a scope-subject change — All moments to a person, or journal A to journal B —
where a retained row would carry the old scope's title and link target
(DESIGN.md "Navigation loading"). `sameMomentScope`
(`src/api/query/keys.ts`) is what tells the two apart; it defines scope
identity by removing `search` rather than by listing fields, so a filter added
to `momentsQuery` later is covered without touching it — put any new rule
there, not in a feature-local check.

`MomentList` draws only the rows near the screen, inside the document flow so
the sticky day headings keep working. The next page loads by itself when the
end comes near. If that fails, the list says so and "Load more" is the way on.
Row heights are measured and remembered for as long as the app is open, which
is what lets the list return to the exact place. Find in page (Ctrl+F) only
finds rows that are drawn: use the app's search. After a new entry is saved,
the list scrolls to it (`revealMoment.ts`).

Resting a finger on a row, a right click or the keyboard's menu key opens the
entry's menu (`EntryMenu`, `useRowMenuGesture.ts`): favorite, edit, download as
PDF, delete. It is a shortcut to what the reader has, never the only way.
Actions, permissions and the question before deleting come from
`useEntryActions` in the reader; add new ones there. Shift with a right click
opens the browser's own menu.

Above the unfiltered timeline, `OnThisDay` shows what was written on this date
in earlier years, by the timezone in the person's settings. It is asked for after
the timeline, and there is no row, not even an empty one, without entries. It
must never move a list in use (`useQuietArrival.ts`): kept from last time it is
there at once, later it opens only over an untouched list, and otherwise it takes
its place above what is on screen. "Hide for today" is kept on the device.

In the apps, pulling down at the very top refreshes the list
(`usePullToRefresh.ts`): only its first page, the rest loads again when it is
scrolled to. In the calendar, a sideways swipe changes the month on every touch
screen (`useSwipeMonths.ts`).

Selecting a moment keeps the list's scroll natively: `/timeline` and
`/timeline/$momentId` both render `Workspace`, which React reconciles rather
than remounts. Arriving back from a *sibling* route — Journals, a Library
section — does remount the pane, and `usePaneScrollRestoration` is what
returns it to where the reader left it. The same hook covers the Calendar and
Media panes, which the `?view=` switch mounts in the same column.

