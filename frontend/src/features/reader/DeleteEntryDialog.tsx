import { Trans, useLingui } from "@lingui/react/macro";
import { TriangleAlert } from "lucide-react";
import { AppConfirmDialog } from "../../components/journiv/AppConfirmDialog";
import { Alert, AlertDescription } from "../../components/ui/alert";

export function DeleteEntryDialog({
  open,
  onOpenChange,
  entryTitle,
  deleting,
  failed,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entryTitle?: string | null;
  deleting: boolean;
  failed: boolean;
  onConfirm: () => void;
}) {
  const { t } = useLingui();
  return (
    <AppConfirmDialog
      open={open}
      onOpenChange={(next) => {
        // Never strand the user mid-delete with the surface gone.
        if (deleting) return;
        onOpenChange(next);
      }}
      title={entryTitle ? t`Delete “${entryTitle}”?` : t`Delete entry?`}
      description={t`The writing in this entry will be permanently removed. Photos, moods, tags, people and other logged details will stay with this moment. If no other details remain, the moment will be removed from the Timeline. This cannot be undone.`}
      confirmLabel={deleting ? t`Deleting…` : t`Delete entry`}
      destructive
      pending={deleting}
      onConfirm={onConfirm}
    >
      {failed && (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden="true" />
          <AlertDescription>
            <Trans>
              The entry couldn’t be deleted. Check your connection and try
              again.
            </Trans>
          </AlertDescription>
        </Alert>
      )}
    </AppConfirmDialog>
  );
}
