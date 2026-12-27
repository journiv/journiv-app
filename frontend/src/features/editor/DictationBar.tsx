import { i18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Loader2, Mic, Square, TriangleAlert, X } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { formatLocale } from "../../app/i18n/i18n";
import { AppConfirmDialog } from "../../components/journiv/AppConfirmDialog";
import { WaveformBars } from "../../components/journiv/media/WaveformBars";
import { Button } from "../../components/ui/button";
import { IconButton } from "../../components/ui/icon-button";
import { formatDuration } from "./dictationFormat";
import type { StagedRecording, useDictation } from "./useDictation";
import { VoiceNoteTextRow } from "./VoiceNoteTextRow";
import { isNativeApp } from "../../platform/env";
import "./dictation.css";

export type DictationController = ReturnType<typeof useDictation>;

type Confirm =
  | { kind: "recording" }
  | { kind: "staged"; sessionId: string }
  | { kind: "failed"; uploadId: string };

/**
 * Everything dictation has to say, in one non-scrolling region under the
 * PageBar: the live recording, an upload in progress or failed, what was said as
 * text, a recording left over from an earlier session, and errors.
 *
 * It is a flex sibling of the scroll owner like PageBar and the toolbar — never
 * a sticky layer over the prose — so the Stop control is on screen however far
 * the writer has scrolled, and at the compact width it sits above the prose
 * rather than fighting the keyboard-docked formatting bar. It renders nothing
 * (and takes no space) while there is nothing to say.
 *
 * See docs/features/editor.md, Voice notes.
 */
export function DictationBar({
  dictation,
  saving = false,
}: {
  dictation: DictationController;
  saving?: boolean;
}) {
  const { t } = useLingui();
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const {
    phase,
    recording,
    starting,
    error,
    notice,
    uploads,
    recoverable,
    crashSafe,
    spokenText,
  } = dictation;

  const uploading = uploads.items.filter((item) => item.status === "uploading");
  const nothingToShow =
    !recording &&
    !starting &&
    !error &&
    !notice &&
    uploads.items.length === 0 &&
    spokenText.items.length === 0 &&
    recoverable.length === 0;

  const confirmCopy = confirm
    ? confirm.kind === "recording"
      ? {
          title: t`Discard this voice note?`,
          description: t`The audio you have recorded so far will be deleted. This can’t be undone.`,
        }
      : {
          title: t`Discard this voice note?`,
          description: t`The voice note kept on this device will be deleted, and it was never added to your journal. This can’t be undone.`,
        }
    : null;

  const onConfirm = async () => {
    if (!confirm) return;
    if (confirm.kind === "recording") await dictation.discard();
    else if (confirm.kind === "staged")
      await dictation.discardStaged(confirm.sessionId);
    else await dictation.discardFailed(confirm.uploadId);
    setConfirm(null);
  };

  return (
    <>
      {/* Announced once per change, never per tick. */}
      <p className="sr-only" role="status">
        {phase === "recording"
          ? t`Recording`
          : phase === "stopping" || phase === "uploading"
            ? t`Adding your voice note to this moment`
            : ""}
      </p>
      {!nothingToShow && (
        <section className="jv-dictation" aria-label={t`Voice note`}>
          {starting && <StartingRow onCancel={() => void dictation.stop()} />}

          {recording && (
            <RecordingRow
              dictation={dictation}
              crashSafe={crashSafe}
              onDiscard={() => setConfirm({ kind: "recording" })}
            />
          )}

          {error && (
            <p
              className="jv-dictation__row jv-dictation__row--alert"
              role="alert"
            >
              <TriangleAlert aria-hidden="true" size={16} />
              <span>{error.message}</span>
              <IconButton
                label={t`Dismiss`}
                size="sm"
                onClick={dictation.clearError}
              >
                <X aria-hidden="true" size={15} />
              </IconButton>
            </p>
          )}

          {notice && (
            <p className="jv-dictation__row" role="status">
              <span>{notice}</span>
              <IconButton
                label={t`Dismiss`}
                size="sm"
                onClick={dictation.clearNotice}
              >
                <X aria-hidden="true" size={15} />
              </IconButton>
            </p>
          )}

          {uploading.map((item) => (
            <p key={item.uploadId} className="jv-dictation__row" role="status">
              <Loader2 className="jv-spin" aria-hidden="true" size={16} />
              <span>
                <Trans>Adding voice note to this moment</Trans>
                {typeof item.progress === "number" && item.progress > 0
                  ? `… ${Math.round(item.progress * 100)}%`
                  : "…"}
              </span>
            </p>
          ))}

          {spokenText.items.map((item) => (
            <VoiceNoteTextRow
              key={item.id}
              item={item}
              spokenText={spokenText}
              disabled={saving}
            />
          ))}

          {uploads.failed.map((item) => (
            <div
              key={item.uploadId}
              className="jv-dictation__row jv-dictation__row--alert"
              role="alert"
            >
              <TriangleAlert aria-hidden="true" size={16} />
              <span>{item.message}</span>
              <span className="jv-dictation__actions">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void uploads.retry(item.uploadId)}
                >
                  <Trans>Retry</Trans>
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setConfirm({ kind: "failed", uploadId: item.uploadId })
                  }
                >
                  <Trans>Discard voice note</Trans>
                </Button>
              </span>
            </div>
          ))}

          {recoverable.map((session) => (
            <div key={session.id} className="jv-dictation__row">
              <Mic aria-hidden="true" size={16} />
              <span>{recoverPrompt(session)}</span>
              <span className="jv-dictation__actions">
                {!session.incomplete && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void dictation.recover(session.id)}
                  >
                    <Trans>Recover</Trans>
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setConfirm({ kind: "staged", sessionId: session.id })
                  }
                >
                  <Trans>Discard</Trans>
                </Button>
              </span>
            </div>
          ))}
        </section>
      )}

      {confirmCopy && (
        <AppConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setConfirm(null);
          }}
          title={confirmCopy.title}
          description={confirmCopy.description}
          confirmLabel={t`Discard voice note`}
          cancelLabel={
            confirm?.kind === "recording"
              ? t`Keep recording`
              : t`Keep voice note`
          }
          destructive
          onConfirm={onConfirm}
        />
      )}
    </>
  );
}

/**
 * A start that has not begun recording: the browser's microphone prompt may be
 * open, or staging may be opening. Nothing has been captured, so there is no
 * Stop and nothing to confirm discarding — only the start to abandon.
 */
function StartingRow({ onCancel }: { onCancel: () => void }) {
  return (
    <div className="jv-dictation__row" role="status">
      <Loader2 className="jv-spin" aria-hidden="true" size={16} />
      <span>
        <Trans>Waiting for the microphone…</Trans>
      </span>
      <span className="jv-dictation__actions">
        <Button variant="outline" size="sm" onClick={onCancel}>
          <Trans>Cancel recording</Trans>
        </Button>
      </span>
    </div>
  );
}

function RecordingRow({
  dictation,
  crashSafe,
  onDiscard,
}: {
  dictation: DictationController;
  crashSafe: boolean | null;
  onDiscard: () => void;
}) {
  const { t } = useLingui();
  // Only this row re-renders on the live tick — never the editor page.
  const live = useSyncExternalStore(
    dictation.live.subscribe,
    dictation.live.getSnapshot,
    dictation.live.getSnapshot,
  );
  const stopping = dictation.phase === "stopping";
  return (
    <div className="jv-dictation__row jv-dictation__row--recording">
      <span className="jv-dictation__dot" aria-hidden="true" />
      {/* role="timer" is not announced as it ticks. */}
      <span
        className="jv-dictation__time"
        role="timer"
        aria-label={t`Recording time`}
      >
        {formatDuration(live.elapsedMs)}
      </span>
      <WaveformBars bars={live.bars} className="jv-dictation__meter" />
      <span className="jv-dictation__actions">
        <Button
          variant="secondary"
          size="sm"
          disabled={stopping}
          onClick={() => void dictation.stop()}
        >
          <Square aria-hidden="true" size={13} />
          {stopping ? t`Stopping…` : t`Stop`}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={stopping}
          onClick={onDiscard}
        >
          <Trans>Discard</Trans>
        </Button>
      </span>
      {live.lowTime && live.remainingMs !== null && (
        <span className="jv-dictation__hint" role="status">
          {live.remainingMs > 0
            ? plural(Math.max(1, Math.ceil(live.remainingMs / 1000)), {
                one: "About # second left before this server’s upload limit.",
                other:
                  "About # seconds left before this server’s upload limit.",
              })
            : t`Reached this server’s upload limit.`}
        </span>
      )}
      {crashSafe === false && (
        <span className="jv-dictation__hint">
          {isNativeApp() ? (
            <Trans>
              This device can’t keep a safety copy while you record. Keep this
              page open until the recording is added.
            </Trans>
          ) : (
            <Trans>
              This browser can’t keep a safety copy while you record. Keep this
              page open until the recording is added.
            </Trans>
          )}
        </span>
      )}
    </div>
  );
}

function recoverPrompt(session: StagedRecording): string {
  const duration =
    session.durationMs > 0 ? formatDuration(session.durationMs) : "";
  const started = new Date(session.startedAt);
  const date = Number.isNaN(started.getTime())
    ? ""
    : started.toLocaleString(formatLocale(), {
        dateStyle: "medium",
        timeStyle: "short",
      });
  if (session.incomplete)
    return date
      ? i18n._(
          msg`The voice note from ${date} is missing part of its audio and can’t be recovered.`,
        )
      : i18n._(
          msg`This voice note is missing part of its audio and can’t be recovered.`,
        );
  if (duration && date)
    return i18n._(
      msg`Recover unfinished voice note (${duration}) from ${date}?`,
    );
  if (duration)
    return i18n._(msg`Recover unfinished voice note (${duration})?`);
  if (date) return i18n._(msg`Recover unfinished voice note from ${date}?`);
  return i18n._(msg`Recover unfinished voice note?`);
}
