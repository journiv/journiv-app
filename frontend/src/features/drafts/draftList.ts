import type { EntryResponse } from "../../api/generated/types.gen";
import { draftMediaIds, draftPlainText } from "../editor/draftCanonical";
import type { EditorDraftV1 } from "../editor/draftRepository";

/**
 * One unfinished entry, whichever side it is stored on.
 *
 * A server draft owns the Moment and its media but not the prose, because the
 * editor does not autosave; the writing is in this browser's local copy
 * (docs/features/editor.md, "Local and server drafts"). Listing the two
 * separately would show one entry twice — once empty — so they are joined here.
 */
export type DraftItem = {
  id: string;
  title: string | null;
  /** Plain text of the writing, whitespace collapsed. */
  text: string | null;
  journalId?: string;
  /** The later of the server's and this device's last change. */
  editedAt: string;
  /** Set when the draft exists on the server. */
  server?: { entryId: string; momentId: string };
  /** Local records holding this draft's writing on this device. */
  localKeys: string[];
  /**
   * The `?draft=` id to reopen a new entry that was left unfinished here. The
   * local copy is filed under this id, not the entry's, so opening the server
   * draft directly would not find the writing.
   */
  localDraftId?: string;
};

const collapse = (text?: string | null) =>
  text?.replace(/\s+/g, " ").trim() || null;

const time = (value: string) => new Date(value).getTime() || 0;

function hasWriting(record: EditorDraftV1) {
  return Boolean(
    record.title.trim() ||
      draftPlainText(record.contentDelta) ||
      draftMediaIds(record.contentDelta).length,
  );
}

export function buildDraftList(
  entries: readonly EntryResponse[],
  records: readonly EditorDraftV1[],
): DraftItem[] {
  const fromServer = entries.map((entry): DraftItem => {
    const local = records
      .filter(
        (record) =>
          record.entryId === entry.id || record.momentId === entry.moment_id,
      )
      .sort((a, b) => time(b.modifiedAt) - time(a.modifiedAt));
    const newest = local[0];
    return {
      id: entry.id,
      title: collapse(newest?.title ?? entry.title),
      text: collapse(
        newest
          ? draftPlainText(newest.contentDelta)
          : (entry.content_plain_text ?? null),
      ),
      journalId: newest?.journalId ?? entry.journal_id,
      editedAt:
        newest && time(newest.modifiedAt) > time(entry.updated_at)
          ? newest.modifiedAt
          : entry.updated_at,
      server: { entryId: entry.id, momentId: entry.moment_id },
      localKeys: local.map((record) => record.key),
      localDraftId: newest?.localDraftId,
    };
  });

  const claimed = new Set(fromServer.flatMap((item) => item.localKeys));
  const onlyHere = records
    // `entryId` without a match means the entry was published, deleted, or is
    // on a page not loaded yet. It is not known to be a draft, so not listed.
    .filter(
      (record) =>
        record.localDraftId &&
        !record.entryId &&
        !claimed.has(record.key) &&
        hasWriting(record),
    )
    .map(
      (record): DraftItem => ({
        id: record.key,
        title: collapse(record.title),
        text: collapse(draftPlainText(record.contentDelta)),
        journalId: record.journalId,
        editedAt: record.modifiedAt,
        localKeys: [record.key],
        localDraftId: record.localDraftId,
      }),
    );

  return [...fromServer, ...onlyHere].sort(
    (a, b) => time(b.editedAt) - time(a.editedAt),
  );
}
