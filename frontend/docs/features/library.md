# Library feature contract

Library contains People, Tags, Moods, Activities, and Goals: journal content,
not application preferences. It is a chrome management workspace spanning the
shell's content columns, with one scroll owner and one dominant action. Existing
/settings/journaling paths stay stable; route behaviour, not their legacy prefix,
determines the presentation.

Library uses a background canvas, panels of LibraryRows, and Cards for titled
detail blocks. A list-to-detail transition is a push in the same workspace, not
a third shell pane. Use LibraryWorkspace and LibraryDetailView rather than
recreating their scroll/header/breadcrumb behaviour. Entity “View moments”
opens the ordinary scoped Timeline, not a Library detail.

Forms are AppAdaptiveDialogs with footer actions and Field primitives. Menus are
AppAdaptiveMenu action data; destructive actions use AppConfirmDialog. The
shared Library patterns belong in components/journiv only because multiple
entities consume them.

Every section is a sibling route, so opening a tag's detail (or an entity's
"View moments") and returning fully remounts the section — `LibraryWorkspace`
and the manual People/Moods/Activities/Goals pages restore that scroll
position via `usePaneScrollRestoration` (`src/lib/`) rather than landing back
at the top (DESIGN.md "Navigation loading"). While a section's own chunk is
still loading, its route renders the shared span-two `WorkspacePaneFallback`
(`src/components/journiv/RouteFallback.tsx`), never a centred spinner or a
single-column flash — the section's own richer skeleton takes over once the
chunk and its first query resolve.

## People and groups

People combine complete people and group responses into directory sections.
Named groups are expanded by default; ungrouped people are a muted fallback
that is collapsed when real groups exist. A person can appear in multiple
groups, and all membership language is “Manage groups,” never a singular group.
Deleting a group never deletes its people.

Rows include avatar/initials, display name, available nickname/count metadata,
and the actual supported actions. Group management swaps in-place views rather
than stacking dialogs. Import from Immich is visible only for configured,
connected instances; its partial-success import can create, link, or skip rows,
then invalidates people. Suggested-sync is default-on at import and has no later
toggle.

## Activities, goals, moods, and tags

Activities follow the People directory, but have zero-or-one group membership.
Group deletion moves activities to the ungrouped section; definition deletion
preserves existing moment links. Their picker and moment chips follow group
membership, with activities ordered by their saved position inside each group.
The activity actions menu moves an activity up or down within its current
group, including the ungrouped section. Reordering is disabled while filtering
so hidden activities cannot be moved accidentally.

Goals use the existing Goal contract and history dialog. Moods are identity
colours/names rather than a presumed emotional scale.

Like people, a mood can be in several groups. Its form lists the groups, and a
group's menu offers “Add mood to group” and “Choose moods”. The API has no
groups field on a mood: membership is written on the group, with `add_mood_ids`
and `remove_mood_ids`. Send only the moods the user changed. Never send the full
`mood_ids` list from here: it would undo a change made on another device. The
server files every new mood in the starter group; creating one with a group
choice then moves it to exactly the chosen groups, and with no choice leaves it
there. If the mood is saved but its groups fail, the form switches to editing
the saved mood, so trying again cannot create a second one.

Tags use their existing
detail workspace and scoped Timeline action. Data marks stay minimal and
feature-local until another surface needs them.

## Known gaps

- Mood colours are identity, not valence; use category/score for meaning.
- Mood groups organise this page only. The mood pickers in Quick Log and Moment
  details show one flat list.
- Immich people cannot change sync_enabled after import, face suggestions are
  synchronous, empty suggestions are unexplained, and imported people lack an
  appearance count.

