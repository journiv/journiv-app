import { i18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { CloudOff, FileClock, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { AppConfirmDialog } from "../../components/journiv/AppConfirmDialog";
import { StatusView } from "../../components/journiv/StatusView";
import { Button } from "../../components/ui/button";
import { formatDateMedium, formatTimeOfDay } from "../../lib/datetime";
import { draftPlainText } from "./draftCanonical";
import type { EditorDraftV1 } from "./draftRepository";
import { isNativeApp } from "../../platform/env";
import type { DraftStatus } from "./useLocalDraft";

/**
 * The surfaces that stand between a stored draft and the editor.
 *
 * Both are pane-level states in the `StatusView` shape the rest of the editor
 * already uses for "cannot be loaded" and "cannot be edited here" — a draft
 * decision is the same kind of thing: something to settle before writing, not a
 * banner floating over a live document.
 */

/**
 * When the draft was last written, in the reader's own timezone.
 *
 * `modifiedAt` is a local event with no timezone of its own — unlike a Moment,
 * whose date is rendered where it happened (docs/domain/moments.md) — so the viewer's
 * zone is the right one here.
 */
function writtenWhen(record: EditorDraftV1) {
  const when = new Date(record.modifiedAt);
  if (Number.isNaN(when.getTime())) return null;
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const date = formatDateMedium(record.modifiedAt);
  const time = formatTimeOfDay(record.modifiedAt, timezone);
  return i18n._(msg`${date} at ${time}`);
}

/**
 * Discarding is the one irreversible thing either surface can do — the writing
 * is gone and there is no server copy to fall back on. It always asks first.
 */
function DiscardDraftButton({ onDiscard }: { onDiscard: () => void }) {
  const { t } = useLingui();
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button variant="ghost" onClick={() => setAsking(true)}>
        <Trans>Discard draft</Trans>
      </Button>
      <AppConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t`Discard this draft?`}
        description={t`The writing kept on this device will be deleted. It was never saved to your journal.`}
        confirmLabel={t`Discard draft`}
        cancelLabel={t`Keep draft`}
        destructive
        onConfirm={() => {
          setAsking(false);
          onDiscard();
        }}
      />
    </>
  );
}

export function DraftRecoveryPrompt({
  draft,
  serverChanged,
  unresolvedMediaCount,
  isNewEntry,
  onRecover,
  onDiscard,
}: {
  draft: EditorDraftV1;
  serverChanged: boolean;
  unresolvedMediaCount: number;
  isNewEntry: boolean;
  onRecover: () => void;
  onDiscard: () => void;
}) {
  const { t } = useLingui();
  const when = writtenWhen(draft);
  const omittedUploads = draft.omittedTransientUploads ?? 0;
  return (
    <div className="jv-pane-status">
      <StatusView
        icon={<FileClock size={22} />}
        title={
          isNewEntry
            ? t`You have writing that was never saved`
            : t`You have unsaved changes to this entry`
        }
        description={
          <>
            {when
              ? t`Kept on this device on ${when}, and never saved to your journal.`
              : t`Kept on this device, and never saved to your journal.`}
            {serverChanged && (
              <span className="jv-draft-warning" role="alert">
                <TriangleAlert aria-hidden="true" size={15} />
                <Trans>
                  This entry has also changed somewhere else since then.
                  Recovering replaces that newer version — the two are not
                  combined.
                </Trans>
              </span>
            )}
            {unresolvedMediaCount > 0 && (
              <span className="jv-draft-warning" role="alert">
                <TriangleAlert aria-hidden="true" size={15} />
                {plural(unresolvedMediaCount, {
                  one: "One attachment is no longer available and will not come back.",
                  other:
                    "# attachments are no longer available and will not come back.",
                })}
              </span>
            )}
            {omittedUploads > 0 && (
              <span className="jv-draft-warning" role="alert">
                <TriangleAlert aria-hidden="true" size={15} />
                {plural(omittedUploads, {
                  one: "A file was still uploading and is not part of this draft. Attach it again after recovering.",
                  other:
                    "# files were still uploading and are not part of this draft. Attach them again after recovering.",
                })}
              </span>
            )}
          </>
        }
        action={
          <>
            <Button variant="default" onClick={onRecover}>
              <Trans>Recover</Trans>
            </Button>
            <DiscardDraftButton onDiscard={onDiscard} />
          </>
        }
      />
    </div>
  );
}

/**
 * A draft with attachments, and no way to reach the server to re-sign them.
 *
 * The editor stays closed on purpose. Opening it would mean opening a document
 * whose photos are missing — and pressing Done on that document would tell the
 * backend to delete them, because a save removes media the Delta dropped
 * (docs/features/editor.md). The writing is shown here instead, so nothing feels lost
 * while the connection is out.
 */
export function DraftMediaUnreachable({
  draft,
  onRetry,
  onDiscard,
}: {
  draft: EditorDraftV1;
  onRetry: () => void;
  onDiscard: () => void;
}) {
  const { t } = useLingui();
  const text = draftPlainText(draft.contentDelta);
  return (
    <div className="jv-pane-status">
      <StatusView
        icon={<CloudOff size={22} />}
        title={t`Your draft is safe, but its attachments need a connection`}
        description={
          <Trans>
            The writing below is stored on this device, shown here as it was
            left. Journiv cannot reach the server to restore the photos or
            recordings in it, so editing stays closed until it can — opening
            without them and saving would remove them from this entry. Try again
            once you are back online.
          </Trans>
        }
        action={
          <>
            <Button variant="default" onClick={onRetry}>
              <Trans>Try again</Trans>
            </Button>
            <DiscardDraftButton onDiscard={onDiscard} />
          </>
        }
      />
      {/* A rendering of the stored text, not an editing surface — and a sibling
          of the status rather than part of its description, because a scrollable
          region has to be a real landmark and cannot live inside a <p>. */}
      {text && (
        <section className="jv-draft-excerpt" aria-label={t`Your stored draft`}>
          <p className="jv-draft-excerpt__text">{text}</p>
        </section>
      )}
    </div>
  );
}

/**
 * The message for a local-draft state where nothing could be stored.
 *
 * Shared by the inline alert below and by the PageBar save status
 * (`SaveStatus`), so the two never drift apart. `null` for every state that did
 * manage to store a copy — those are the calm case the save status owns.
 */
export function localDraftFailureMessage(status: DraftStatus): string | null {
  switch (status) {
    case "failed":
      return i18n._(
        msg`Journiv couldn’t keep a local copy of this writing. Press Done before leaving this page.`,
      );
    case "unavailable":
      return i18n._(
        isNativeApp()
          ? msg`This device won’t keep a local copy. Press Done before leaving this page.`
          : msg`This browser won’t keep a local copy. Press Done before leaving this page.`,
      );
    case "unsupported":
      // Nothing was stored, and the line must not imply otherwise. This entry
      // holds something a draft cannot represent, and a partial copy would lose
      // it on recovery.
      return i18n._(
        msg`Journiv can’t keep a local copy of this entry — it contains something this editor cannot store safely. Press Done before leaving this page.`,
      );
    default:
      return null;
  }
}

/**
 * The in-flow draft-failure notice below the entry header.
 *
 * The healthy "saved on this device as you write" reassurance moved into the
 * PageBar save status (`SaveStatus`); this component now renders only when
 * something needs a loud, in-flow warning — a storage failure, or uploads that
 * are missing from the stored copy.
 */
export function LocalDraftStatus({
  status,
  omittedTransientUploads,
}: {
  status: DraftStatus;
  omittedTransientUploads: number;
}) {
  const failure = localDraftFailureMessage(status);

  return (
    <>
      {failure && (
        <p className="jv-caption jv-editor__notice" role="alert">
          {failure}
        </p>
      )}
      {status === "saved" && omittedTransientUploads > 0 && (
        <p className="jv-editor__error" role="alert">
          {plural(omittedTransientUploads, {
            one: "A file is still uploading and is not in the local copy. If you reload before it finishes, attach it again.",
            other:
              "# files are still uploading and are not in the local copy. If you reload before they finish, attach them again.",
          })}
        </p>
      )}
    </>
  );
}
