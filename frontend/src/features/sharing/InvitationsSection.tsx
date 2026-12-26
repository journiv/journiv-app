import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { useState } from "react";
import { ApiError, isNotFound } from "../../api/client/errors";
import type {
  InvitationResponse,
  JournalColor,
} from "../../api/generated/types.gen";
import { invitationsQuery } from "../../api/query/options";
import { AppAdaptiveDialog } from "../../components/journiv/AppAdaptiveDialog";
import { JournalDot } from "../../components/journiv/JournalBadge";
import { StatusPill } from "../../components/journiv/StatusPill";
import { Button } from "../../components/ui/button";
import { formatDateMedium } from "../../lib/datetime";
import { personName } from "./permissions";
import { ROLE_DESCRIPTION, ROLE_LABEL } from "./roleCopy";
import { useSharingExtras } from "./useSharingExtras";
import { useInvitationMutations } from "./useSharingMutations";
import "./sharing.css";

/** The invitation is no longer open: cancelled, removed, or already answered. */
function isGone(caught: unknown) {
  return (
    isNotFound(caught) || (caught instanceof ApiError && caught.status === 410)
  );
}

function invitationKey(item: InvitationResponse) {
  return `${item.kind}:${item.membership_id ?? item.journal_id}`;
}

/**
 * Invitations to journals and ownership offers addressed to you, shown at the
 * top of the Journals pane. Nothing renders when there are none
 * (docs/features/sharing.md "Invitations").
 */
export function InvitationsSection() {
  const { data } = useQuery(invitationsQuery());
  const [reviewing, setReviewing] = useState<InvitationResponse | null>(null);
  const items = data ?? [];
  if (!items.length && !reviewing) return null;

  return (
    <section
      className="jv-invites"
      aria-labelledby="jv-invites-heading"
      id="invitations"
    >
      <h2 className="jv-invites__heading jv-label" id="jv-invites-heading">
        <Trans>Invitations</Trans>
      </h2>
      <ul className="jv-invites__list">
        {items.map((item) => (
          <InvitationRow
            key={invitationKey(item)}
            item={item}
            onReview={() => setReviewing(item)}
          />
        ))}
      </ul>
      {reviewing && (
        <InvitationDialog item={reviewing} onClose={() => setReviewing(null)} />
      )}
    </section>
  );
}

function InvitationRow({
  item,
  onReview,
}: {
  item: InvitationResponse;
  onReview: () => void;
}) {
  const { t } = useLingui();
  const ownerName = personName(item.owner);
  const inviterName = personName(item.invited_by);
  const byOwner = !item.invited_by || item.invited_by.id === item.owner.id;
  return (
    <li className="jv-invite">
      {/* What the dot on the phone's Journals tab is about. */}
      <span className="jv-invite__dot" aria-hidden="true" />
      <JournalDot
        journal={{
          color: (item.journal_color ?? null) as JournalColor | null,
          icon: item.journal_icon ?? null,
        }}
        size={16}
        className="jv-invite__glyph"
      />
      <span className="jv-invite__text">
        <span className="jv-invite__title jv-truncate">
          {item.journal_title}
        </span>
        <span className="jv-meta jv-truncate">
          {item.kind === "ownership" ? (
            <Trans>{ownerName} offered you ownership</Trans>
          ) : byOwner ? (
            <Trans>{ownerName} invited you</Trans>
          ) : (
            <Trans>
              {inviterName} invited you to {ownerName}’s journal
            </Trans>
          )}
        </span>
      </span>
      {item.kind === "member" && (
        <StatusPill tone="muted" label={t(ROLE_LABEL[item.role])} />
      )}
      <Button variant="secondary" onClick={onReview}>
        {item.kind === "ownership" ? t`Review offer` : t`Review`}
      </Button>
    </li>
  );
}

function InvitationDialog({
  item,
  onClose,
}: {
  item: InvitationResponse;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const { accept, decline } = useInvitationMutations();
  const extras = useSharingExtras();
  const pending = accept.isPending || decline.isPending;
  const error = accept.error ?? decline.error;
  const ownership = item.kind === "ownership";
  const journal = item.journal_title;
  const ownerName = personName(item.owner);

  async function answer(which: "accept" | "decline") {
    const mutation = which === "accept" ? accept : decline;
    // An earlier try's error is about the other answer.
    (which === "accept" ? decline : accept).reset();
    try {
      await mutation.mutateAsync(item);
      onClose();
    } catch {
      // Shown below from the mutation's error.
    }
  }

  return (
    <AppAdaptiveDialog
      open
      onOpenChange={(open) => !open && !pending && onClose()}
      title={
        ownership ? t`Become the owner of “${journal}”?` : t`Join “${journal}”?`
      }
      description={
        ownership
          ? t`${ownerName} offered you ownership on ${formatDateMedium(item.invited_at)}.`
          : t`${ownerName}’s journal. Invited on ${formatDateMedium(item.invited_at)}.`
      }
      size="md"
      footer={
        <>
          <Button
            variant="ghost"
            disabled={pending}
            onClick={() => void answer("decline")}
          >
            {decline.isPending ? t`Declining…` : t`Decline`}
          </Button>
          <Button
            variant="default"
            disabled={pending}
            onClick={() => void answer("accept")}
          >
            {accept.isPending
              ? t`Accepting…`
              : ownership
                ? t`Accept ownership`
                : t`Join journal`}
          </Button>
        </>
      }
    >
      <div className="jv-invite-terms">
        {ownership ? (
          <ul>
            <li>
              <Trans>
                You become the owner: you manage the journal, its members and
                its settings, and you can delete it.
              </Trans>
            </li>
            <li>
              {extras.usable ? (
                <Trans>{ownerName} stays in the journal as a co-owner.</Trans>
              ) : (
                <Trans>
                  {ownerName} stays in the journal and can write in it.
                </Trans>
              )}
            </li>
          </ul>
        ) : (
          <>
            <p className="jv-invite-terms__role">
              <StatusPill tone="muted" label={t(ROLE_LABEL[item.role])} />
              <span>{t(ROLE_DESCRIPTION[item.role])}</span>
            </p>
            <ul>
              <li>
                <Trans>
                  The owner and co-owners can delete and export what you
                  contribute.
                </Trans>
              </li>
              <li>
                <Trans>
                  Members see the tags, people and moods attached to moments in
                  this journal.
                </Trans>
              </li>
              <li>
                <Trans>
                  If you leave, your entries stay in the journal but you can no
                  longer see them.
                </Trans>
              </li>
            </ul>
          </>
        )}
        {error && (
          <p className="jv-invite-terms__error" role="alert">
            <TriangleAlert aria-hidden="true" size={15} />
            {isGone(error) ? (
              <Trans>
                This invitation is no longer open. It may have been cancelled.
              </Trans>
            ) : (
              <Trans>
                That didn’t work. Check your connection and try again.
              </Trans>
            )}
          </p>
        )}
      </div>
    </AppAdaptiveDialog>
  );
}

/** Number of open invitations, for the shell badge. */
export function useInvitationCount(): number {
  const { data } = useQuery({ ...invitationsQuery(), retry: false });
  return data?.length ?? 0;
}
