import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useId, useState } from "react";
import type {
  AdminUserListResponse,
  OwnedSharedJournal,
} from "../../../api/generated/types.gen";
import { formatNumber } from "../../../app/i18n/i18n";
import { AppAdaptiveDialog } from "../../../components/journiv/AppAdaptiveDialog";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import { Checkbox } from "../../../components/ui/checkbox";
import { Field, FieldLabel } from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { Spinner } from "../../../components/ui/spinner";

export function DeleteUserDialog({
  user,
  currentUserId,
  deleting,
  failure,
  sharedJournals,
  onOpenChange,
  onConfirm,
}: {
  user: AdminUserListResponse;
  currentUserId?: string;
  deleting: boolean;
  /** Server-supplied reason the delete was refused, shown verbatim. */
  failure?: string;
  /** Journals of theirs that other people write in. The server refuses the
   *  delete until they are confirmed too. */
  sharedJournals: OwnedSharedJournal[];
  onOpenChange: (open: boolean) => void;
  onConfirm: () => Promise<void>;
}) {
  const { t } = useLingui();
  const inputId = useId();
  const [confirmation, setConfirmation] = useState("");
  const ackId = useId();
  const [deleteShared, setDeleteShared] = useState(false);
  const matches =
    confirmation.trim() === user.email &&
    (sharedJournals.length === 0 || deleteShared);
  const deletingSelf = user.id === currentUserId;

  return (
    // Not an AppConfirmDialog: the account's email must be typed back, which
    // makes this a deliberate workflow rather than a yes/no question.
    <AppAdaptiveDialog
      open
      onOpenChange={onOpenChange}
      title={t`Delete ${user.name}?`}
      description={
        deletingSelf
          ? t`Journals, entries, media, tags, mood logs, prompts, settings and writing streaks owned by this account are permanently deleted. This cannot be undone. You will be signed out.`
          : t`Journals, entries, media, tags, mood logs, prompts, settings and writing streaks owned by this account are permanently deleted. This cannot be undone.`
      }
      size="md"
      footer={
        <>
          <Button
            variant="ghost"
            disabled={deleting}
            onClick={() => onOpenChange(false)}
          >
            <Trans>Cancel</Trans>
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={!matches || deleting}
            onClick={() => void onConfirm()}
          >
            {deleting && (
              <Spinner data-icon="inline-start" aria-hidden="true" />
            )}
            {deleting ? t`Deleting…` : t`Delete user`}
          </Button>
        </>
      }
    >
      {sharedJournals.length > 0 && (
        <div className="jv-account-delete__shared" role="alert">
          <p className="jv-label">
            <Trans>{user.name} owns journals other people write in</Trans>
          </p>
          <p className="jv-caption">
            <Trans>
              Deleting this account deletes these journals, including other
              members’ entries. To keep one, {user.name} can hand it to a member
              first.
            </Trans>
          </p>
          <ul>
            {sharedJournals.map((journal) => {
              const count = journal.other_members_entry_count;
              return (
                <li className="jv-account-delete__journal" key={journal.id}>
                  <span className="jv-account-delete__journal-text">
                    <span className="jv-label jv-truncate">
                      {journal.title}
                    </span>
                    <span className="jv-caption">
                      {plural(count, {
                        one: `${formatNumber(count)} entry by other members will be deleted`,
                        other: `${formatNumber(count)} entries by other members will be deleted`,
                      })}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
          <label className="jv-account-delete__ack" htmlFor={ackId}>
            <Checkbox
              id={ackId}
              checked={deleteShared}
              onCheckedChange={(checked) => setDeleteShared(checked === true)}
            />
            <span>
              <Trans>Delete these journals anyway</Trans>
            </span>
          </label>
        </div>
      )}
      <Field>
        <FieldLabel htmlFor={inputId}>
          <Trans>
            Type <strong>{user.email}</strong> to confirm
          </Trans>
        </FieldLabel>
        <Input
          id={inputId}
          value={confirmation}
          autoComplete="off"
          onChange={(event) => setConfirmation(event.target.value)}
        />
      </Field>

      {failure && (
        <Alert variant="destructive">
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      )}
    </AppAdaptiveDialog>
  );
}
