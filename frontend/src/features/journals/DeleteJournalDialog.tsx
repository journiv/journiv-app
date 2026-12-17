import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useId, useState } from "react";
import type { JournalResponse } from "../../api/generated/types.gen";
import { AppAdaptiveDialog } from "../../components/journiv/AppAdaptiveDialog";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";

/**
 * Deleting a journal cascade-deletes every entry written in it — the writing is
 * gone for good; only the parent moments survive as quick logs. The destructive
 * button stays disabled until the exact title is typed, and archiving is offered
 * first as the reversible alternative.
 */
export function DeleteJournalDialog({
  open,
  onOpenChange,
  journal,
  onConfirm,
  onArchiveInstead,
  deleting,
  failed,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  journal: JournalResponse;
  onConfirm: () => Promise<unknown>;
  onArchiveInstead: () => void;
  deleting: boolean;
  failed: boolean;
}) {
  const { t } = useLingui();
  const inputId = useId();
  const [confirmText, setConfirmText] = useState("");
  useEffect(() => {
    if (open) setConfirmText("");
  }, [open]);

  const matches = confirmText.trim() === journal.title;

  return (
    // Not an AppConfirmDialog: the title must be typed back, and archiving is
    // offered as the reversible alternative. That is a workflow, not a yes/no.
    <AppAdaptiveDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t`Delete “${journal.title}”?`}
      description={t`Every entry written in this journal is permanently removed. Photos, moods and other logged details are kept as standalone moments. This cannot be undone.`}
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={!matches || deleting}
            onClick={() => {
              void onConfirm();
            }}
          >
            {deleting ? t`Deleting…` : t`Delete journal`}
          </Button>
        </>
      }
    >
      <div className="jv-jdelete">
        <Button
          variant="secondary"
          onClick={onArchiveInstead}
          disabled={deleting}
        >
          <Trans>Archive instead</Trans>
        </Button>

        <Label htmlFor={inputId}>
          <Trans>
            Type <strong>{journal.title}</strong> to confirm
          </Trans>
        </Label>
        <Input
          id={inputId}
          value={confirmText}
          onChange={(e) => setConfirmText(e.target.value)}
          autoComplete="off"
        />

        {failed && (
          <p className="text-sm text-destructive" role="alert">
            <Trans>The journal couldn’t be deleted. Try again.</Trans>
          </p>
        )}
      </div>
    </AppAdaptiveDialog>
  );
}
