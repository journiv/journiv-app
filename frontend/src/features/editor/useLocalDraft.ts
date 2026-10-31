import { QueryClientContext } from "@tanstack/react-query";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { QuillDelta } from "../../api/generated/types.gen";
import { queryKeys } from "../../api/query/keys";
import { canonicalizeDeltaForDraft, hasDraftContent } from "./draftCanonical";
import {
  DraftStorageError,
  draftRepository,
  type EditorDraftV1,
} from "./draftRepository";
import type { EntrySend } from "./sendEntry";

/**
 * Keeping unsaved writing on this device.
 *
 * Journiv has no server autosave and this is not one. Done is still the only
 * thing that puts writing in a journal; this only means a reload, a crashed tab
 * or a phone that killed the page does not take the words with it.
 *
 * Two rules shape everything here:
 *
 * - **The server is never called from this path.** No `api.*`, no query
 *   invalidation, no fetch. A debounce that runs every 500ms while someone
 *   types must not become traffic.
 * - **Nothing fails silently.** Every outcome — written, failed, or a browser
 *   that will not store anything at all — reaches the screen with words a
 *   person can act on. A silent no-op under a "Saved locally" label would be
 *   worse than having no local drafts.
 */

/** Long enough not to write on every keystroke, short enough to bound the loss. */
export const DRAFT_DEBOUNCE_MS = 500;

export type DraftStatus =
  /** Nothing worth keeping yet. */
  | "idle"
  /** A write is in flight. */
  | "saving"
  /** A write completed. Only ever set after the transaction resolves. */
  | "saved"
  /** A write was attempted and did not happen. */
  | "failed"
  /** This browser will not store anything (private mode, blocked site data). */
  | "unavailable"
  /**
   * This entry holds durable content a draft cannot represent, so NOTHING is
   * stored for it. Refusing is the point: a lossy draft would drop that content
   * on recovery, and the next Done would then ask the backend to delete the
   * media it no longer sees.
   */
  | "unsupported";

export type LocalDraftIdentity = {
  userId: string;
  entryId?: string;
  momentId?: string;
  localDraftId?: string;
};

export type UseLocalDraftOptions = {
  /**
   * Where this draft is stored, or null when it cannot be known yet — the
   * signed-in user is still loading, say. A record that is not scoped to a user
   * is never written; no draft is better than an unscoped one.
   */
  key: string | null;
  identity: LocalDraftIdentity | null;
  journalId: string;
  /** Someone else wrote the entry (co-editing); see `EditorDraftV1`. */
  othersEntry?: boolean;
  title: string;
  /** The selected prompt link, including an explicit cleared (`null`) state. */
  promptId: string | null;
  /**
   * A non-"now" logged date the writer picked for a new entry. Kept so a reload
   * before the server Moment exists does not silently reset it. Omit for an
   * existing entry — the Moment is the source of truth there.
   */
  loggedAtUtc?: string;
  loggedTimezone?: string;
  /** `entry.updated_at` when the editor opened, for the changed-server check. */
  baseUpdatedAt?: string;
  /** How a new entry was sent so far, if at all. Read at write time. */
  getSend?: () => EntrySend | undefined;
  /** Whether there is anything worth keeping. */
  dirty: boolean;
  /** The editor was opened with the copy stored under `key`. */
  startsStored?: boolean;
  /** The live document. Returns null when the editor is not ready. */
  getDocument: () => QuillDelta | null;
  /**
   * Fired once, after the first write actually lands. The editor uses it to put
   * the local draft id in the URL — which should not happen until there is
   * really something to come back to.
   */
  onFirstStore?: () => void;
  /**
   * When true, skip saving (and remove any previously stored copy) if the
   * draft has no meaningful user content — empty, whitespace-only, or only
   * `seededPromptText` or `seededTemplate` with no title or media. Used for brand-new entries that
   * have no server Moment yet.
   */
  skipWhenEmpty?: boolean;
  /**
   * Prompt heading text seeded into a new entry's body. Treated as non-user
   * content when `skipWhenEmpty` is true.
   */
  seededPromptText?: string | null;
  /** The journal's entry template the body was seeded with, treated the same. */
  seededTemplate?: string | null;
};

/**
 * What a check for the local copy found:
 * - `kept`: everything on screen is stored on this device.
 * - `nothing`: there is no writing worth keeping.
 * - `failed`: there is, and this device did not store it.
 */
export type KeepResult = "kept" | "nothing" | "failed";

type Snapshot =
  | { kind: "nothing" }
  /** Brand-new entry with no user-written content yet (or cleared back to empty). */
  | { kind: "empty" }
  /** Durable content this build cannot represent: refuse, do not store. */
  | { kind: "unsupported" }
  | { kind: "record"; record: EditorDraftV1 };

export function useLocalDraft({
  key,
  identity,
  journalId,
  othersEntry,
  title,
  promptId,
  loggedAtUtc,
  loggedTimezone,
  baseUpdatedAt,
  getSend,
  dirty,
  startsStored = false,
  getDocument,
  onFirstStore,
  skipWhenEmpty = false,
  seededPromptText = null,
  seededTemplate = null,
}: UseLocalDraftOptions) {
  const queryClient = useContext(QueryClientContext);
  const [status, setStatus] = useState<DraftStatus>("idle");
  /**
   * In-flight uploads left out of the last stored draft. Not damage — a draft
   * cannot hold bytes still in transit — but the writer has to be told, because
   * recovering will not bring the file back and it must be attached again.
   */
  const [omittedTransientUploads, setOmittedTransientUploads] = useState(0);

  const timer = useRef<number | null>(null);
  const mounted = useRef(true);
  /**
   * Whether a record for this key has landed this session. A ref, not state:
   * it must survive re-renders without causing one, and it is the latch behind
   * `onFirstStore`.
   */
  const stored = useRef(false);
  /** Whether the record on this device is the writing on screen, as far as the
   *  last completed operation knows. Unlike `stored`, true from the start for a
   *  recovered draft. */
  const onDevice = useRef(startsStored);
  /**
   * Edits were reported that no completed write holds yet. Teardown writes only
   * then, so leaving a recovered draft untouched does not rewrite the copy.
   */
  const unstored = useRef(false);
  /** Whether anything was edited in this session. */
  const touched = useRef(false);
  /**
   * Set by `remove()`. A confirmed save and an explicit discard both delete the
   * record and then leave the editor — and leaving runs the teardown flush.
   * Without this latch that flush can write the record straight back, and a
   * draft that returns from the dead is offered again on the next visit. Any
   * later edit re-arms it, because that edit is worth keeping.
   */
  const retired = useRef(false);
  /**
   * Set by `restore()` and `discard()`, and stronger than `retired`: an edit
   * does not re-arm it. Cancel has discarded the edits, so nothing after it may
   * store them again — not a keystroke before the editor closes, and not the
   * edits Cancel itself makes when it takes unfinished uploads out.
   */
  const closing = useRef(false);
  /** Serializes IndexedDB write/cleanup operations so an earlier slow write cannot restore a draft after cleanup. */
  const inFlight = useRef<Promise<void> | null>(null);
  /** Monotonic counter for write/cleanup operations so superseded operations do not clobber newer state. */
  const opSeq = useRef(0);
  // Everything a write needs, read at write time rather than captured when the
  // write was scheduled — otherwise a flush would persist a stale document.
  const latest = useRef({
    key,
    identity,
    journalId,
    othersEntry,
    title,
    promptId,
    loggedAtUtc,
    loggedTimezone,
    baseUpdatedAt,
    getSend,
    dirty,
    getDocument,
    onFirstStore,
    skipWhenEmpty,
    seededPromptText,
    seededTemplate,
  });
  latest.current = {
    key,
    identity,
    journalId,
    othersEntry,
    title,
    promptId,
    loggedAtUtc,
    loggedTimezone,
    baseUpdatedAt,
    getSend,
    dirty,
    getDocument,
    onFirstStore,
    skipWhenEmpty,
    seededPromptText,
    seededTemplate,
  };

  const cancelPending = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  /** The record to store right now, or why there is not one. */
  const snapshot = useCallback((): Snapshot => {
    const current = latest.current;
    if (!current.key || !current.identity) return { kind: "nothing" };

    let document: QuillDelta | null = null;
    try {
      document = current.getDocument();
    } catch {
      // The surface is mid-teardown or holding something it will not hand over.
      // A draft is a safety net, not a reason to throw into a lifecycle event.
      return { kind: "nothing" };
    }
    if (!document) return { kind: "nothing" };

    const {
      delta,
      omittedTransientUploads: omitted,
      unsupportedEmbeds,
    } = canonicalizeDeltaForDraft(document);

    // The invariant: `Saved locally` may only be shown when every piece of
    // durable content Journiv supports is actually in the draft. Here it is
    // not, so nothing is written — and in particular an earlier, complete draft
    // is left exactly where it is rather than overwritten by a lossy one.
    if (unsupportedEmbeds > 0) {
      return current.dirty ? { kind: "unsupported" } : { kind: "nothing" };
    }

    if (
      current.skipWhenEmpty &&
      !hasDraftContent(
        delta,
        current.title,
        current.seededPromptText,
        current.seededTemplate,
      )
    ) {
      return { kind: "empty" };
    }

    if (!current.dirty) return { kind: "nothing" };

    const send = current.getSend?.();
    const record: EditorDraftV1 = {
      key: current.key,
      userId: current.identity.userId,
      ...(current.identity.entryId
        ? { entryId: current.identity.entryId }
        : {}),
      ...(current.identity.momentId
        ? { momentId: current.identity.momentId }
        : {}),
      ...(current.identity.localDraftId
        ? { localDraftId: current.identity.localDraftId }
        : {}),
      ...(current.journalId ? { journalId: current.journalId } : {}),
      ...(current.othersEntry ? { othersEntry: true } : {}),
      title: current.title,
      // Always write this field: `null` means the writer deliberately removed
      // a prompt, whereas absence means an older draft had no such metadata.
      promptId: current.promptId,
      ...(current.loggedAtUtc ? { loggedAtUtc: current.loggedAtUtc } : {}),
      ...(current.loggedTimezone
        ? { loggedTimezone: current.loggedTimezone }
        : {}),
      contentDelta: delta,
      ...(current.baseUpdatedAt
        ? { baseUpdatedAt: current.baseUpdatedAt }
        : {}),
      ...(send?.body ? { send } : {}),
      modifiedAt: new Date().toISOString(),
      dirty: true,
      ...(omitted ? { omittedTransientUploads: omitted } : {}),
    };
    return { kind: "record", record };
  }, []);

  const write = useCallback(async () => {
    if (retired.current || closing.current) return;
    const next = snapshot();
    if (next.kind === "nothing") return;
    if (next.kind === "unsupported") {
      if (mounted.current) setStatus("unsupported");
      return;
    }

    const seq = ++opSeq.current;
    const targetKey = latest.current.key;
    const targetUserId = latest.current.identity?.userId;
    // Cleared at snapshot capture time (not when a queued op later starts), so
    // any edit made while an earlier write is still in flight stays unstored.
    unstored.current = false;
    const run = async () => {
      if (retired.current || closing.current || seq !== opSeq.current) return;

      if (next.kind === "empty") {
        if (!targetKey) return;
        try {
          await draftRepository.delete(targetKey);
          if (targetUserId) {
            void queryClient?.invalidateQueries({
              queryKey: queryKeys.localDrafts(targetUserId),
            });
          }
          if (seq !== opSeq.current) return;
          stored.current = false;
          onDevice.current = false;
          if (mounted.current) {
            setStatus("idle");
            setOmittedTransientUploads(0);
          }
        } catch (error) {
          if (seq !== opSeq.current) return;
          unstored.current = true;
          if (!mounted.current) return;
          setStatus(
            error instanceof DraftStorageError && error.unavailable
              ? "unavailable"
              : "failed",
          );
        }
        return;
      }

      const { record } = next;
      if (mounted.current) setStatus("saving");
      try {
        await draftRepository.write(record);
        if (seq !== opSeq.current || retired.current || closing.current) return;
        onDevice.current = true;
        if (mounted.current) {
          setStatus("saved");
          setOmittedTransientUploads(record.omittedTransientUploads ?? 0);
        }
        // Announced once, and only for a write that actually landed — the editor
        // puts the draft id in the URL from this, and there should be nothing in
        // the URL to come back to until there is really something stored. Never
        // after the editor has gone: that would navigate straight back into it.
        if (!stored.current) {
          stored.current = true;
          if (mounted.current) latest.current.onFirstStore?.();
        }
      } catch (error) {
        if (seq !== opSeq.current || retired.current || closing.current) return;
        unstored.current = true;
        if (!mounted.current) return;
        setStatus(
          error instanceof DraftStorageError && error.unavailable
            ? "unavailable"
            : "failed",
        );
      }
    };

    const prev = inFlight.current;
    // Start synchronously when idle so teardown flushes open their IndexedDB
    // transaction ahead of the next route's read (e.g. navigating to /drafts).
    const chained = (prev ? prev.then(run, run) : run()).finally(() => {
      if (inFlight.current === chained) inFlight.current = null;
    });
    inFlight.current = chained;
    await chained;
  }, [queryClient, snapshot]);

  /** Write now. Used by every lifecycle flush point. */
  const flush = useCallback(() => {
    // An opened draft nobody has changed is already here, with its own date.
    if (onDevice.current && !touched.current) return;
    cancelPending();
    void write();
  }, [cancelPending, write]);

  /**
   * Store what is on screen and say whether it is safe, for a question or a
   * message that promises it is. Never answered from an earlier write: only an
   * edit that has landed counts.
   */
  const keep = useCallback(async (): Promise<KeepResult> => {
    if (unstored.current) {
      cancelPending();
      await write();
    } else if (inFlight.current) {
      await inFlight.current;
    }
    if (unstored.current) return "failed";
    return onDevice.current ? "kept" : "nothing";
  }, [cancelPending, write]);

  /** Write in a moment, unless something else changes first. */
  const schedule = useCallback(() => {
    retired.current = false;
    touched.current = true;
    unstored.current = true;
    cancelPending();
    timer.current = window.setTimeout(() => {
      timer.current = null;
      void write();
    }, DRAFT_DEBOUNCE_MS);
  }, [cancelPending, write]);

  /**
   * Done without a connection: store the finished entry to be sent later, with
   * the date it was written for. Nothing is stored from this editor after that.
   */
  const keepForSending = useCallback(
    async (
      send: EntrySend,
      logged: { utc: string; timezone: string },
    ): Promise<KeepResult> => {
      const next = snapshot();
      if (next.kind === "unsupported") return "failed";
      if (next.kind !== "record") return "nothing";
      cancelPending();
      closing.current = true;
      opSeq.current += 1;
      try {
        await inFlight.current;
        await draftRepository.write({
          ...next.record,
          loggedAtUtc: logged.utc,
          loggedTimezone: logged.timezone,
          send: { ...send, waiting: true },
        });
        return "kept";
      } catch {
        closing.current = false;
        schedule();
        return "failed";
      }
    },
    [cancelPending, schedule, snapshot],
  );

  /**
   * Forget the local copy.
   *
   * Only two things may call this: a CONFIRMED server save, and the user
   * explicitly discarding (through `discard`). Never a failure, never a
   * timestamp comparison.
   */
  const remove = useCallback(async () => {
    cancelPending();
    retired.current = true;
    opSeq.current += 1;
    const target = latest.current.key;
    if (!target) return;
    try {
      await draftRepository.delete(target);
      stored.current = false;
      onDevice.current = false;
      if (mounted.current) {
        setStatus("idle");
        setOmittedTransientUploads(0);
      }
    } catch {
      // A record that outlives its entry costs one recovery prompt that
      // resolves itself: the recovery check deletes a draft matching the
      // server. Never block the user's navigation on this.
    }
  }, [cancelPending]);

  /**
   * Cancel: forget the local copy, and store nothing more from this editor.
   */
  const discard = useCallback(() => {
    closing.current = true;
    return remove();
  }, [remove]);

  /**
   * Put the local copy back to how it was when the editor opened. For Cancel on
   * a draft reopened from Drafts: the edits go, the draft does not. Nothing is
   * stored from here on, so neither typing nor the teardown flush can undo it.
   *
   * Unlike `remove`, a failure rejects: the stored copy may still hold the
   * edits, so the editor has to stay open and say so. Keeping the writing is
   * then switched back on.
   */
  const restore = useCallback(
    async (record: EditorDraftV1) => {
      cancelPending();
      closing.current = true;
      opSeq.current += 1;
      try {
        await draftRepository.write(record);
      } catch (error) {
        closing.current = false;
        schedule();
        throw error;
      }
    },
    [cancelPending, schedule],
  );

  useEffect(() => {
    /**
     * `visibilitychange` is the one that lands. `pagehide` fires too late on
     * mobile for an async IndexedDB transaction to be certain of completing —
     * so this is best effort, and the 500ms debounce is what actually bounds
     * how much writing is at risk. Do not claim otherwise on screen.
     */
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    const onPageHide = () => flush();

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [flush]);

  /**
   * Teardown is a flush point: leaving the editor by any route — including an
   * in-app navigation that never fires a page lifecycle event — must not drop
   * the last few hundred milliseconds of typing.
   *
   * A LAYOUT effect, and it has to be. `getDocument` reads the editing surface
   * through a ref. React runs a parent's layout cleanups before its children's,
   * and passive ones only after every ref is detached, so from a passive
   * cleanup there is no document left to read and the edits are lost silently.
   */
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancelPending();
      if (unstored.current) void write();
    };
  }, [cancelPending, write]);

  return {
    status,
    omittedTransientUploads,
    schedule,
    flush,
    keep,
    remove,
    discard,
    restore,
    keepForSending,
  };
}

export type LocalDraftState = ReturnType<typeof useLocalDraft>;
