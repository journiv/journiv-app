import type { EntryPreviewResponse } from "../../api/generated/types.gen";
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
  /**
   * Set when the local copy names a Moment but no Entry. Creating the Entry may
   * have succeeded without the answer arriving, so deleting looks again.
   */
  momentId?: string;
  /** The Moment could not be checked, so a server draft may exist too. */
  unverified?: boolean;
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

/** What the list needs; the drafts endpoint and a Moment both provide it. */
export type ServerDraft = Pick<
  EntryPreviewResponse,
  | "id"
  | "title"
  | "content_plain_text"
  | "journal_id"
  | "moment_id"
  | "updated_at"
  | "is_draft"
>;

/**
 * A Moment's Entry, null when it has none, or undefined when that is unknown.
 */
export type MomentEntries = ReadonlyMap<string, ServerDraft | null | undefined>;

/** A new entry's writing that no known server Entry accounts for. */
const isOrphan = (record: EditorDraftV1) =>
  Boolean(record.localDraftId && !record.entryId && hasWriting(record));

/** Moments to look up before saying that a local copy is all there is. */
export function unresolvedMomentIds(
  entries: readonly ServerDraft[],
  records: readonly EditorDraftV1[],
): string[] {
  const known = new Set(entries.map((entry) => entry.moment_id));
  return [
    ...new Set(
      records.flatMap((record) =>
        record.momentId && isOrphan(record) && !known.has(record.momentId)
          ? [record.momentId]
          : [],
      ),
    ),
  ];
}

export function buildDraftList(
  loaded: readonly ServerDraft[],
  records: readonly EditorDraftV1[],
  momentEntries: MomentEntries = new Map(),
): DraftItem[] {
  const ids = new Set(loaded.map((entry) => entry.id));
  // Drafts on a page not loaded yet, found through their Moment.
  const found = [...momentEntries.values()].filter(
    (entry): entry is ServerDraft =>
      Boolean(entry?.is_draft) && !ids.has(entry?.id ?? ""),
  );
  const fromServer = [...loaded, ...found].map((entry): DraftItem => {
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
    // The same goes for a Moment whose Entry turned out to be published.
    .filter(
      (record) =>
        isOrphan(record) &&
        !claimed.has(record.key) &&
        !(record.momentId && momentEntries.get(record.momentId)),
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
        momentId: record.momentId,
        unverified:
          Boolean(record.momentId) &&
          momentEntries.get(record.momentId ?? "") === undefined,
      }),
    );

  return [...fromServer, ...onlyHere].sort(
    (a, b) => time(b.editedAt) - time(a.editedAt),
  );
}
