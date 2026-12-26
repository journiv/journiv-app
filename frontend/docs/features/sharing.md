# Shared journals feature contract

A journal can have members besides its owner. The code lives in
`src/features/sharing/`; the server decides access, and this client only hides
what the server would refuse.

## Permissions

`JournalResponse.permissions` holds one `can_*` flag per action. Read it through
`journalPermissions()`, never by comparing `access_role`. A missing object means
an older server without sharing, so the user is the owner.

Roles are owner, co-owner (Journiv Plus), writer and viewer. Names and
descriptions come from `roleCopy.ts`.

A Moment's `can_edit: false` means the user is not its author. An Entry's
`can_edit` and `can_delete` decide the Reader's actions.

## Invitations

`GET /invitations` returns journal invitations and ownership offers in one list,
shown above the journal panel. The sidebar's All journals item carries the
count, and Settings → Profile links to the list. On a phone the Journals tab
shows a dot. Where the sidebar is a drawer, `NavigationButton`, which opens it,
shows one. Before joining, the dialog
states the role, that owners and co-owners can delete and export contributions,
that members see tags, people and moods, and that leaving keeps your entries in
the journal. A 404 or 410 means the invitation was cancelled: say so and refresh.

## Sharing panel

`SharingDialog` holds adding people, the member list, the co-editing switch,
leaving, stopping and ownership transfer. Search starts at two characters, is
debounced, and marks people already invited or in the journal. Every action that
removes access asks for confirmation. A transfer stays pending until accepted,
and the owner can withdraw it.

## Journiv Plus extras

The co-owner role and the activity log are the only paid parts. Use
`useSharingExtras()`: `usable` covers active and grace, `paused` means the
licence lapsed, not that a free licence never included them (`offerPlus`). While paused, co-owners act as writers and the owner sees a
note; during grace the note says until when they work. Nothing becomes
read-only. `problem` means Plus is there but too old or not answering: say that,
never sell a licence for it.

## Editing someone else's entry

With co-editing on, writers and co-owners may change another author's title and
text through `PUT /entries/{id}`. `expected_updated_at` is required. The editor
hides media, dictation, prompt, journal and details controls and says why. It
warns as soon as a photo or recording leaves the text, and a 422 for
`media_change_not_allowed` has its own message. After a 409 conflict the writer
can save their text as a new entry of their own, without the author's media.

## Authors

`Byline` shows the author and last editor in the Reader and Editor. Timeline
cards name the author only for other people's Moments. A deleted account reads
"Former member"; pass names through `personName()` so it is translated.
Other people's Moments show their tagged people by name and initials: the API
leaves out `profile_image_url` when `is_mine` is false.

Another member's tags, people and activities are shown but don't link to the
Timeline, which can't filter by them. Their mood comes in `primary_mood`,
because it isn't in your own mood list. Photos from their Immich that can't load
get a note naming the author (`useAuthorPhotos`).

Insights and the media library cover only the user's own Moments, and say so
when the user has shared journals.

## Cache

Every membership change calls `invalidateSharedContent()`. Removal by someone
else sends no signal: `createRemovalDetector` reacts to a 404 on a moment, entry
or sharing query, refetches the journals, and clears shared content if one is
gone.

Every fetched journal list also runs `createLostContentCleaner()`. It forgets
cached Moments, their media, entries, timelines and member lists of a journal
that is not in the list; they would otherwise stay readable offline for up to
seven days (`pwa.md`). When a journal has gone since the last list it also
forgets caches that mix journals, such as the calendar. Unsaved edits of other
people's entries (`othersEntry` on a local draft) go too. The user's own unsaved
writing always stays on the device.

## Deleting an account

Settings → Security lists owned shared journals, offers a transfer for each, and
requires an explicit choice to delete them with the account.

## Known gaps

- Favourites belong to the author, so other people's entries cannot be starred.
- A removed member keeps seeing cached content until the app next fetches the
  journal list. A device that stays offline keeps it for up to seven days.
