import { Trans, useLingui } from "@lingui/react/macro";
import { TriangleAlert } from "lucide-react";
import { AppConfirmDialog } from "../../components/journiv/AppConfirmDialog";
import { Alert, AlertDescription } from "../../components/ui/alert";

/**
 * Confirms deleting one video from a Moment (docs/features/reader.md,
 * "Audio clips and videos"). Sibling of `DeleteAudioDialog`, and the same
 * shape: this component owns the wording only.
 *
 * The caller owns the mutation and closes on success, so a failed delete keeps
 * the surface up and shows `failed` rather than losing the user's place. The
 * wording says what survives — the writing and the rest of the Moment — because
 * the delete endpoint takes the media row alone, and there is no Undo.
 */
export function DeleteVideoDialog({
  open,
  title,
  onOpenChange,
  deleting,
  failed,
  onConfirm,
}: {
  open: boolean;
  title: string;
  onOpenChange: (open: boolean) => void;
  deleting: boolean;
  failed: boolean;
  onConfirm: () => void;
}) {
  const { t } = useLingui();
  return (
    <AppConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={t`The video is removed from this moment and permanently deleted. The writing and everything else logged here stay as they are. This cannot be undone.`}
      confirmLabel={deleting ? t`Deleting…` : t`Delete video`}
      cancelLabel={t`Keep video`}
      destructive
      pending={deleting}
      onConfirm={onConfirm}
    >
      {failed && (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden="true" />
          <AlertDescription>
            <Trans>
              The video couldn’t be deleted. Check your connection and try
              again.
            </Trans>
          </AlertDescription>
        </Alert>
      )}
    </AppConfirmDialog>
  );
}
