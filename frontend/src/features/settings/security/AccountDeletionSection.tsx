import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { sessionStore, signOut } from "../../../api/auth/session";
import { api } from "../../../api/client/api";
import { ApiError, errorCode, refusalReason } from "../../../api/client/errors";
import type { OwnedSharedJournal } from "../../../api/generated/types.gen";
import { accountDeletionImpactQuery } from "../../../api/query/options";
import { formatNumber } from "../../../app/i18n/i18n";
import { STORAGE_TIMEOUT_MS, withTimeout } from "../../../lib/withTimeout";
import { useJournalLookup } from "../../../lib/useJournalLookup";
import { eraseUnsavedWriting } from "../../editor/unsavedWriting";
import { SharingDialog } from "../../sharing/SharingDialog";
import {
  AppAdaptiveDialog,
  useOverlayAutoFocus,
} from "../../../components/journiv/AppAdaptiveDialog";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import { Checkbox } from "../../../components/ui/checkbox";
import { Field, FieldLabel } from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { Spinner } from "../../../components/ui/spinner";
import { openPageAfresh } from "../../../platform/openPage";
import { SettingsSection } from "../SettingsSection";

const DELETE_CONFIRMATION = "DELETE";

/**
 * Account deletion is deliberately a typed, adaptive dialog rather than a
 * yes/no confirmation. The server has no recovery window, so the client only
 * clears its session after receiving a successful deletion response.
 */
export function AccountDeletionSection() {
  const { t } = useLingui();
  const inputId = useId();
  const shouldAutoFocus = useOverlayAutoFocus();
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [deleteShared, setDeleteShared] = useState(false);
  const [transferId, setTransferId] = useState<string | null>(null);
  const checkboxId = useId();
  // Journals you own that other people write in are deleted with you, their
  // entries included, unless you transfer them first (sharing plan §5.7.7).
  const impactQuery = useQuery({
    ...accountDeletionImpactQuery(),
    enabled: open,
    retry: false,
  });
  const impact = impactQuery.data;
  const owned = impact?.owned_shared_journals ?? [];
  const { journals } = useJournalLookup();
  const transferJournal = journals.find((j) => j.id === transferId);
  const matches =
    confirmation === DELETE_CONFIRMATION &&
    (owned.length === 0 || deleteShared);

  function close(nextOpen: boolean) {
    if (!nextOpen) {
      setConfirmation("");
      setFailure(undefined);
      setDeleteShared(false);
    }
    setOpen(nextOpen);
  }

  async function deleteAccount() {
    if (!matches || deleting) return;
    setDeleting(true);
    setFailure(undefined);
    try {
      const userId = sessionStore.getUserId();
      await api.deleteMe(owned.length > 0 && deleteShared);
      // Nobody can sign in to see or delete it any more. The account is gone
      // either way, so a failure here doesn't stop the sign-out: the next page
      // load finishes it.
      if (userId)
        await withTimeout(
          eraseUnsavedWriting(userId),
          STORAGE_TIMEOUT_MS,
        ).catch(() => {});
      await signOut();
      openPageAfresh("/login");
    } catch (caught) {
      if (errorCode(caught) === "owns_shared_journals") {
        // Someone joined a journal of yours since the dialog opened.
        setDeleteShared(false);
        void impactQuery.refetch();
        setFailure(
          t`You now own a journal other people write in. Review it below before deleting.`,
        );
        return;
      }
      // Except 401 and 404: the account may be gone because an earlier try
      // worked.
      const refused =
        caught instanceof ApiError && ![401, 404].includes(caught.status ?? 0);
      const reason = refused ? refusalReason(caught) : undefined;
      if (reason) {
        // The server refused, so nothing was deleted.
        setFailure(t`Your account wasn’t deleted. ${reason}`);
        return;
      }
      // A failed response is not proof the account survived; the backend may
      // have completed deletion before an infrastructure failure was reported.
      setFailure(
        t`We couldn’t confirm that your account was deleted. Try signing in again before retrying.`,
      );
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <SettingsSection
        title={t`Delete account`}
        intro={t`Permanently remove your account and everything stored in Journiv.`}
        footer={
          <Button
            type="button"
            variant="destructive"
            onClick={() => setOpen(true)}
          >
            <Trans>Delete account</Trans>
          </Button>
        }
      >
        <p className="jv-body text-muted-foreground">
          <Trans>
            This deletes your journals, entries, media, tags, moods, prompts,
            and settings. This action cannot be undone.
          </Trans>
        </p>
      </SettingsSection>

      <AppAdaptiveDialog
        open={open}
        onOpenChange={close}
        title={t`Delete your account?`}
        description={t`This permanently deletes your Journiv account and everything stored in it. This action cannot be undone.`}
        size="md"
        dismissible={!deleting}
        footer={
          <>
            <Button
              type="button"
              variant="ghost"
              disabled={deleting}
              onClick={() => close(false)}
            >
              <Trans>Cancel</Trans>
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={!matches || deleting}
              onClick={() => void deleteAccount()}
            >
              {deleting && (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              )}
              {deleting ? t`Deleting…` : t`Delete account`}
            </Button>
          </>
        }
      >
        {impact && impact.entries_in_others_journals > 0 && (
          <p className="jv-body text-muted-foreground">
            {plural(impact.entries_in_others_journals, {
              one: `Your ${formatNumber(impact.entries_in_others_journals)} entry in other people’s journals is deleted too.`,
              other: `Your ${formatNumber(impact.entries_in_others_journals)} entries in other people’s journals are deleted too.`,
            })}
          </p>
        )}
        {owned.length > 0 && (
          <div className="jv-account-delete__shared">
            <p className="jv-label">
              <Trans>Journals other people write in</Trans>
            </p>
            <p className="jv-caption">
              <Trans>
                These are deleted with your account, including other members’
                entries. Transfer ownership to keep them for everyone.
              </Trans>
            </p>
            <ul>
              {owned.map((journal) => (
                <OwnedJournalRow
                  key={journal.id}
                  journal={journal}
                  canTransfer={journals.some((j) => j.id === journal.id)}
                  onTransfer={() => setTransferId(journal.id)}
                />
              ))}
            </ul>
            <label className="jv-account-delete__ack" htmlFor={checkboxId}>
              <Checkbox
                id={checkboxId}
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
              Type <strong>{DELETE_CONFIRMATION}</strong> to confirm
            </Trans>
          </FieldLabel>
          <Input
            id={inputId}
            value={confirmation}
            autoComplete="off"
            autoFocus={shouldAutoFocus}
            onChange={(event) => setConfirmation(event.target.value)}
          />
        </Field>
        {failure && (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{failure}</AlertDescription>
          </Alert>
        )}
      </AppAdaptiveDialog>
      {transferJournal && (
        <SharingDialog
          open
          journal={transferJournal}
          onOpenChange={(next) => {
            if (next) return;
            setTransferId(null);
            void impactQuery.refetch();
          }}
        />
      )}
    </>
  );
}

function OwnedJournalRow({
  journal,
  canTransfer,
  onTransfer,
}: {
  journal: OwnedSharedJournal;
  canTransfer: boolean;
  onTransfer: () => void;
}) {
  const count = journal.other_members_entry_count;
  const members = journal.member_count;
  return (
    <li className="jv-account-delete__journal">
      <span className="jv-account-delete__journal-text">
        <span className="jv-label jv-truncate">{journal.title}</span>
        <span className="jv-caption">
          {plural(members, {
            one: `${formatNumber(members)} member`,
            other: `${formatNumber(members)} members`,
          })}
          {" · "}
          {plural(count, {
            one: `${formatNumber(count)} of their entries will be deleted`,
            other: `${formatNumber(count)} of their entries will be deleted`,
          })}
        </span>
      </span>
      {canTransfer && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={onTransfer}
        >
          <Trans>Transfer ownership</Trans>
        </Button>
      )}
    </li>
  );
}
