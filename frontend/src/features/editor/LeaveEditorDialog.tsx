import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useRef } from "react";
import { AppConfirmDialog } from "../../components/journiv/AppConfirmDialog";
import type { KeepResult } from "./useLocalDraft";

/**
 * Leaving the editor with writing that is not in the journal yet
 * (docs/features/editor.md, "Leaving").
 *
 * The same question for Cancel, a link, Back and Android's Back button, because
 * the person means the same thing by all of them. Closing it any other way
 * keeps them writing. "Keep draft" is offered only when this device really
 * holds the writing.
 */
export function LeaveEditorDialog({
  keep,
  dirty,
  reopenedDraft,
  recordings,
  waitingFiles,
  keptMedia,
  onStay,
  onKeep,
  onDiscard,
}: {
  /** What the local copy holds, or null while nothing is being asked. */
  keep: KeepResult | null;
  /** Whether anything but a recording would be lost. */
  dirty: boolean;
  /** A draft from Drafts: discarding drops this session's changes only. */
  reopenedDraft: boolean;
  /** Voice notes not added yet, and what discarding does to them. */
  recordings: "none" | "stay" | "go";
  /** Files shared from another app that are not uploaded yet: a draft on this
   *  device can't hold them. */
  waitingFiles: number;
  /** Files added this session, which stay on their moment. */
  keptMedia: number;
  onStay: () => void;
  onKeep: () => void;
  onDiscard: () => void;
}) {
  const { t } = useLingui();
  // The wording holds still while the dialog animates out.
  const shown = useRef<KeepResult>("nothing");
  if (keep) shown.current = keep;
  const canKeep = shown.current === "kept";
  const onlyRecordings = !dirty;

  const sentences: string[] = [];
  if (!onlyRecordings) {
    if (reopenedDraft)
      sentences.push(
        canKeep
          ? t`Keep the changes you just made, or discard them. The draft itself stays in Drafts.`
          : t`The changes you just made will be discarded. The draft itself stays in Drafts.`,
      );
    else if (canKeep)
      sentences.push(
        t`This writing isn’t in your journal yet. Keep it as a draft on this device, or discard it.`,
      );
    else if (shown.current === "failed")
      sentences.push(
        t`This writing isn’t in your journal yet, and this device couldn’t keep a copy. If you leave now, it is lost.`,
      );
    else sentences.push(t`What you added isn’t in your journal yet.`);
  }
  if (waitingFiles > 0)
    sentences.push(
      plural(waitingFiles, {
        one: "The file you shared hasn’t been added yet and is lost if you leave.",
        other:
          "The # files you shared haven’t been added yet and are lost if you leave.",
      }),
    );
  if (recordings === "stay")
    sentences.push(
      t`A voice note that hasn’t been added yet stays on this device and is offered again the next time you edit this entry.`,
    );
  if (recordings === "go")
    sentences.push(
      canKeep
        ? t`If you discard, a voice note that hasn’t been added yet is discarded too.`
        : t`A voice note that hasn’t been added yet will be discarded.`,
    );
  if (keptMedia > 0)
    sentences.push(
      plural(keptMedia, {
        one: "The file you added will stay on this moment.",
        other: "The # files you added will stay on this moment.",
      }),
    );

  const nothingLost = onlyRecordings && recordings === "stay";
  const discardLabel = nothingLost ? t`Leave` : t`Discard`;

  return (
    <AppConfirmDialog
      open={keep !== null}
      onOpenChange={(open) => {
        if (!open) onStay();
      }}
      title={t`Leave without saving?`}
      description={sentences.join(" ")}
      cancelLabel={t`Keep editing`}
      {...(canKeep && !onlyRecordings
        ? {
            confirmLabel: t`Keep draft`,
            onConfirm: onKeep,
            alternative: {
              label: t`Discard`,
              destructive: true,
              onSelect: onDiscard,
            },
          }
        : {
            confirmLabel: discardLabel,
            destructive: !nothingLost,
            onConfirm: onDiscard,
          })}
    />
  );
}
