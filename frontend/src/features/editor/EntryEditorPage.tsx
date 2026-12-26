import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useBlocker,
  useNavigate,
  useParams,
  useRouter,
  useSearch,
} from "@tanstack/react-router";
import { Plus, Trash2, TriangleAlert } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { api } from "../../api/client/api";
import { type ApiError, errorCode, isConflict } from "../../api/client/errors";
import type {
  IntegrationAssetResponse,
  JournalResponse,
  MomentCreate,
  MomentMediaResponse,
  MomentResponse,
  MomentUpdate,
  QuillDelta,
  UserSummary,
} from "../../api/generated/types.gen";
import { queryKeys } from "../../api/query/keys";
import {
  currentUserQuery,
  entryQuery,
  instanceConfigQuery,
  integrationStatusQuery,
  journalsQuery,
  mediaFormatsQuery,
  momentQuery,
  promptQuery,
} from "../../api/query/options";
import {
  browserTimeZone,
  defaultUtcForDay,
  formatDayLong,
  formatTimeOfDay,
  isIsoDay,
  todayInTimezone,
} from "../../lib/datetime";
import { defaultJournalId } from "../../lib/journalOrder";
import { useCompactViewport } from "../../lib/useCompactViewport";
import { mediaPath } from "../../lib/mediaUrl";
import { uuid } from "../../lib/uuid";
import { EntryHeader } from "../../components/journiv/EntryHeader";
import { AppConfirmDialog } from "../../components/journiv/AppConfirmDialog";
import { deleteMomentMedia } from "../../components/journiv/deleteMomentMedia";
import { MomentChips } from "../../components/journiv/MomentChips";
import { MomentMediaGallery } from "../../components/journiv/MomentMediaGallery";
import { PageBar } from "../../components/journiv/PageBar";
import { StatusView } from "../../components/journiv/StatusView";
import { useMomentMedia } from "../../components/journiv/useMomentMedia";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { IconButton } from "../../components/ui/icon-button";
import { Skeleton } from "../../components/ui/skeleton";
import { isUploadBusy } from "../../lib/uploadStatus";
import { JournalFormDialog } from "../journals/JournalFormDialog";
import "../journals/journals.css";
import { useJournalMutations } from "../journals/useJournalMutations";
import { coordinateLabel } from "../../lib/geolocation";
import { photoExifSuggestionsEnabled } from "../../lib/photoExifPreference";
import { PromptBanner } from "../prompts/PromptBanner";
import { PromptPickerDialog } from "../prompts/PromptPickerDialog";
import { prependPromptHeading } from "../prompts/promptSeed";
import { useShell } from "../shell/shellContext";
import { prependPlainParagraph } from "./bodySeed";
import { DictationBar } from "./DictationBar";
import {
  DraftMediaUnreachable,
  DraftRecoveryPrompt,
  LocalDraftStatus,
} from "./DraftRecovery";
import {
  EMPTY_DELTA,
  INLINE_MEDIA_KINDS,
  type InlineMediaKind,
  inlineMediaPaths,
  isEditableDocumentDelta,
  JOURNIV_DELTA_FORMATS,
} from "./deltaProfile";
import { draftKeyFor, type EditorDraftV1 } from "./draftRepository";
import { Byline } from "../sharing/Byline";
import {
  isSharedJournal,
  journalPermissions,
  personName,
} from "../sharing/permissions";
import { SharedJournalNotice } from "../sharing/SharedJournalNotice";
import { toast } from "../../components/ui/toast";
import { EntryDateControl } from "./EntryDateControl";
import type { PhotoExifSuggestion } from "./exifMetadata";
import { SaveStatus } from "./SaveStatus";
import { acceptAttribute } from "./mediaUpload";
import { UPLOAD_BLOT_NAME } from "./uploadPlaceholder";
import { useDraftRecovery } from "./useDraftRecovery";
import { useKeyboardInset } from "./useKeyboardInset";
import { type DraftIdentity, useEntryDraft } from "./useEntryDraft";
import { useLocalDraft } from "./useLocalDraft";
import { useAnchorPruning } from "./useAnchorPruning";
import { useDictation } from "./useDictation";
import {
  onSharedContent,
  returnSharedContent,
  takeSharedContent,
} from "./sharedContent";
import { onVoiceNoteRequest } from "./voiceNoteRequest";
import { useMediaAttachments } from "./useMediaAttachments";
import { ImmichPickerDialog } from "./immich/ImmichPickerDialog";
import { useImmichAttachments } from "./immich/useImmichAttachments";
import { EditorToolbar } from "./EditorToolbar";
import { consumePendingImmichAssets } from "./immich/pendingImmichAssets";
import {
  type EditorState,
  QuillSurface,
  type QuillSurfaceHandle,
} from "./QuillSurface";
import { isExplicitSaveShortcut } from "./shortcuts";
import "./editor.css";
import { formatNumber } from "../../app/i18n/i18n";

// `acceptAttribute` moved to ./mediaUpload (Quick Log shares it). Re-exported so
// existing importers — and editorFormats.test.tsx — keep their import path.
export { acceptAttribute } from "./mediaUpload";

/**
 * Leaving the editor with writing that never reached the server.
 *
 * Two different things, and they must not share one sentence. Navigating away
 * leaves the local copy in place, so it is offered back next time. Cancel is an
 * explicit discard: it removes that copy and cleans up the draft this session
 * created. Saying "your writing is kept" on the second one would be a lie told
 * at the exact moment it matters. (These are the in-app prompts only; the
 * browser writes its own text for a reload or a closed tab.)
 */
const LEAVE_CONFIRMATION = msg`Leave without saving to your journal? Your writing is kept on this device.`;
const CANCEL_CONFIRMATION = msg`Discard this entry? The writing will not be kept on this device either.`;
/** A reopened draft outlives Cancel: only this session's edits are dropped. */
const CANCEL_DRAFT_CONFIRMATION = msg`Discard the changes you just made? The draft itself stays in Drafts.`;

export const EDITOR_FORMATS = [
  ...JOURNIV_DELTA_FORMATS,
  // Every media kind the guard admits must be here too, or Quill throws
  // "Unable to create <kind> blot" when it loads such a document.
  ...INLINE_MEDIA_KINDS,
  UPLOAD_BLOT_NAME,
] as const;

/**
 * The media kinds the editor can place inline: exactly what `QuillSurface` has
 * a blot for (`image` is Quill's own; `video`/`audio` are Journiv's, registered
 * in mediaBlots.ts) and what the document guard admits. A `media_type` outside
 * this set (`"unknown"`) stays a Moment attachment — never offered "Add to
 * entry", never inserted.
 */
const canInlineMediaKind = (
  value: MomentMediaResponse["media_type"],
): boolean => (INLINE_MEDIA_KINDS as readonly string[]).includes(value);

/**
 * An attachment the tray may place in the prose: an embeddable kind that has
 * finished processing. The moment-media list signs every row, including ones
 * still processing or failed, so a URL alone does not mean it will display.
 */
const canAddToEntry = (item: MomentMediaResponse): boolean =>
  canInlineMediaKind(item.media_type) &&
  Boolean(item.signed_url) &&
  (item.upload_status ?? "completed") === "completed";

export function EntryEditorPage() {
  const { momentId, journalId } = useParams({ strict: false }) as {
    momentId?: string;
    journalId?: string;
  };
  const {
    date: dateParam,
    draft: draftParam,
    q = "",
    prompt: promptParam,
    seedNote: seedNoteParam,
    fromDrafts = false,
  } = useSearch({ strict: false }) as {
    date?: string;
    draft?: string;
    q?: string;
    prompt?: string;
    seedNote?: boolean;
    fromDrafts?: boolean;
  };
  const navigate = useNavigate();
  const router = useRouter();
  // A prompt to start a NEW entry from (docs/features/prompts.md). It seeds the
  // body heading before the editor mounts and links `prompt_id` on save. A bad
  // id just yields no prompt — it never blocks writing.
  const promptFromParam = useQuery({
    ...promptQuery(promptParam ?? ""),
    enabled: Boolean(promptParam) && !momentId,
  });
  const moment = useQuery({
    ...momentQuery(momentId ?? ""),
    enabled: Boolean(momentId),
  });
  const entry = useQuery({
    ...entryQuery(moment.data?.entry?.id ?? ""),
    enabled: Boolean(moment.data?.entry?.id),
  });
  const journals = useQuery(journalsQuery());
  const formats = useQuery(mediaFormatsQuery());
  // Drafts are scoped to the signed-in account. Without an id there is nothing
  // safe to key a record on, so nothing is stored at all.
  const currentUser = useQuery(currentUserQuery());

  /**
   * The id a NEW entry's draft is filed under, held steady for this editing
   * session and carried in `?draft=` so a reload finds the same record. An
   * existing entry keys on its own id and needs none of this.
   */
  const localDraftIdRef = useRef(draftParam ?? uuid());
  const localDraftId = momentId ? undefined : localDraftIdRef.current;

  const draftKey = draftKeyFor({
    userId: currentUser.data?.id,
    entryId: moment.data?.entry?.id,
    momentId,
    localDraftId,
  });

  const serverContent = entry.data?.content_delta ?? undefined;
  const recovery = useDraftRecovery({
    key: draftKey,
    momentId,
    serverContent,
    serverTitle: entry.data?.title ?? "",
    serverJournalId: entry.data?.journal_id,
    serverUpdatedAt: entry.data?.updated_at,
    serverLoaded: !momentId || Boolean(moment.data),
    // A document the editor cannot represent is never opened, so it can never
    // have produced a draft either.
    enabled: !serverContent || isEditableDocumentDelta(serverContent),
  });

  /** Which document the editor will open with, once the reader has chosen. */
  const [choice, setChoice] = useState<"server" | "draft" | null>(null);

  /**
   * Puts the local draft id in the URL, once something has actually been
   * stored. Replace, not push: recovering a draft is not a step in the reader's
   * history. The blocker ignores this navigation (see `shouldBlock`).
   */
  const rememberDraftInUrl = useCallback(() => {
    if (!localDraftId || draftParam === localDraftId) return;
    // The writer is already on their way out and the next page is loading.
    // Navigating now would ask them a second time, then bring them back here.
    if (
      router.latestLocation.pathname !== router.state.resolvedLocation?.pathname
    )
      return;
    // Named routes, because only the two "new" routes carry `draft` in their
    // search schema — the type system enforces that the parameter cannot be
    // pushed onto a route that would silently drop it.
    // `prompt` rides along so a reload before the entry is saved still opens
    // with the prompt context (docs/features/prompts.md).
    void (journalId
      ? navigate({
          to: "/journals/$journalId/new",
          params: { journalId },
          search: {
            q,
            date: dateParam,
            draft: localDraftId,
            prompt: promptParam,
          },
          replace: true,
        })
      : navigate({
          to: "/timeline/new",
          search: {
            q,
            date: dateParam,
            draft: localDraftId,
            prompt: promptParam,
          },
          replace: true,
        }));
  }, [
    dateParam,
    draftParam,
    journalId,
    localDraftId,
    navigate,
    promptParam,
    q,
    router,
  ]);

  /**
   * Once the editor is open it stays open.
   *
   * The draft decision resolves asynchronously — the signed-in user, the local
   * record, the Moment's media — and any of those settling later must not
   * replace a mounted editor with a gate. That would tear down `QuillSurface`
   * and take the reader's typing with it.
   */
  const opened = useRef(false);

  // Drafts are scoped to the signed-in user, so the decision cannot even be
  // framed until that id is known. Waiting here costs a moment; deciding twice
  // would cost the editor's state.
  if (currentUser.isLoading && !opened.current) return <EditorSkeleton />;
  if (momentId && moment.isLoading) return <EditorSkeleton />;
  if (momentId && (moment.isError || !moment.data))
    return (
      <EditorLoadError
        retry={() => moment.refetch()}
        draftIsSafe={recovery.state.phase === "offer"}
      />
    );
  if (moment.data?.entry && entry.isLoading) return <EditorSkeleton />;
  if (moment.data?.entry && (entry.isError || !entry.data))
    return (
      <EditorLoadError
        retry={() => entry.refetch()}
        draftIsSafe={recovery.state.phase === "offer"}
      />
    );
  if (journals.isLoading) return <EditorSkeleton />;
  if (!journals.data)
    return (
      <EditorLoadError
        retry={() => journals.refetch()}
        draftIsSafe={recovery.state.phase === "offer"}
      />
    );

  // Wait for the prompt before mounting: QuillSurface takes its document once
  // and cannot be reseeded, so the heading has to be in `initialContent`.
  if (promptParam && !momentId && promptFromParam.isLoading && !opened.current)
    return <EditorSkeleton />;

  // A viewer, or a member without co-editing, who followed an edit link.
  const notAllowed = moment.data
    ? moment.data.entry
      ? entry.data?.can_edit === false
      : moment.data.can_edit === false
    : false;
  if (notAllowed) {
    return (
      <UnsupportedEditor
        momentId={moment.data?.id ?? momentId ?? ""}
        routeJournalId={journalId}
        reason="permission"
      />
    );
  }

  const serverInitialContent = serverContent ?? EMPTY_DELTA;
  if (!isEditableDocumentDelta(serverInitialContent)) {
    return (
      <UnsupportedEditor
        momentId={moment.data?.id ?? momentId ?? ""}
        routeJournalId={journalId}
      />
    );
  }

  // Everything about the local draft is settled BEFORE the form mounts:
  // `QuillSurface` takes its document once and cannot be reseeded.
  if (choice === null && !opened.current) {
    if (
      recovery.state.phase === "checking" ||
      recovery.state.phase === "resolving"
    ) {
      return <EditorSkeleton />;
    }
    if (recovery.state.phase === "unreachable-media") {
      const unreachable = recovery.state;
      return (
        <DraftMediaUnreachable
          draft={unreachable.draft}
          onRetry={unreachable.retry}
          onDiscard={() => {
            void recovery.discard();
            setChoice("server");
          }}
        />
      );
    }
    if (recovery.state.phase === "offer") {
      const offer = recovery.state;
      return (
        <DraftRecoveryPrompt
          draft={offer.draft}
          serverChanged={offer.serverChanged}
          unresolvedMediaCount={offer.unresolvedMediaCount}
          isNewEntry={!momentId}
          onRecover={() => setChoice("draft")}
          onDiscard={() => {
            void recovery.discard();
            setChoice("server");
          }}
        />
      );
    }
  }

  const recovered =
    choice === "draft" && recovery.state.phase === "offer"
      ? recovery.state
      : null;
  opened.current = true;

  // A prompt seeds a heading at the top of a fresh document. A recovered draft
  // brings its own content and wins; an existing entry is never seeded.
  const promptForEntry =
    !momentId && promptFromParam.data ? promptFromParam.data : null;

  // Quick Log's "Continue as full entry" hands the moment over with its short
  // text still in `moment.note`; `?seedNote` asks for that text as the opening
  // paragraph so the writer keeps going from where they left off
  // (docs/features/quicklog.md). Only when this moment has no entry yet — an
  // existing entry owns its own body.
  const noteToSeed =
    seedNoteParam &&
    momentId &&
    moment.data &&
    !moment.data.entry &&
    moment.data.note?.trim()
      ? moment.data.note.trim()
      : null;

  const seededInitialContent =
    promptForEntry && !recovered
      ? prependPromptHeading(serverInitialContent, promptForEntry.text)
      : noteToSeed && !recovered
        ? prependPlainParagraph(serverInitialContent, noteToSeed)
        : serverInitialContent;

  // A new entry can't start in a journal you only view, or, from an old draft
  // on this device, in one you have left.
  const canWriteIn = (id: string | undefined) => {
    const journal = journals.data?.find((item) => item.id === id);
    return Boolean(journal && journalPermissions(journal).can_create_entry);
  };

  return (
    <EntryEditorForm
      key={momentId ?? `new-${journalId ?? "timeline"}`}
      initialContent={recovered?.content ?? seededInitialContent}
      // Newer local drafts carry promptId even when it is explicitly null, so
      // recovery preserves both a picked link and a deliberate removal. Older
      // records do not have the field and retain their route prompt behaviour.
      initialPromptId={
        recovered && "promptId" in recovered.draft
          ? (recovered.draft.promptId ?? null)
          : promptForEntry?.id
      }
      initialPromptText={
        recovered && "promptId" in recovered.draft
          ? recovered.draft.promptId === promptForEntry?.id
            ? promptForEntry?.text
            : undefined
          : promptForEntry?.text
      }
      initialJournalId={
        (momentId
          ? (recovered?.draft.journalId ?? entry.data?.journal_id)
          : [recovered?.draft.journalId, journalId].find(canWriteIn)) ??
        defaultJournalId(journals.data) ??
        ""
      }
      initialTitle={recovered?.draft.title ?? entry.data?.title ?? ""}
      journals={journals.data}
      acceptedMedia={formats.data}
      moment={moment.data}
      routeJournalId={journalId}
      draftKey={draftKey}
      draftUserId={currentUser.data?.id}
      localDraftId={localDraftId}
      serverUpdatedAt={entry.data?.updated_at}
      lastEditedBy={entry.data?.last_edited_by}
      // A recovered draft brings its server Moment back with it, so Done
      // finalises the Moment that already owns the recovered media instead of
      // creating a second one. Only for a NEW entry: on an existing one the
      // recorded Moment is the reader's own saved entry, not a draft. The
      // identity is the one the server confirmed, not the one the record
      // remembered — null when that Moment is gone, and Done then makes a
      // fresh one rather than failing forever.
      recoveredIdentity={(!momentId && recovered?.verifiedIdentity) || null}
      // Attachments the recovered draft still has. They belong to the draft
      // Moment, so cancelling must keep them — the same thing it does for a
      // session that never reloaded.
      recoveredMediaIds={
        (!momentId && recovered?.resolvedMediaIds) || undefined
      }
      // A backdated logged date the recovered draft carried, so a reload before
      // the server Moment exists does not silently reset it to "now".
      recoveredLoggedAtUtc={
        (!momentId && recovered?.draft.loggedAtUtc) || undefined
      }
      recoveredLoggedTimezone={
        (!momentId && recovered?.draft.loggedTimezone) || undefined
      }
      initialDate={!momentId && isIsoDay(dateParam) ? dateParam : undefined}
      // Content the reader chose to bring back is unsaved by definition.
      startsDirty={choice === "draft"}
      fromDrafts={fromDrafts || Boolean(entry.data?.is_draft)}
      recoveredRecord={recovered?.draft}
      onDraftStored={rememberDraftInUrl}
      // The seeded note is now part of the body; the first save clears
      // `moment.note` in the same request so the reader does not show it twice.
      seededNote={Boolean(noteToSeed) && !recovered}
    />
  );
}

function EntryEditorForm({
  initialContent,
  initialJournalId,
  initialTitle,
  journals,
  acceptedMedia,
  moment,
  routeJournalId,
  draftKey,
  draftUserId,
  localDraftId,
  serverUpdatedAt,
  lastEditedBy,
  recoveredIdentity,
  recoveredMediaIds,
  recoveredLoggedAtUtc,
  recoveredLoggedTimezone,
  initialDate,
  startsDirty,
  fromDrafts,
  recoveredRecord,
  onDraftStored,
  initialPromptId,
  initialPromptText,
  seededNote = false,
}: {
  initialContent: QuillDelta;
  initialJournalId: string;
  initialTitle: string;
  journals: JournalResponse[];
  acceptedMedia?: unknown;
  moment?: MomentResponse;
  routeJournalId?: string;
  /** Where this session's local draft lives; null when none can be kept. */
  draftKey: string | null;
  draftUserId?: string;
  localDraftId?: string;
  serverUpdatedAt?: string;
  /** Who last saved the entry, for "edited by" in a shared journal. */
  lastEditedBy?: UserSummary | null;
  recoveredIdentity: DraftIdentity | null;
  recoveredMediaIds?: string[];
  /** A backdated logged date a recovered new-entry draft carried. */
  recoveredLoggedAtUtc?: string;
  recoveredLoggedTimezone?: string;
  /** Initial calendar day (`YYYY-MM-DD`) when started from the Calendar pane. */
  initialDate?: string;
  startsDirty: boolean;
  /** Opened from Drafts, so Cancel goes back there. */
  fromDrafts: boolean;
  /** The local copy this session was opened with, as it was stored. */
  recoveredRecord?: EditorDraftV1;
  onDraftStored: () => void;
  /** Prompt this NEW entry was opened from (`/timeline/new?prompt=`). Its
   *  heading is already seeded into `initialContent`; this links `prompt_id`
   *  on save and shows the banner (docs/features/prompts.md). */
  /** `null` is an explicit recovered removal; undefined uses the server link. */
  initialPromptId?: string | null;
  initialPromptText?: string;
  /** Quick Log handoff: `moment.note` has been seeded into `initialContent`, so
   *  the first save must also clear it (docs/features/quicklog.md). */
  seededNote?: boolean;
}) {
  const { t } = useLingui();
  const { q = "" } = useSearch({ strict: false }) as { q?: string };
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const surfaceRef = useRef<QuillSurfaceHandle>(null);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // The editor root. `useKeyboardInset` writes the live on-screen-keyboard
  // height onto it as a CSS variable so the compact toolbar can dock above the
  // keyboard — imperatively, never as React state (a keystroke must not
  // re-render this page). No-op above the compact width.
  const editorRootRef = useRef<HTMLDivElement>(null);
  useKeyboardInset(editorRootRef, useCompactViewport());
  // Media uploaded during THIS session, so cancel can clean up only what it
  // introduced and never pre-existing Moment media. A recovered draft's
  // attachments start here too: they were uploaded by an earlier run of this
  // same unfinished entry, and a reload must not turn Cancel from "keep the
  // photographs" into "delete them".
  const sessionMediaRef = useRef<string[]>([...(recoveredMediaIds ?? [])]);
  const allowNavigationRef = useRef(false);
  // A new entry has no Moment yet. It defaults to now in the browser's zone,
  // or to the calendar day passed via `?date=YYYY-MM-DD`; the header date
  // control can move it later, and a recovered draft brings its own value back.
  const [draftAt, setDraftAt] = useState(() => {
    const zone = recoveredLoggedTimezone ?? browserTimeZone();
    if (recoveredLoggedAtUtc) {
      return { utc: recoveredLoggedAtUtc, timezone: zone };
    }
    if (initialDate) {
      return { utc: defaultUtcForDay(initialDate, zone), timezone: zone };
    }
    return { utc: new Date().toISOString(), timezone: zone };
  });
  /** True once the writer has picked a date, so an unchanged draft is not pinned. */
  const dateChosen = useRef(Boolean(recoveredLoggedAtUtc || initialDate));
  // What the header, weather lookup and draft creation read. An existing Moment
  // is its own source of truth and keeps its own timezone; a new entry uses the
  // picked (or default) value.
  const effectiveLoggedAtUtc = moment?.logged_at_utc ?? draftAt.utc;
  const effectiveTimezone =
    moment?.logged_timezone || (moment ? "UTC" : draftAt.timezone);
  const entryDateTz =
    moment?.logged_date_tz ??
    todayInTimezone(effectiveTimezone, new Date(effectiveLoggedAtUtc));
  const draft = useEntryDraft({
    moment,
    loggedAtUtc: draftAt.utc,
    loggedTimezone: draftAt.timezone,
    initialIdentity: recoveredIdentity,
  });
  // An unfinished entry reopened from Drafts (docs/features/drafts.md), as
  // opposed to `draft`, which is the one THIS session creates and may clean up.
  // Without a record it may be only a voice note, which is kept all the same.
  // Fixed at mount: a later refetch must not change who owns the draft.
  const [reopened] = useState(() =>
    moment?.entry?.is_draft || (fromDrafts && (recoveredRecord || !moment))
      ? { record: recoveredRecord, identity: recoveredIdentity }
      : null,
  );
  const reopenedDraft = Boolean(reopened);
  const [title, setTitle] = useState(initialTitle);
  const [journalId, setJournalId] = useState(initialJournalId);
  const [bodyDirty, setBodyDirty] = useState(startsDirty);
  const [metaDirty, setMetaDirty] = useState(false);
  const [error, setError] = useState("");
  /** Cancel on a reopened draft could not put its stored copy back. */
  const [cancelFailed, setCancelFailed] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [createJournalOpen, setCreateJournalOpen] = useState(false);
  const journalMutations = useJournalMutations();
  const [photoSuggestion, setPhotoSuggestion] =
    useState<PhotoExifSuggestion | null>(null);
  const [photoLocationError, setPhotoLocationError] = useState("");
  const [savingPhotoLocation, setSavingPhotoLocation] = useState(false);
  const [deleteVoiceNoteId, setDeleteVoiceNoteId] = useState<string | null>(
    null,
  );
  const [deletingVoiceNote, setDeletingVoiceNote] = useState(false);
  const [voiceNoteDeleteError, setVoiceNoteDeleteError] = useState("");

  // The prompt this entry is written from (docs/features/prompts.md). A NEW
  // entry may arrive with one via `?prompt=`; either kind of entry can pick
  // one from the in-editor picker. `null` means no link.
  const initialPromptLink =
    initialPromptId !== undefined
      ? initialPromptId
      : (moment?.prompt_id ?? null);
  const [promptId, setPromptId] = useState<string | null>(initialPromptLink);
  const [pickedPromptText, setPickedPromptText] = useState<string | undefined>(
    initialPromptText,
  );
  // Tracks prompt text seeded into a brand-new entry so a prompt-only body
  // (with no user-written text, title, or media) is not saved as an accidental
  // local draft. Kept even if the prompt banner is removed without typing.
  const [seededPromptText, setSeededPromptText] = useState<string | null>(() =>
    !moment && !reopenedDraft && initialPromptText ? initialPromptText : null,
  );
  const [promptPickerOpen, setPromptPickerOpen] = useState(false);
  // The picker and the `?prompt=` seed carry the text; an existing entry only
  // has the id, so fetch it for the banner.
  const bannerPromptQuery = useQuery({
    ...promptQuery(promptId ?? ""),
    enabled: Boolean(promptId) && !pickedPromptText,
  });
  const bannerPromptText = pickedPromptText ?? bannerPromptQuery.data?.text;
  const promptDirty = promptId !== initialPromptLink;
  /**
   * The server refused this save because the entry moved underneath it. Held in
   * state rather than read off the mutation, because it must survive the retry
   * that resolves it and clear only when that retry is actually made.
   */
  const [conflict, setConflict] = useState(false);
  // How many saves were refused, so each one brings the message into view.
  const [refusals, setRefusals] = useState(0);
  /** The version the conflict reported, for "Save anyway" on someone else's
   *  entry, which must still name a version. */
  const conflictUpdatedAt = useRef<string | undefined>(undefined);
  /** Who saved the entry underneath this edit, from the 409 body. */
  const [conflictEditor, setConflictEditor] = useState<UserSummary | null>(
    null,
  );

  // The Moment that owns this entry's metadata. For an existing Moment that is
  // `moment` (the parent refetches it on invalidation, so it stays current). A
  // new entry has none until the Details popover — or media — creates the draft;
  // then we query that draft so the header meta and foot chips can update.
  const draftMomentId = moment ? null : (draft.draft?.momentId ?? null);
  const liveDraftMoment = useQuery({
    ...momentQuery(draftMomentId ?? ""),
    enabled: Boolean(draftMomentId),
  });
  const momentForDisplay = moment ?? liveDraftMoment.data;
  // The Moment's attached media, with signed-URL expiry recovery. Feeds both
  // the Immich-suggestion gate and the attached-media gallery shown above the
  // prose when writing about an existing Moment (docs/features/editor.md).
  const momentMedia = useMomentMedia(
    momentForDisplay?.id ?? "",
    (momentForDisplay?.media_count ?? 0) > 0,
  );
  useAnchorPruning({
    momentId: momentForDisplay?.id,
    mediaCount: momentForDisplay?.media_count,
    media: momentMedia,
  });
  // Inline media paths from the LIVE document, so an item is dropped from the
  // attached-media gallery the instant it is placed inline. Seeded from the
  // starting document; `QuillSurface` reports every change after that.
  const [inlineMediaPathSet, setInlineMediaPathSet] = useState<
    ReadonlySet<string>
  >(() => new Set(inlineMediaPaths(initialContent)));
  const [editorState, setEditorState] = useState<EditorState>({
    formats: {},
    focused: false,
    selectionLength: 0,
    wordCount: 0,
    selectedMedia: null,
  });
  // The tray belongs to the Moment, so it follows the Moment: an existing one,
  // or a NEW entry's draft once something attached to it is not in the writing —
  // a dictation recording, which is never placed inline. A new entry whose only
  // media is inline photos keeps no tray, exactly as before.
  const trayMoment =
    moment ??
    ((momentMedia.items ?? []).some(
      (item) => !inlineMediaPathSet.has(mediaPath(item.signed_url ?? "")),
    )
      ? momentForDisplay
      : undefined);
  const titleDirty = title !== initialTitle;
  const journalDirty = journalId !== initialJournalId;
  const dirty =
    titleDirty || journalDirty || bodyDirty || metaDirty || promptDirty;

  // Read by the PWA update bar (docs/features/pwa.md) to confirm before a
  // restart -- useLocalDraft below already flushes on pagehide, so the
  // restart itself never loses writing; this only decides whether to ask.
  const { setHasUnsavedDraft } = useShell();
  useEffect(() => {
    setHasUnsavedDraft(dirty);
    return () => setHasUnsavedDraft(false);
  }, [dirty, setHasUnsavedDraft]);

  /**
   * The local safety net. Not autosave: Done is still the only thing that puts
   * writing in a journal. This only means a reload does not take it away.
   */
  const localDraft = useLocalDraft({
    key: draftKey,
    identity: draftUserId
      ? {
          userId: draftUserId,
          ...((moment?.entry?.id ?? draft.draft?.entryId)
            ? {
                entryId: moment?.entry?.id ?? draft.draft?.entryId ?? undefined,
              }
            : {}),
          ...((moment?.id ?? draft.draft?.momentId)
            ? { momentId: moment?.id ?? draft.draft?.momentId }
            : {}),
          ...(localDraftId ? { localDraftId } : {}),
        }
      : null,
    journalId,
    othersEntry: moment?.can_edit === false,
    title,
    promptId,
    // Only a NEW entry's picked date needs keeping locally — an existing
    // Moment already holds the real value on the server.
    loggedAtUtc: !moment && dateChosen.current ? draftAt.utc : undefined,
    loggedTimezone:
      !moment && dateChosen.current ? draftAt.timezone : undefined,
    baseUpdatedAt: serverUpdatedAt,
    dirty,
    // `getContents()` strips in-flight upload placeholders, so a document that
    // is mid-upload still yields something safe to keep.
    getDocument: useCallback(
      () => surfaceRef.current?.getContents() ?? null,
      [],
    ),
    onFirstStore: onDraftStored,
    skipWhenEmpty:
      !moment &&
      !reopenedDraft &&
      !draft.draft &&
      !dateChosen.current &&
      !journalDirty,
    seededPromptText,
  });

  /**
   * Restarts the local debounce. Called from every handler that changes
   * something worth keeping — deliberately explicit rather than an effect
   * watching state, so it is obvious at each call site what is being protected.
   * The server is never called from this path.
   */
  const keepLocally = localDraft.schedule;
  // Journals you can write in: not archived, and not one you only view.
  const writableJournals = journals.filter(
    (journal) =>
      !journal.is_archived && journalPermissions(journal).can_create_entry,
  );
  const activeJournals = journals.filter(
    (journal) =>
      writableJournals.includes(journal) ||
      (!journal.is_archived &&
        Boolean(moment) &&
        journal.id === initialJournalId),
  );
  /**
   * Someone else's entry, opened because co-editing is on. The server lets
   * you change only its title and text (sharing plan §5.11, item 5), through
   * the entry route, so media, details, the date and the journal are locked.
   */
  const editingOthers = moment?.can_edit === false;
  // Say it while Undo still helps, not only when the server refuses the save.
  const authorMedia = new Set(inlineMediaPaths(initialContent));
  const authorMediaChanged =
    editingOthers &&
    (authorMedia.size !== inlineMediaPathSet.size ||
      [...authorMedia].some((path) => !inlineMediaPathSet.has(path)));
  const needsJournalSelector =
    !editingOthers &&
    (!moment ||
      activeJournals.length > 1 ||
      !activeJournals.some((journal) => journal.id === initialJournalId));

  const ensureMediaDraft = useCallback(async () => {
    if (!journalId) {
      setError(t`Choose a Journal before adding media`);
      return null;
    }
    try {
      return await draft.ensure(journalId);
    } catch {
      setError(t`Could not prepare this entry for media. Try again.`);
      return null;
    }
  }, [draft, journalId, t]);
  const onMediaDirty = useCallback(() => {
    setBodyDirty(true);
    keepLocally();
  }, [keepLocally]);
  const trackSessionMedia = useCallback(
    (mediaId: string) => sessionMediaRef.current.push(mediaId),
    [],
  );
  const handleExifSuggestion = useCallback(
    (suggestion: PhotoExifSuggestion) => {
      setPhotoSuggestion((current) => ({
        capturedAt: current?.capturedAt ?? suggestion.capturedAt,
        location: current?.location ?? suggestion.location,
      }));
    },
    [],
  );

  const media = useMediaAttachments({
    surfaceRef,
    ensureDraft: ensureMediaDraft,
    onDirty: onMediaDirty,
    onMediaAdded: trackSessionMedia,
    exifSuggestionsEnabled: !editingOthers && photoExifSuggestionsEnabled(),
    onExifSuggestion: handleExifSuggestion,
  });

  // Immich source: shown as a "This device / Immich" choice inside the picker
  // when this instance provides an Immich server and the user has connected.
  const instanceConfig = useQuery(instanceConfigQuery());
  const immichEnabled = Boolean(instanceConfig.data?.immich_base_url);
  const immichStatus = useQuery({
    ...integrationStatusQuery(),
    enabled: immichEnabled,
  });
  const immichConnection = immichStatus.isPending
    ? "loading"
    : immichStatus.data?.status === "connected"
      ? immichStatus.data.last_error
        ? "error"
        : "connected"
      : "disconnected";
  const [immichPickerOpen, setImmichPickerOpen] = useState(false);

  const immichMedia = useImmichAttachments({
    surfaceRef,
    ensureDraft: ensureMediaDraft,
    onDirty: onMediaDirty,
    onMediaAdded: trackSessionMedia,
  });
  // Gates the editor's "Suggested from Immich" people strip: only ask Immich's
  // face index about a moment that actually holds Immich media.
  const hasImmichMedia =
    immichEnabled &&
    (immichMedia.attachments.length > 0 ||
      momentMedia.items?.some((media) => media.origin?.source === "immich") ===
        true);

  // After an Immich import lands, the moment's Immich asset ids change, so the
  // face-suggestion list must be recomputed (M2 "face lookup" seam).
  const attachFromImmich = useCallback(
    async (assets: Parameters<typeof immichMedia.attach>[0]) => {
      const attached = await immichMedia.attach(assets);
      const id = momentForDisplay?.id ?? draftMomentId;
      if (attached && id) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.immichPeopleSuggestions(id),
        });
      }
      return attached;
    },
    [immichMedia, momentForDisplay?.id, draftMomentId, queryClient],
  );

  // Attach any Immich photos handed off from the Calendar day panel once the
  // editor surface is mounted. Guarded by a ref so StrictMode cannot attach
  // the same selection twice; retains the batch for retry if draft creation
  // fails before anything is queued.
  const pendingImmichAttachedRef = useRef(false);
  const pendingHandoffInFlightRef = useRef(false);
  const [failedHandoffAssets, setFailedHandoffAssets] = useState<
    IntegrationAssetResponse[] | null
  >(null);
  const runPendingHandoff = useCallback(
    async (assets: IntegrationAssetResponse[]) => {
      if (pendingHandoffInFlightRef.current) return;
      pendingHandoffInFlightRef.current = true;
      setError("");
      try {
        const ok = await attachFromImmich(assets);
        setFailedHandoffAssets(ok ? null : assets);
      } finally {
        pendingHandoffInFlightRef.current = false;
      }
    },
    [attachFromImmich],
  );
  useEffect(() => {
    if (moment || pendingImmichAttachedRef.current) return;
    if (!surfaceRef.current) return;
    const handedOff = consumePendingImmichAssets(initialDate);
    if (!handedOff.length) return;
    pendingImmichAttachedRef.current = true;
    void runPendingHandoff(handedOff);
  }, [initialDate, moment, runPendingHandoff]);

  // Dictation records at the caret and attaches the audio to the Moment; it
  // never writes to the document (docs/features/editor.md, Voice notes). A NEW
  // entry's first recording creates the draft Moment, so Cancel has to protect it
  // the way it protects any other draft-creating write.
  const onDictationAttached = useCallback(() => {
    if (!moment) {
      setMetaDirty(true);
      keepLocally();
    }
  }, [keepLocally, moment]);
  const dictation = useDictation({
    surfaceRef,
    ensureDraft: ensureMediaDraft,
    queryClient,
    userId: draftUserId ?? null,
    draftKey,
    maxFileSizeMb: instanceConfig.data?.max_file_size_mb,
    onMediaAdded: trackSessionMedia,
    onAttached: onDictationAttached,
  });
  const toggleDictation = useCallback(() => {
    setError("");
    // Pressed again while it is still waiting on the microphone, this cancels the
    // start (`stop` does that); once recording, it stops.
    if (dictation.recording || dictation.starting) void dictation.stop();
    else void dictation.start();
  }, [dictation]);
  const startDictationRef = useRef(dictation.start);
  startDictationRef.current = dictation.start;
  // Waits for the server's size limit, which decides how long it may record.
  const canTakeVoiceNote = !moment && !instanceConfig.isLoading;
  useEffect(() => {
    if (!canTakeVoiceNote) return;
    return onVoiceNoteRequest(() => {
      // As in the toolbar: a save leaves the editor, and would drop it.
      if (mutationRef.current.isPending) return;
      // Does nothing while a recording is already running.
      void startDictationRef.current();
    });
  }, [canTakeVoiceNote]);

  // The shell hands shared files over only once. They stay here until an upload
  // has them: a journal may have to be chosen first, or the server may fail.
  const [sharedFiles, setSharedFiles] = useState<File[]>([]);
  const sharedFilesRef = useRef(sharedFiles);
  const keepSharedFiles = (change: (current: File[]) => File[]) => {
    sharedFilesRef.current = change(sharedFilesRef.current);
    setSharedFiles(sharedFilesRef.current);
  };
  const takingShared = useRef(0);
  const preparingShared = useRef(false);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const openMediaPicker = useCallback(() => {
    setError("");
    if (immichEnabled) setImmichPickerOpen(true);
    else fileInputRef.current?.click();
  }, [immichEnabled]);

  // Metadata editing needs a server Moment id. Reuse the lazy-draft path so a
  // new entry only creates a row once the user actually sets something.
  const ensureMomentId = useCallback(async (): Promise<string | null> => {
    if (moment) return moment.id;
    if (!journalId) {
      setError(t`Choose a Journal before adding details`);
      return null;
    }
    try {
      const identity = await draft.ensure(journalId);
      return identity.momentId;
    } catch {
      setError(t`Could not prepare this entry for details. Try again.`);
      return null;
    }
  }, [moment, draft, journalId, t]);

  const onDetailsSaved = useCallback(
    (savedMomentId: string) => {
      setError("");
      // Only a draft we created this session is at risk on Cancel; an existing
      // Moment's metadata is already persisted and must not look "unsaved".
      if (!moment) {
        setMetaDirty(true);
        keepLocally();
      }
      void queryClient.invalidateQueries({
        queryKey: queryKeys.moment(savedMomentId),
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.allMoments });
      void queryClient.invalidateQueries({ queryKey: queryKeys.insights });
      void queryClient.invalidateQueries({ queryKey: queryKeys.prompts });
    },
    [keepLocally, moment, queryClient],
  );

  const applyPhotoLocation = useCallback(async () => {
    const location = photoSuggestion?.location;
    if (!location || savingPhotoLocation) return;
    setPhotoLocationError("");
    setSavingPhotoLocation(true);
    try {
      const id = await ensureMomentId();
      if (!id) return;
      await api.updateMoment(id, {
        latitude: location.latitude,
        longitude: location.longitude,
        location_json: {
          latitude: location.latitude,
          longitude: location.longitude,
          name: coordinateLabel(location),
        },
      });
      onDetailsSaved(id);
      setPhotoSuggestion((current) =>
        current ? { ...current, location: undefined } : null,
      );
    } catch {
      setPhotoLocationError(
        t`That photo location couldn’t be saved. Try again.`,
      );
    } finally {
      setSavingPhotoLocation(false);
    }
  }, [
    ensureMomentId,
    onDetailsSaved,
    photoSuggestion?.location,
    savingPhotoLocation,
    t,
  ]);

  /**
   * Removes the media under the cursor from the writing. The file is not
   * deleted here: the backend removes media a save dropped from the document
   * (`delete_orphaned_media_for_delta`), so until Done this is undoable.
   */
  const removeSelectedMedia = useCallback(() => {
    if (!surfaceRef.current?.removeSelectedMedia()) return;
    setBodyDirty(true);
    keepLocally();
  }, [keepLocally]);

  /**
   * Places media already attached to this Moment into the prose. The signed
   * URL is inserted as-is; the backend maps it back to the media id on save, so
   * no second MomentMedia row is created. This is NOT session media — it
   * pre-existed the edit, so it is never tracked for Cancel cleanup. Once the
   * save persists it inline, later removing it from the prose deletes it
   * through the normal orphan path, same as any prose media.
   */
  const addAttachedMediaToEntry = useCallback(
    (item: MomentMediaResponse) => {
      if (!item.signed_url || !canAddToEntry(item)) return;
      surfaceRef.current?.insertMedia(
        item.media_type as InlineMediaKind,
        item.signed_url,
      );
      setBodyDirty(true);
      keepLocally();
    },
    [keepLocally],
  );

  const deleteVoiceNote = useCallback(async () => {
    const mediaId = deleteVoiceNoteId;
    const ownerId = momentForDisplay?.id;
    if (!mediaId || !ownerId) return;
    setDeletingVoiceNote(true);
    setVoiceNoteDeleteError("");
    try {
      await deleteMomentMedia(queryClient, ownerId, mediaId);
      sessionMediaRef.current = sessionMediaRef.current.filter(
        (id) => id !== mediaId,
      );
      setDeleteVoiceNoteId(null);
    } catch {
      setVoiceNoteDeleteError(t`Couldn’t delete the voice note. Try again.`);
    } finally {
      setDeletingVoiceNote(false);
    }
  }, [deleteVoiceNoteId, momentForDisplay?.id, queryClient, t]);

  const losesWork = dirty || sharedFiles.length > 0;
  const shouldBlock = useCallback(
    ({
      current,
      next,
    }: {
      current: { pathname: string };
      next: { pathname: string };
    }) => {
      // The editor navigates to ITSELF to record the local draft id in
      // `?draft=`. Prompting there would pop a discard dialog on the first
      // keystroke of every new entry.
      if (next.pathname === current.pathname) return false;
      return (
        !allowNavigationRef.current &&
        losesWork &&
        !window.confirm(t(LEAVE_CONFIRMATION))
      );
    },
    [losesWork, t],
  );
  useBlocker({
    shouldBlockFn: shouldBlock,
    enableBeforeUnload: losesWork,
    disabled: !losesWork,
  });

  // The title textarea grows with its content so long titles never clip.
  const resizeTitle = useCallback(() => {
    const node = titleRef.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${node.scrollHeight}px`;
  }, []);
  useLayoutEffect(resizeTitle, [resizeTitle]);
  // Re-measure if the user changes Title size while this editor stays open.
  useEffect(() => {
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(resizeTitle);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-title-size"],
    });
    return () => observer.disconnect();
  }, [resizeTitle]);

  const currentJournal = journals.find((item) => item.id === journalId);

  /** The writing on screen as plain text: title, blank line, body. */
  function writingAsText() {
    const ops = surfaceRef.current?.getContents()?.ops ?? [];
    const body = ops
      .map((op) => (typeof op.insert === "string" ? op.insert : ""))
      .join("")
      .trim();
    return [title.trim(), body].filter(Boolean).join("\n\n");
  }

  async function copyWriting() {
    try {
      await navigator.clipboard.writeText(writingAsText());
      toast.add({ type: "success", description: t`Your writing is copied.` });
    } catch {
      toast.add({
        type: "error",
        description: t`Couldn’t copy. Select the text and copy it yourself.`,
      });
    }
  }

  /**
   * Open the version that was saved. The writing here stays on this device
   * (the local draft), so the editor offers it back next time it opens.
   */
  async function reloadLatest() {
    if (!moment) return;
    await localDraft.flush();
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.moment(moment.id) }),
      ...(moment.entry
        ? [
            queryClient.invalidateQueries({
              queryKey: queryKeys.entry(moment.entry.id),
            }),
          ]
        : []),
    ]);
    allowNavigationRef.current = true;
    await goToReader(moment.id);
  }

  /** Keep both: save what is on screen as a new entry of your own, without
   *  the original's photos and recordings, which stay with it. */
  const saveAsNew = useMutation({
    mutationFn: async () => {
      const contentDelta = surfaceRef.current?.getContents();
      if (!contentDelta) throw new Error("Editor is not ready");
      const target = writableJournals.some((item) => item.id === journalId)
        ? journalId
        : defaultJournalId(writableJournals);
      if (!target) throw new Error(t`Choose a Journal before saving`);
      return api.createMoment({
        entry: {
          title: title.trim() || null,
          content_delta: {
            ops: (contentDelta.ops ?? []).filter(
              (op) => typeof op.insert === "string",
            ),
          },
          journal_id: target,
        },
        logged_at_utc: new Date().toISOString(),
        logged_timezone: browserTimeZone(),
      });
    },
    onSuccess: async (saved) => {
      allowNavigationRef.current = true;
      setConflict(false);
      await localDraft.remove();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.allMoments }),
        queryClient.invalidateQueries({ queryKey: queryKeys.journals }),
      ]);
      await goToReader(saved.id, saved.entry?.journal_id ?? undefined);
    },
    onError: () =>
      setError(
        t`Entry could not be saved. Your text is still here; try again.`,
      ),
  });

  const mutation = useMutation({
    /**
     * `overwrite` is the writer answering the conflict: save this, on top of
     * whatever the other device wrote. It is the only thing that drops
     * `expected_updated_at`, and only for the one request it is passed to.
     */
    mutationFn: async (overwrite: boolean = false) => {
      setError("");
      setCancelFailed(false);
      const contentDelta = surfaceRef.current?.getContents();
      if (!contentDelta) throw new Error("Editor is not ready");
      if (!journalId) throw new Error(t`Choose a Journal before saving`);
      if (!activeJournals.some((journal) => journal.id === journalId))
        throw new Error(t`Choose an active Journal before saving`);
      if (
        media.pending > 0 ||
        immichMedia.pending > 0 ||
        takingShared.current > 0 ||
        sharedFilesRef.current.length > 0
      )
        throw new Error(t`Wait for uploads to finish before saving`);
      if (dictation.recording)
        throw new Error(t`Stop the recording before saving`);
      if (dictation.uploads.pending > 0)
        throw new Error(
          t`Wait for the voice note to finish uploading before saving`,
        );
      if (
        !moment &&
        (dictation.uploads.failed.length > 0 ||
          dictation.recoverable.length > 0)
      )
        throw new Error(t`Retry or discard the voice note before saving`);
      const entryPayload = {
        title: title.trim() || null,
        content_delta: contentDelta,
        journal_id: journalId,
        // The version this editor opened on. The backend refuses the save with
        // 409 if the entry has moved since, so a second device's writing is
        // never silently replaced. A draft Entry nobody else can see has no
        // version worth defending, and a brand-new entry has none at all.
        ...(!overwrite && moment?.entry && serverUpdatedAt
          ? { expected_updated_at: serverUpdatedAt }
          : {}),
      };
      if (editingOthers && moment?.entry) {
        await api.updateEntry(moment.entry.id, {
          title: entryPayload.title,
          content_delta: contentDelta,
          // Required for someone else's entry, even when overwriting: then it
          // is the version the conflict reported.
          expected_updated_at:
            (overwrite ? conflictUpdatedAt.current : undefined) ??
            serverUpdatedAt ??
            null,
        });
        return api.moment(moment.id);
      }
      if (!moment && !draft.draft) {
        const body: MomentCreate = {
          entry: entryPayload,
          logged_at_utc: draftAt.utc,
          logged_timezone: draftAt.timezone,
          // The prompt this entry was written from (docs/features/prompts.md).
          ...(promptId ? { prompt_id: promptId } : {}),
        };
        return api.createMoment(body);
      }
      // A draft Moment was created to own uploaded media. Finalise through it,
      // clearing `is_draft` so the entry leaves the drafts pile and appears in
      // the Timeline.
      const targetId = moment?.id ?? draft.draft?.momentId ?? "";
      const hasEntry = Boolean(moment?.entry ?? draft.draft?.entryId);
      const body: MomentUpdate = hasEntry
        ? { entry_update: { ...entryPayload, is_draft: false } }
        : { entry_create: entryPayload };
      // A draft Moment may have been created before this new entry is saved
      // (for media or metadata). It does not know the route/recovered prompt,
      // so finalising it must include that initial link even when it was never
      // changed in this editor. Existing entries still write only a change.
      if (promptDirty || (!moment && promptId)) body.prompt_id = promptId;
      // Quick Log handoff: the note is now the opening paragraph of the body, so
      // clear it in the same request the entry is created in — atomic, and a
      // failed save leaves the note intact (docs/features/quicklog.md).
      if (seededNote && !hasEntry) body.note = null;
      return api.updateMoment(targetId, body);
    },
    onSuccess: async (savedMoment) => {
      allowNavigationRef.current = true;
      setConflict(false);
      // The writing is on the server now, so the local copy has done its job.
      // This is the ONLY place a save removes it — every failure below keeps it.
      await localDraft.remove();
      // The draft is now a real entry; cancel must not delete it.
      draft.adopt();
      sessionMediaRef.current = [];
      // The backend deletes media this save removed from the document, so undo
      // must not be able to restore a reference to a file that is now gone.
      surfaceRef.current?.clearHistory();
      queryClient.setQueryData(queryKeys.moment(savedMoment.id), savedMoment);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.allMoments }),
        queryClient.invalidateQueries({ queryKey: queryKeys.drafts }),
        queryClient.invalidateQueries({ queryKey: queryKeys.journals }),
        queryClient.invalidateQueries({ queryKey: queryKeys.insights }),
        queryClient.invalidateQueries({ queryKey: queryKeys.prompts }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.moment(savedMoment.id),
        }),
        ...(savedMoment.entry?.id
          ? [
              queryClient.invalidateQueries({
                queryKey: queryKeys.entry(savedMoment.entry.id),
              }),
            ]
          : []),
      ]);
      await goToReader(
        savedMoment.id,
        savedMoment.entry?.journal_id ?? journalId,
      );
    },
    onError: (caught) => {
      if (isConflict(caught)) {
        // Not a failure to write — a refusal to overwrite. It gets its own
        // surface, because the only useful next step is a decision.
        const body = (caught as ApiError).body as {
          last_edited_by?: UserSummary | null;
          current_updated_at?: string | null;
        } | null;
        setConflictEditor(body?.last_edited_by ?? null);
        conflictUpdatedAt.current = body?.current_updated_at ?? undefined;
        setConflict(true);
        setRefusals((count) => count + 1);
        setError("");
        return;
      }
      if (errorCode(caught) === "media_change_not_allowed") {
        setConflict(false);
        setError(
          t`Only the author can add or remove photos and recordings in this entry. Put them back, or copy your text and save it as your own entry.`,
        );
        return;
      }
      setConflict(false);
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : t`Entry could not be saved. Your text is still here; try again.`,
      );
    },
  });
  const sharedIncomplete = t`Something you shared could not be added. Share it again.`;
  const addSharedContent = async () => {
    takingShared.current++;
    try {
      const content = await takeSharedContent();
      if (!mountedRef.current) {
        returnSharedContent(content);
        return;
      }
      surfaceRef.current?.appendLines(content.ops);
      keepSharedFiles((current) => [...current, ...content.files]);
      if (content.incomplete) setError(sharedIncomplete);
    } catch {
      setError(sharedIncomplete);
    } finally {
      takingShared.current--;
    }
  };
  const attachSharedFiles = async () => {
    if (preparingShared.current) return;
    preparingShared.current = true;
    // Says itself what is missing.
    const ready = await ensureMediaDraft();
    preparingShared.current = false;
    if (!ready || !mountedRef.current) return;
    setError((current) => (current === sharedIncomplete ? current : ""));
    const files = sharedFilesRef.current;
    keepSharedFiles(() => []);
    void media.attach(files, surfaceRef.current?.appendLines([]));
  };
  const addSharedContentRef = useRef(addSharedContent);
  addSharedContentRef.current = addSharedContent;
  const attachSharedFilesRef = useRef(attachSharedFiles);
  attachSharedFilesRef.current = attachSharedFiles;

  const mutationRef = useRef(mutation);
  mutationRef.current = mutation;

  // While it is being saved, a new entry takes nothing more: what was shared
  // stays with the shell, for this editor if the save fails, else for the next.
  const canTakeShared = !moment && !mutation.isPending;
  useEffect(() => {
    if (!canTakeShared) return;
    return onSharedContent(() => void addSharedContentRef.current());
  }, [canTakeShared]);
  // Again for another journal, and after a save that was refused because files
  // were still waiting.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `journalId` may have been missing, `submittedAt` is the last save
  useEffect(() => {
    if (canTakeShared && sharedFiles.length)
      void attachSharedFilesRef.current();
  }, [canTakeShared, journalId, mutation.submittedAt, sharedFiles]);

  // The word count is document metadata, shown as a quiet line below the prose
  // (docs/features/editor.md — T5), never on the toolbar. Reading time is only
  // meaningful past a minute's worth of words, so it is dropped for short notes.
  const wordCount = editorState.wordCount;
  const readMinutes = Math.round(wordCount / 200);
  const formattedWordCount = formatNumber(wordCount);
  const wordCountText =
    plural(wordCount, {
      one: `${formattedWordCount} word`,
      other: `${formattedWordCount} words`,
    }) + (readMinutes >= 1 ? ` · ${t`${readMinutes} min read`}` : "");
  // The count and the people/tag chips share one footer unit below the prose, so
  // the count is never a stray line. The footer is absent entirely until there
  // is writing to count or a chip to show — a blank entry stays pure canvas.
  const hasChips =
    (momentForDisplay?.people?.length ?? 0) > 0 ||
    (momentForDisplay?.tags?.length ?? 0) > 0;

  // "Write from a prompt" leads the editor toolbar's insert group, but only as
  // an empty-entry affordance (docs/features/prompts.md): offered while the
  // document is still blank and withdrawn the moment the writer types, adds
  // media, or picks a prompt. `EditorToolbar` renders the button and reserves
  // its width in `toolbarFit`; this decides when it is offered at all.
  const startedEmpty = !(initialContent.ops ?? []).some((op) =>
    typeof op.insert === "string"
      ? op.insert.trim().length > 0
      : Boolean(op.insert),
  );
  const showPromptCta =
    !bannerPromptText &&
    !mutation.isPending &&
    startedEmpty &&
    wordCount === 0 &&
    inlineMediaPathSet.size === 0;

  const [dateError, setDateError] = useState("");
  /**
   * Persisting a date/time change. For an existing Moment this is an immediate
   * write — the same model the Details popover uses for metadata (DESIGN.md
   * docs/features/editor.md), so it does not mark the form dirty. For a new entry that already has
   * a draft Moment (media / details were added) the draft Moment is updated in
   * place; a new entry with no Moment yet only updates local state and the
   * eventual `createMoment` carries the value.
   */
  const dateMutation = useMutation({
    mutationFn: (next: { utc: string; timezone: string }) => {
      const targetId = moment?.id ?? draft.draft?.momentId;
      if (!targetId) throw new Error("no-moment");
      return api.updateMoment(targetId, {
        logged_at_utc: next.utc,
        logged_timezone: next.timezone,
      });
    },
    onSuccess: (updated) => {
      setDateError("");
      queryClient.setQueryData(queryKeys.moment(updated.id), updated);
      void queryClient.invalidateQueries({ queryKey: queryKeys.allMoments });
      void queryClient.invalidateQueries({ queryKey: queryKeys.journals });
      void queryClient.invalidateQueries({ queryKey: queryKeys.insights });
      void queryClient.invalidateQueries({ queryKey: queryKeys.prompts });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.moment(updated.id),
      });
    },
    onError: () => {
      setDateError(t`That date couldn’t be saved. Try again.`);
    },
  });

  const handleDateChange = useCallback(
    (next: { utc: string; timezone: string }, onSaved?: () => void) => {
      setDateError("");
      if (moment) {
        dateMutation.mutate(next, { onSuccess: onSaved });
        return;
      }
      dateChosen.current = true;
      setDraftAt(next);
      setMetaDirty(true);
      keepLocally();
      if (draft.draft?.momentId) {
        dateMutation.mutate(next, { onSuccess: onSaved });
      } else {
        onSaved?.();
      }
    },
    [moment, dateMutation, draft.draft?.momentId, keepLocally],
  );

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const currentMutation = mutationRef.current;
      if (
        !isExplicitSaveShortcut(event) ||
        currentMutation.isPending ||
        surfaceRef.current?.isComposing()
      )
        return;
      event.preventDefault();
      currentMutation.mutate(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  async function goToReader(momentId: string, savedJournalId?: string) {
    if (routeJournalId) {
      await navigate({
        to: "/journals/$journalId/$momentId",
        params: { journalId: savedJournalId ?? routeJournalId, momentId },
        search: { q },
      });
    } else {
      await navigate({
        to: "/timeline/$momentId",
        params: { momentId },
        search: { q },
      });
    }
  }

  const cancel = () => {
    // Files a reopened draft already had stay on it without saying so.
    const keptMedia = moment
      ? 0
      : sessionMediaRef.current.length -
        (reopened ? (recoveredMediaIds?.length ?? 0) : 0);
    // A recording is speech that exists nowhere else until it is attached, so
    // leaving is never silent about one. On a NEW entry its draft key is never
    // seen again, so nothing unfinished could ever be recovered: say it goes.
    // A draft reopened from Drafts keeps its key, and so its recordings.
    const unfinishedRecordings =
      (dictation.recording ? 1 : 0) +
      dictation.uploads.failed.length +
      dictation.recoverable.length;
    const discardQuestion = t(
      reopenedDraft ? CANCEL_DRAFT_CONFIRMATION : CANCEL_CONFIRMATION,
    );
    let question = keptMedia
      ? `${discardQuestion} ${plural(keptMedia, {
          one: "The file you added will stay on this moment.",
          other: "The # files you added will stay on this moment.",
        })}`
      : discardQuestion;
    if (unfinishedRecordings > 0) {
      question += ` ${
        moment || reopenedDraft
          ? t`A voice note that hasn’t been added yet stays on this device and is offered again the next time you edit this entry.`
          : t`A voice note that hasn’t been added yet will be discarded.`
      }`;
    }
    if ((losesWork || unfinishedRecordings > 0) && !window.confirm(question))
      return;
    void discardAndLeave();
  };

  /** Cancel, once confirmed. Also its retry, which does not ask again. */
  const discardAndLeave = async () => {
    // An explicit discard is one of only two things that may remove the local
    // copy. The other is a confirmed server save. A reopened draft's copy holds
    // all of its writing, so that one goes back to how it was instead — first,
    // because if it can't, nothing else may be discarded and the editor stays.
    if (reopened?.record) {
      setCancelFailed(false);
      setCancelling(true);
      try {
        await localDraft.restore(reopened.record);
      } catch {
        setCancelFailed(true);
        return;
      } finally {
        setCancelling(false);
      }
    }
    allowNavigationRef.current = true;
    if (!moment && !reopenedDraft) void dictation.discardAllUnfinished();
    const localSettled = reopened?.record
      ? Promise.resolve()
      : localDraft.discard();
    // Abort anything still uploading or importing before leaving. An
    // already-placed item is left exactly alone (`keepPlacedMedia`): the
    // Moment keeps what was actually attached, and touching its embed here
    // would mark the document dirty and revive the local draft `remove()`
    // above just discarded.
    for (const item of media.attachments)
      media.cancel(item.uploadId, { keepPlacedMedia: true });
    for (const item of immichMedia.attachments)
      immichMedia.cancel(item.uploadId, { keepPlacedMedia: true });
    // A draft created for this session is cleaned up. Media the user actually
    // attached is KEPT: the Moment survives as a media-only Moment rather than
    // silently deleting photographs someone just took.
    // A draft that was already there when this session opened is not ours.
    if (!reopened?.identity)
      void draft.discard(sessionMediaRef.current.length > 0);
    // The reader is for finished entries; a draft goes back to its list, which
    // reads the local copies as it opens.
    if (fromDrafts)
      void localSettled.then(() =>
        navigate({ to: "/drafts", search: { q: "" } }),
      );
    else if (moment) void goToReader(moment.id);
    else if (routeJournalId)
      void navigate({
        to: "/journals/$journalId",
        params: { journalId: routeJournalId },
        search: { q },
      });
    else void navigate({ to: "/timeline", search: { q } });
  };

  return (
    <div className="jv-editor" ref={editorRootRef}>
      {/* One Cancel control at every width. Two controls with the same
          accessible name — even if one is display:none — is a trap. */}
      <PageBar
        title={
          needsJournalSelector ? (
            <label
              className="jv-editor__journal jv-meta"
              htmlFor="entry-journal"
            >
              {/* Hidden on the one-pane layout to make room; the select keeps
                  its name through aria-label there. */}
              <span className="jv-editor__journal-label">
                <Trans>Journal</Trans>
              </span>
              <select
                id="entry-journal"
                aria-label={t`Journal`}
                value={journalId}
                onChange={(event) => {
                  setJournalId(event.target.value);
                  keepLocally();
                }}
                disabled={mutation.isPending}
                required
              >
                <option value="">{t`Choose a Journal`}</option>
                {activeJournals.map((journal) => (
                  <option key={journal.id} value={journal.id}>
                    {journal.title}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <SaveStatus
              saving={mutation.isPending}
              dirty={dirty}
              hasMoment={Boolean(moment)}
              isDraft={reopenedDraft}
              localStatus={localDraft.status}
            />
          )
        }
        actions={
          <>
            {/* When the journal selector owns the title slot, the save status
                moves in beside the actions — still at every width, not the
                desktop-only text it used to be. */}
            {needsJournalSelector && (
              <SaveStatus
                saving={mutation.isPending}
                dirty={dirty}
                hasMoment={Boolean(moment)}
                isDraft={reopenedDraft}
                localStatus={localDraft.status}
              />
            )}
            <Button
              variant="ghost"
              onClick={cancel}
              disabled={mutation.isPending || cancelling}
            >
              <Trans>Cancel</Trans>
            </Button>
            <Button
              variant="default"
              onClick={() => mutation.mutate(false)}
              disabled={mutation.isPending || immichMedia.preparing > 0}
            >
              {mutation.isPending ? t`Saving…` : error ? t`Retry` : t`Done`}
            </Button>
          </>
        }
      />

      {/* Above the scroll owner, so it is seen however long the entry is. */}
      {cancelFailed && (
        <Alert variant="destructive" className="jv-editor__cancel-error">
          <TriangleAlert aria-hidden="true" />
          <AlertDescription>
            <p>
              <Trans>
                Your changes couldn’t be discarded, because this browser’s
                storage couldn’t be reached. Nothing has been lost.
              </Trans>
            </p>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void discardAndLeave()}
            >
              <Trans>Try again</Trans>
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {/* Dictation: the live recording, its upload, recovery and errors. A
          non-scrolling flex sibling like PageBar, so Stop stays on screen; it
          renders nothing while there is nothing to say. */}
      <DictationBar dictation={dictation} />

      {/* A non-scrolling flex sibling of the scroll owner, like PageBar: a
          full-width band under PageBar at regular width, and (via `order` in
          editor.css) docked above the on-screen keyboard at compact, shown only
          while the writing area has focus. Not a sticky layer over the prose. */}
      <EditorToolbar
        editor={surfaceRef}
        state={editorState}
        disabled={mutation.isPending}
        // On someone else's entry only the text is yours to change: no
        // media, recordings, prompt or details (sharing plan §5.11).
        onAddMedia={editingOthers ? undefined : openMediaPicker}
        dictation={
          editingOthers
            ? undefined
            : {
                recording: dictation.recording || dictation.starting,
                onToggle: toggleDictation,
              }
        }
        onRemoveMedia={editingOthers ? undefined : removeSelectedMedia}
        onPickPrompt={
          showPromptCta && !editingOthers
            ? () => setPromptPickerOpen(true)
            : undefined
        }
        details={
          editingOthers
            ? undefined
            : {
                moment: momentForDisplay,
                ensureMomentId,
                onSaved: onDetailsSaved,
                loggedAtUtc: effectiveLoggedAtUtc,
                loggedTimezone: effectiveTimezone,
                hasImmichMedia,
              }
        }
      />

      <div className="jv-editor__scroll">
        <div className="jv-editor__column">
          <EntryHeader
            loggedAtUtc={effectiveLoggedAtUtc}
            loggedTimezone={effectiveTimezone}
            moment={momentForDisplay}
            journal={activeJournals.find((item) => item.id === journalId)}
            // Don't repeat the journal under the title when the PageBar is
            // already showing it as the selector. When there is no selector
            // (one journal, existing entry) the header stays its only home.
            showJournal={!needsJournalSelector}
            byline={
              <>
                {moment && isSharedJournal(currentJournal) && (
                  <Byline
                    author={moment.author}
                    lastEditedBy={conflictEditor ?? lastEditedBy}
                  />
                )}
                <SharedJournalNotice
                  journal={currentJournal}
                  editingAuthor={
                    editingOthers ? (moment?.author ?? null) : undefined
                  }
                />
              </>
            }
            dateControl={
              <EntryDateControl
                loggedAtUtc={effectiveLoggedAtUtc}
                loggedTimezone={effectiveTimezone}
                onChange={handleDateChange}
                busy={dateMutation.isPending}
                disabled={
                  mutation.isPending ||
                  immichMedia.preparing > 0 ||
                  editingOthers
                }
                error={dateError || undefined}
              />
            }
            title={
              <>
                <label className="sr-only" htmlFor="entry-title">
                  <Trans>Entry title</Trans>
                </label>
                <textarea
                  className="jv-editor__title jv-entry-title"
                  id="entry-title"
                  ref={titleRef}
                  rows={1}
                  value={title}
                  onChange={(event) => {
                    setTitle(event.target.value);
                    resizeTitle();
                    keepLocally();
                  }}
                  placeholder={t`Untitled`}
                  disabled={mutation.isPending}
                  maxLength={300}
                />
              </>
            }
          />

          {!editingOthers &&
            (photoSuggestion?.capturedAt || photoSuggestion?.location) && (
              <section
                className="jv-editor__photo-suggestions"
                aria-label={t`Photo metadata suggestions`}
              >
                <p className="jv-label">
                  <Trans>From your photo</Trans>
                </p>
                <p className="jv-meta">
                  <Trans>
                    Your current entry details stay as they are unless you
                    choose a suggestion.
                  </Trans>
                </p>
                <div className="jv-editor__photo-suggestion-actions">
                  {photoSuggestion.capturedAt && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={
                        dateMutation.isPending ||
                        mutation.isPending ||
                        immichMedia.preparing > 0
                      }
                      onClick={() => {
                        const capturedAt = photoSuggestion.capturedAt;
                        if (!capturedAt) return;
                        handleDateChange(capturedAt, () =>
                          setPhotoSuggestion((current) =>
                            current
                              ? { ...current, capturedAt: undefined }
                              : null,
                          ),
                        );
                      }}
                    >
                      <Trans>Use photo date:</Trans>{" "}
                      {formatDayLong(
                        photoSuggestion.capturedAt.utc,
                        photoSuggestion.capturedAt.timezone,
                      )}{" "}
                      {formatTimeOfDay(
                        photoSuggestion.capturedAt.utc,
                        photoSuggestion.capturedAt.timezone,
                      )}{" "}
                      ({photoSuggestion.capturedAt.timezone})
                    </Button>
                  )}
                  {photoSuggestion.location && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={
                        savingPhotoLocation ||
                        mutation.isPending ||
                        immichMedia.preparing > 0
                      }
                      onClick={() => void applyPhotoLocation()}
                    >
                      <Trans>Use photo location:</Trans>{" "}
                      {photoSuggestion.location.latitude.toFixed(5)},{" "}
                      {photoSuggestion.location.longitude.toFixed(5)}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={
                      dateMutation.isPending ||
                      savingPhotoLocation ||
                      mutation.isPending
                    }
                    onClick={() => {
                      setPhotoSuggestion(null);
                      setPhotoLocationError("");
                    }}
                  >
                    <Trans>Dismiss</Trans>
                  </Button>
                </div>
                {photoLocationError && (
                  <p className="jv-editor__photo-suggestion-error" role="alert">
                    {photoLocationError}
                  </p>
                )}
              </section>
            )}

          <LocalDraftStatus
            status={localDraft.status}
            omittedTransientUploads={localDraft.omittedTransientUploads}
          />

          {/* An answered prompt is named above the body in its own band
              (docs/features/prompts.md). The invitation to pick one is not here
              — it is an empty-state affordance by the writing field below. */}
          {bannerPromptText && (
            <PromptBanner
              text={bannerPromptText}
              readOnly={editingOthers}
              onRemove={() => {
                setPromptId(null);
                setPickedPromptText(undefined);
                keepLocally();
              }}
            />
          )}
          <PromptPickerDialog
            open={promptPickerOpen}
            onOpenChange={setPromptPickerOpen}
            onSelect={(prompt) => {
              setPromptId(prompt.id);
              setPickedPromptText(prompt.text);
              if (!moment && !reopenedDraft) setSeededPromptText(prompt.text);
              surfaceRef.current?.seedPromptHeading(prompt.text);
              setBodyDirty(true);
              keepLocally();
            }}
          />

          <input
            ref={fileInputRef}
            className="sr-only"
            type="file"
            accept={acceptAttribute(acceptedMedia)}
            multiple
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => {
              const files = [...(event.target.files ?? [])];
              // Reset so choosing the same file twice still fires a change.
              event.target.value = "";
              if (files.length) void media.attach(files);
            }}
          />
          {(media.error ||
            media.failed.length > 0 ||
            immichMedia.error ||
            immichMedia.failed.length > 0 ||
            failedHandoffAssets) && (
            <div className="jv-editor__upload-errors" role="alert">
              {media.error && (
                <p className="jv-editor__upload-error">{media.error}</p>
              )}
              {media.failed.map((item) => (
                <p key={item.uploadId} className="jv-editor__upload-error">
                  <span>{item.message}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => media.retry(item.uploadId)}
                  >
                    <Trans>Retry</Trans>
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => media.cancel(item.uploadId)}
                  >
                    <Trans>Remove</Trans>
                  </Button>
                </p>
              ))}
              {immichMedia.error && (
                <p className="jv-editor__upload-error">{immichMedia.error}</p>
              )}
              {failedHandoffAssets && (
                <p className="jv-editor__upload-error">
                  <span>
                    <Trans>
                      Couldn’t attach the selected Immich photos. Try again.
                    </Trans>
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={mutation.isPending || immichMedia.preparing > 0}
                    onClick={() => void runPendingHandoff(failedHandoffAssets)}
                  >
                    <Trans>Retry</Trans>
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setFailedHandoffAssets(null)}
                  >
                    <Trans>Dismiss</Trans>
                  </Button>
                </p>
              )}
              {immichMedia.failed.map((item) => (
                <p key={item.uploadId} className="jv-editor__upload-error">
                  <span>{item.message}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => immichMedia.retry(item.uploadId)}
                  >
                    <Trans>Retry</Trans>
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => immichMedia.cancel(item.uploadId)}
                  >
                    <Trans>Remove</Trans>
                  </Button>
                </p>
              ))}
            </div>
          )}
          <ImmichPickerDialog
            open={immichPickerOpen}
            onOpenChange={setImmichPickerOpen}
            connection={immichConnection}
            importMode={immichStatus.data?.import_mode ?? "link_only"}
            date={entryDateTz}
            dateTimezone={effectiveTimezone}
            defaultToDate={
              Boolean(moment) ||
              entryDateTz !== todayInTimezone(effectiveTimezone)
            }
            onPickDevice={() => fileInputRef.current?.click()}
            onPickImmich={(assets) => void attachFromImmich(assets)}
          />
          {/* Media attached to an existing Moment, shown as a distinct tray
              above the prose — not as entry content. "Add to entry" drops an
              item into the writing (and rings it there); anything left in the
              tray stays attached to the Moment and keeps showing in the reader
              gallery (docs/features/editor.md). A kind the editor cannot embed
              inline shows in the tray without the action. */}
          {trayMoment && (
            <MomentMediaGallery
              variant="tray"
              media={momentMedia}
              excludePaths={inlineMediaPathSet}
              renderItemAction={(item) => {
                // Attached media is the author's to place or delete.
                if (editingOthers) return null;
                const canAdd = canAddToEntry(item);
                const canDelete =
                  item.media_type === "audio" &&
                  !isUploadBusy(item.upload_status);
                if (!canAdd && !canDelete) return null;
                return (
                  <>
                    {canAdd && (
                      <IconButton
                        label={t`Add to entry`}
                        variant="secondary"
                        size="sm"
                        disabled={mutation.isPending}
                        onClick={() => addAttachedMediaToEntry(item)}
                      >
                        <Plus aria-hidden="true" size={15} />
                      </IconButton>
                    )}
                    {canDelete && (
                      <IconButton
                        label={t`Delete voice note`}
                        variant="secondary"
                        size="sm"
                        disabled={mutation.isPending || deletingVoiceNote}
                        onClick={() => {
                          setVoiceNoteDeleteError("");
                          setDeleteVoiceNoteId(item.id);
                        }}
                      >
                        <Trash2 aria-hidden="true" size={15} />
                      </IconButton>
                    )}
                  </>
                );
              }}
            />
          )}
          {voiceNoteDeleteError && (
            <p className="jv-editor__error" role="alert">
              {voiceNoteDeleteError}
            </p>
          )}
          <AppConfirmDialog
            open={deleteVoiceNoteId !== null}
            onOpenChange={(open) => {
              if (!open) setDeleteVoiceNoteId(null);
            }}
            title={t`Delete this voice note?`}
            description={t`This removes the recording from this moment permanently.`}
            confirmLabel={t`Delete voice note`}
            cancelLabel={t`Keep voice note`}
            destructive
            pending={deletingVoiceNote}
            onConfirm={deleteVoiceNote}
          >
            {voiceNoteDeleteError && <p role="alert">{voiceNoteDeleteError}</p>}
          </AppConfirmDialog>
          <QuillSurface
            ref={surfaceRef}
            editorId={moment?.entry?.id ?? moment?.id ?? "new-entry"}
            initialContent={initialContent}
            formats={EDITOR_FORMATS}
            onFiles={
              editingOthers
                ? undefined
                : (files, index) => void media.attach(files, index)
            }
            onUserChange={() => {
              setBodyDirty(true);
              keepLocally();
            }}
            onStateChange={setEditorState}
            onInlineMediaChange={(paths) =>
              setInlineMediaPathSet(new Set(paths))
            }
            placeholder={t`Write about this moment…`}
            readOnly={mutation.isPending}
          />
          {authorMediaChanged && (
            <p className="jv-editor__error" role="status">
              <Trans>
                Photos and recordings in this entry are the author’s to add or
                remove. Undo that change before you save.
              </Trans>
            </p>
          )}
          {conflict && (
            <SaveConflict
              onOverwrite={() => mutation.mutate(true)}
              busy={mutation.isPending}
              refusals={refusals}
              editor={conflictEditor}
              onCopy={copyWriting}
              onReload={reloadLatest}
              onSaveAsNew={
                writableJournals.length > 0
                  ? () => saveAsNew.mutate()
                  : undefined
              }
              savingAsNew={saveAsNew.isPending}
            />
          )}
          {(activeJournals.length === 0 || error) && (
            <div
              className="jv-editor__error flex items-center justify-between gap-3"
              role={error ? "alert" : "status"}
            >
              <span>
                {error || t`Create a journal first so you can save this entry.`}
              </span>
              {activeJournals.length === 0 && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    journalMutations.create.reset();
                    setCreateJournalOpen(true);
                  }}
                >
                  <Trans>Create a journal</Trans>
                </Button>
              )}
            </div>
          )}
          <JournalFormDialog
            open={createJournalOpen}
            onOpenChange={setCreateJournalOpen}
            submitting={journalMutations.create.isPending}
            failed={journalMutations.create.isError}
            onSubmit={async (values) => {
              const created = await journalMutations.create.mutateAsync(values);
              setJournalId(created.id);
              setError("");
              setCreateJournalOpen(false);
            }}
          />

          {/* Document metadata footer: the word count (docs/features/editor.md
              — T5) and the same people/tag chips the reader shows
              (docs/domain/moments.md) as one bracketed unit below the prose, so
              the count never reads as a stray line. Absent until there is
              writing to count or a chip to show. Deliberately not a live
              region. */}
          {(wordCount > 0 || hasChips) && (
            <footer className="jv-editor__foot">
              {wordCount > 0 && (
                <p className="jv-editor__wordcount jv-meta">{wordCountText}</p>
              )}
              <MomentChips moment={momentForDisplay} />
            </footer>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The save the server refused, and the only decision that resolves it.
 *
 * Deliberately not a dialog and not a countdown: the writing is on screen,
 * untouched, and stays there until the writer picks. Leaving the editor keeps
 * the local copy — the recovery prompt says the entry changed elsewhere the
 * next time it opens — so doing nothing is a safe answer too.
 *
 * There is no "see what changed": Journiv has no server-side history to show,
 * and inventing a comparison against a version we do not hold would be worse
 * than saying plainly that the two cannot be combined.
 */
function SaveConflict({
  onOverwrite,
  busy,
  refusals,
  editor,
  onCopy,
  onReload,
  onSaveAsNew,
  savingAsNew,
}: {
  onOverwrite: () => void;
  busy: boolean;
  refusals: number;
  /** Who saved in between, when the server says. */
  editor?: UserSummary | null;
  onCopy: () => void;
  onReload: () => void;
  /** Absent when there is no journal you can write in. */
  onSaveAsNew?: () => void;
  savingAsNew?: boolean;
}) {
  const { t } = useLingui();
  const me = useQuery(currentUserQuery()).data;
  const editorName = editor && editor.id !== me?.id ? personName(editor) : null;
  // It sits below the prose, often past the fold. Show it after every refused
  // save, including a second Done from further up.
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (refusals) boxRef.current?.scrollIntoView({ block: "nearest" });
  }, [refusals]);
  return (
    <div className="jv-editor__conflict" role="alert" ref={boxRef}>
      <TriangleAlert aria-hidden="true" size={17} />
      <div className="jv-editor__conflict-body">
        <p className="jv-body">
          {editorName ? (
            <Trans>
              {editorName} saved this entry while you were writing. Saving now
              replaces their version — the two are not combined.
            </Trans>
          ) : (
            <Trans>
              This entry was saved somewhere else while you were writing. Saving
              now replaces that version — the two are not combined.
            </Trans>
          )}
        </p>
        <p className="jv-meta">
          <Trans>
            Your writing is still here, and it is kept on this device if you
            leave.
          </Trans>
        </p>
      </div>
      <div className="jv-editor__conflict-actions">
        <Button variant="ghost" size="sm" onClick={onCopy}>
          <Trans>Copy my text</Trans>
        </Button>
        <Button variant="ghost" size="sm" onClick={onReload} disabled={busy}>
          <Trans>Open saved version</Trans>
        </Button>
        {onSaveAsNew && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onSaveAsNew}
            disabled={busy || savingAsNew}
          >
            {savingAsNew ? t`Saving…` : t`Save as new entry`}
          </Button>
        )}
        <Button
          variant="secondary"
          size="sm"
          onClick={onOverwrite}
          disabled={busy}
        >
          {busy ? t`Saving…` : t`Save anyway`}
        </Button>
      </div>
    </div>
  );
}

function EditorSkeleton() {
  const { t } = useLingui();
  return (
    <div className="jv-editor" role="status" aria-label={t`Loading editor`}>
      <PageBar title={<Skeleton height="0.9rem" width="6rem" />} />
      <div className="jv-editor__scroll">
        <div className="jv-editor__column">
          <div className="jv-entry-header">
            <Skeleton height="0.8rem" width="13rem" />
            <Skeleton height="2.2rem" width="68%" />
          </div>
          <Skeleton height="1.05rem" width="100%" />
        </div>
      </div>
    </div>
  );
}

function EditorLoadError({
  retry,
  draftIsSafe,
}: {
  retry: () => unknown;
  /** There is unsaved writing on this device for this entry. */
  draftIsSafe?: boolean;
}) {
  const { t } = useLingui();
  return (
    <div className="jv-pane-status">
      <StatusView
        role="alert"
        tone="danger"
        icon={<TriangleAlert size={20} />}
        title={t`The editor could not be loaded`}
        // The editor needs the server's own copy before it can offer a local
        // draft against it, so it stays closed. Saying the writing is still
        // here is the difference between a wait and a loss.
        description={
          draftIsSafe
            ? t`Your unsaved writing for this entry is still stored on this device and will be offered back once Journiv can be reached.`
            : undefined
        }
        action={
          <Button variant="secondary" onClick={() => retry()}>
            <Trans>Try again</Trans>
          </Button>
        }
      />
    </div>
  );
}

function UnsupportedEditor({
  momentId,
  routeJournalId,
  reason = "format",
}: {
  momentId: string;
  routeJournalId?: string;
  /** `permission`: the journal is shared and this entry isn't yours to edit. */
  reason?: "format" | "permission";
}) {
  const { t } = useLingui();
  const { q = "" } = useSearch({ strict: false }) as { q?: string };
  const navigate = useNavigate();
  const back = () => {
    if (routeJournalId) {
      void navigate({
        to: "/journals/$journalId/$momentId",
        params: { journalId: routeJournalId, momentId },
        search: { q },
      });
    } else {
      void navigate({
        to: "/timeline/$momentId",
        params: { momentId },
        search: { q },
      });
    }
  };

  return (
    <div className="jv-pane-status">
      <StatusView
        role="alert"
        icon={<TriangleAlert size={20} />}
        title={
          reason === "permission"
            ? t`You can read this entry but not edit it`
            : t`This entry cannot be edited here yet`
        }
        description={
          reason === "permission"
            ? t`It is in a shared journal, and your role there doesn’t let you change it.`
            : t`It contains formatting or media this prototype cannot edit without losing data, so editing and saving are disabled.`
        }
        action={
          <Button variant="secondary" onClick={back}>
            <Trans>Back without changes</Trans>
          </Button>
        }
      />
    </div>
  );
}
