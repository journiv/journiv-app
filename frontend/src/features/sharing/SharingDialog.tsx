import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowRightLeft,
  Crown,
  Eye,
  LogOut,
  Pencil,
  Sparkles,
  TriangleAlert,
  UserMinus,
  UserX,
} from "lucide-react";
import { useId, useState } from "react";
import type {
  JournalResponse,
  MemberResponse,
} from "../../api/generated/types.gen";
import { currentUserQuery, journalMembersQuery } from "../../api/query/options";
import { AppAdaptiveDialog } from "../../components/journiv/AppAdaptiveDialog";
import {
  AppAdaptiveMenu,
  type AppMenuAction,
} from "../../components/journiv/AppAdaptiveMenu";
import { AppConfirmDialog } from "../../components/journiv/AppConfirmDialog";
import { StatusPill } from "../../components/journiv/StatusPill";
import { Button } from "../../components/ui/button";
import { Skeleton } from "../../components/ui/skeleton";
import { Switch } from "../../components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "../../components/ui/tabs";
import { formatDateMedium } from "../../lib/datetime";
import { ActivityLog } from "./ActivityLog";
import { AddPeople } from "./AddPeople";
import {
  type JournalRole,
  journalPermissions,
  journalRole,
  personName,
} from "./permissions";
import { ROLE_LABEL } from "./roleCopy";
import { SharingErrorText, sharingErrorCode } from "./sharingErrors";
import { useSharingExtras } from "./useSharingExtras";
import { useSharingMutations } from "./useSharingMutations";
import "./sharing.css";

type Confirm =
  | { kind: "remove"; member: MemberResponse }
  | { kind: "cancel"; member: MemberResponse }
  | { kind: "transfer"; member: MemberResponse }
  | { kind: "leave" }
  | { kind: "stop" };

type MemberRole = Exclude<JournalRole, "owner">;

/**
 * Who a journal is shared with, and every sharing control the caller's
 * `permissions` allow (docs/features/sharing.md "Sharing panel"). Opened from
 * a journal's actions menu.
 */
export function SharingDialog({
  journal,
  open,
  onOpenChange,
}: {
  journal: JournalResponse;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useLingui();
  const perms = journalPermissions(journal);
  const myRole = journalRole(journal);
  const ownerName = personName(journal.owner);
  const roleLabel = t(ROLE_LABEL[myRole]);
  const extras = useSharingExtras();
  const me = useQuery(currentUserQuery()).data;
  const members = useQuery({
    ...journalMembersQuery(journal.id),
    enabled: open,
  });
  const actions = useSharingMutations(journal.id);
  const [tab, setTab] = useState<"people" | "activity">("people");
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [actionFailed, setActionFailed] = useState<string | null>(null);
  const coEditingId = useId();

  const showActivity = extras.usable && perms.can_view_activity;
  const coOwnerChanges = extras.usable && perms.can_manage_co_owners;
  const list = members.data ?? [];
  const hasCoOwners = list.some((m) => m.role === "co_owner");

  async function run(action: () => Promise<unknown>) {
    setActionFailed(null);
    try {
      await action();
      return true;
    } catch (caught) {
      setActionFailed(sharingErrorCode(caught));
      return false;
    }
  }

  function memberActions(member: MemberResponse): AppMenuAction[] {
    const out: AppMenuAction[] = [];
    if (member.role === "owner" || member.user_id === me?.id) return out;
    const name = member.name;
    // Only the owner removes a co-owner or takes back their invitation.
    const mayEnd = member.role !== "co_owner" || myRole === "owner";
    if (member.status === "invited") {
      if (mayEnd && (perms.can_invite || perms.can_remove_members)) {
        out.push({
          kind: "command",
          id: "cancel",
          label: t`Cancel invitation`,
          icon: UserX,
          destructive: true,
          onSelect: () => setConfirm({ kind: "cancel", member }),
        });
      }
      return out;
    }
    const roles: MemberRole[] = ["co_owner", "writer", "viewer"];
    for (const role of roles) {
      if (role === member.role) continue;
      const involvesCoOwner = role === "co_owner" || member.role === "co_owner";
      if (involvesCoOwner ? !coOwnerChanges : !perms.can_change_roles) continue;
      out.push({
        kind: "command",
        id: `role-${role}`,
        label:
          role === "co_owner"
            ? t`Make co-owner`
            : role === "writer"
              ? t`Make writer`
              : t`Make viewer`,
        icon: role === "co_owner" ? Crown : role === "writer" ? Pencil : Eye,
        onSelect: () =>
          void run(() =>
            actions.changeRole.mutateAsync({
              userId: member.user_id,
              from: member.role as MemberRole,
              to: role,
            }),
          ),
      });
    }
    if (perms.can_transfer && !journal.pending_transfer) {
      out.push({
        kind: "command",
        id: "transfer",
        label: t`Make ${name} the owner…`,
        icon: ArrowRightLeft,
        separatorBefore: out.length > 0,
        onSelect: () => setConfirm({ kind: "transfer", member }),
      });
    }
    if (mayEnd && perms.can_remove_members) {
      out.push({
        kind: "command",
        id: "remove",
        label: t`Remove from journal…`,
        icon: UserMinus,
        destructive: true,
        separatorBefore: true,
        onSelect: () => setConfirm({ kind: "remove", member }),
      });
    }
    return out;
  }

  async function confirmAction() {
    if (!confirm) return;
    let ok = false;
    if (confirm.kind === "remove" || confirm.kind === "cancel") {
      ok = await run(() => actions.remove.mutateAsync(confirm.member.user_id));
    } else if (confirm.kind === "transfer") {
      ok = await run(() =>
        actions.proposeTransfer.mutateAsync(confirm.member.user_id),
      );
    } else if (confirm.kind === "leave") {
      ok = await run(() => actions.leave.mutateAsync());
      if (ok) onOpenChange(false);
    } else {
      ok = await run(() => actions.stopSharing.mutateAsync());
    }
    if (ok || confirm.kind !== "leave") setConfirm(null);
  }

  const confirmPending =
    actions.remove.isPending ||
    actions.proposeTransfer.isPending ||
    actions.leave.isPending ||
    actions.stopSharing.isPending;

  // On both tabs: "Stop sharing" is in the footer of either.
  const failure = actionFailed && confirm?.kind !== "leave" && (
    <p className="jv-share__error" role="alert">
      <TriangleAlert aria-hidden="true" size={15} />
      <SharingErrorText code={actionFailed} />
    </p>
  );

  return (
    <>
      <AppAdaptiveDialog
        open={open}
        onOpenChange={onOpenChange}
        title={t`Share “${journal.title}”`}
        description={
          myRole === "owner"
            ? t`People you add see every entry in this journal.`
            : t`${ownerName}’s journal. Your role: ${roleLabel}.`
        }
        size="lg"
        headerExtra={
          showActivity ? (
            <Tabs
              value={tab}
              onValueChange={(value) => setTab(value as "people" | "activity")}
            >
              <TabsList>
                <TabsTrigger value="people">
                  <Trans>People</Trans>
                </TabsTrigger>
                <TabsTrigger value="activity">
                  <Trans>Activity</Trans>
                </TabsTrigger>
              </TabsList>
            </Tabs>
          ) : undefined
        }
        footer={
          <>
            {perms.can_leave && (
              <Button
                variant="ghost"
                className="jv-share__footer-start"
                onClick={() => {
                  setActionFailed(null);
                  setConfirm({ kind: "leave" });
                }}
              >
                <LogOut aria-hidden="true" size={16} />
                <Trans>Leave journal</Trans>
              </Button>
            )}
            {perms.can_stop_sharing && journal.is_shared && (
              <Button
                variant="ghost"
                className="jv-share__footer-start"
                onClick={() => setConfirm({ kind: "stop" })}
              >
                <Trans>Stop sharing</Trans>
              </Button>
            )}
            <Button variant="default" onClick={() => onOpenChange(false)}>
              <Trans>Done</Trans>
            </Button>
          </>
        }
      >
        {tab === "activity" && showActivity ? (
          <div className="jv-share">
            {failure}
            <ActivityLog journalId={journal.id} />
          </div>
        ) : (
          <div className="jv-share">
            {perms.can_invite && (
              <AddPeople
                journalId={journal.id}
                members={list}
                allowCoOwner={coOwnerChanges}
                sharingEnabled={extras.enabled}
              />
            )}

            {journal.pending_transfer && (
              <div className="jv-share__notice" role="status">
                <ArrowRightLeft aria-hidden="true" size={16} />
                <span>
                  <Trans>
                    Ownership offered to{" "}
                    {personName(journal.pending_transfer.to_user)} on{" "}
                    {formatDateMedium(journal.pending_transfer.since)}. They
                    become the owner when they accept.
                  </Trans>
                </span>
                {perms.can_transfer && (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={actions.cancelTransfer.isPending}
                    onClick={() =>
                      void run(() => actions.cancelTransfer.mutateAsync())
                    }
                  >
                    <Trans>Withdraw offer</Trans>
                  </Button>
                )}
              </div>
            )}

            {extras.graceUntil &&
              extras.state === "grace" &&
              myRole === "owner" && (
                <p className="jv-share__notice" role="note">
                  <Sparkles aria-hidden="true" size={16} />
                  <span>
                    <Trans>
                      Your Journiv Plus licence has lapsed. Co-owners and the
                      activity log keep working until{" "}
                      {formatDateMedium(extras.graceUntil)}.
                    </Trans>
                  </span>
                </p>
              )}

            {extras.paused && extras.canOffer && myRole === "owner" && (
              <p className="jv-share__notice" role="note">
                <Sparkles aria-hidden="true" size={16} />
                <span>
                  {hasCoOwners ? (
                    <Trans>
                      Your Journiv Plus licence has lapsed. Co-owners act as
                      writers, and the activity log returns with Journiv Plus.
                    </Trans>
                  ) : (
                    <Trans>
                      Your Journiv Plus licence has lapsed. Co-owners and the
                      activity log return with Journiv Plus.
                    </Trans>
                  )}
                </span>
              </p>
            )}

            <section aria-labelledby={`${coEditingId}-people`}>
              <h3 className="jv-share__heading" id={`${coEditingId}-people`}>
                <Trans>People in this journal</Trans>
              </h3>
              {members.isLoading && (
                <ul className="jv-share__members" aria-busy="true">
                  {["a", "b"].map((k) => (
                    <li className="jv-member" key={k}>
                      <span className="jv-member__text">
                        <Skeleton height="0.95rem" width="40%" />
                        <Skeleton height="0.8rem" width="60%" />
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {members.isError && (
                <p className="jv-share__error" role="alert">
                  <TriangleAlert aria-hidden="true" size={15} />
                  <Trans>The member list couldn’t be loaded.</Trans>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void members.refetch()}
                  >
                    <Trans>Try again</Trans>
                  </Button>
                </p>
              )}
              {list.length > 0 && (
                <ul className="jv-share__members">
                  {list.map((member) => (
                    <MemberRow
                      key={member.user_id}
                      member={member}
                      isMe={member.user_id === me?.id}
                      actions={memberActions(member)}
                    />
                  ))}
                </ul>
              )}
            </section>

            {failure}

            <section className="jv-share__setting">
              <span className="jv-share__setting-text">
                <label className="jv-label" htmlFor={coEditingId}>
                  <Trans>Co-editing</Trans>
                </label>
                <span className="jv-caption" id={`${coEditingId}-desc`}>
                  <Trans>
                    Writers and co-owners can edit the text of entries other
                    people wrote. Only the author can add or remove photos and
                    other media. When it is off, people edit only their own
                    entries.
                  </Trans>
                </span>
              </span>
              <Switch
                id={coEditingId}
                aria-describedby={`${coEditingId}-desc`}
                checked={Boolean(journal.co_editing)}
                disabled={
                  !perms.can_manage_journal || actions.setCoEditing.isPending
                }
                onCheckedChange={(checked) =>
                  void run(() =>
                    actions.setCoEditing.mutateAsync(checked === true),
                  )
                }
              />
            </section>

            {extras.problem && myRole === "owner" && (
              <p className="jv-share__notice" role="note">
                <TriangleAlert aria-hidden="true" size={16} />
                <span>
                  {extras.problem === "plus_outdated" ? (
                    <Trans>
                      Co-owners and the activity log need a newer Journiv Plus
                      than this server runs. Ask its administrator to update it.
                    </Trans>
                  ) : (
                    <Trans>
                      Journiv can’t reach its Journiv Plus service, so co-owners
                      and the activity log are unavailable for now.
                    </Trans>
                  )}
                </span>
              </p>
            )}

            {myRole === "owner" &&
              !extras.canOffer &&
              !extras.usable &&
              !extras.problem &&
              hasCoOwners && (
                <p className="jv-share__notice" role="note">
                  <TriangleAlert aria-hidden="true" size={16} />
                  <span>
                    <Trans>Co-owners act as writers on this server.</Trans>
                  </span>
                </p>
              )}

            {myRole === "owner" && extras.offerPlus && hasCoOwners && (
              <p className="jv-share__notice" role="note">
                <Sparkles aria-hidden="true" size={16} />
                <span>
                  <Trans>
                    Co-owners act as writers here, because managing a journal
                    together needs Journiv Plus.
                  </Trans>
                </span>
              </p>
            )}

            {myRole === "owner" && extras.offerPlus && (
              <PlusExtrasUpsell
                plusInBuild={extras.plusInBuild}
                upgradeUrl={extras.upgradeUrl}
              />
            )}
          </div>
        )}
      </AppAdaptiveDialog>

      {confirm && (
        <AppConfirmDialog
          open
          onOpenChange={(next) => !next && !confirmPending && setConfirm(null)}
          {...confirmCopy(confirm, journal.title, extras.usable)}
          pending={confirmPending}
          onConfirm={confirmAction}
        >
          {/* A failed leave keeps this open, over the message behind it. */}
          {confirm.kind === "leave" && actionFailed && (
            <p className="jv-share__error" role="alert">
              <TriangleAlert aria-hidden="true" size={15} />
              <SharingErrorText code={actionFailed} />
            </p>
          )}
        </AppConfirmDialog>
      )}
    </>
  );
}

function confirmCopy(
  confirm: Confirm,
  journalTitle: string,
  coOwnersWork: boolean,
): {
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
} {
  switch (confirm.kind) {
    case "cancel": {
      const name = confirm.member.name;
      return {
        title: i18n._(msg`Cancel the invitation to ${name}?`),
        description: i18n._(
          msg`They won’t be able to join unless you invite them again.`,
        ),
        confirmLabel: i18n._(msg`Cancel invitation`),
        destructive: true,
      };
    }
    case "remove": {
      const name = confirm.member.name;
      return {
        title: i18n._(msg`Remove ${name}?`),
        description: i18n._(
          msg`They lose access to “${journalTitle}”. Their entries stay in the journal.`,
        ),
        confirmLabel: i18n._(msg`Remove`),
        destructive: true,
      };
    }
    case "transfer": {
      const name = confirm.member.name;
      return {
        title: i18n._(msg`Make ${name} the owner?`),
        description: coOwnersWork
          ? i18n._(
              msg`${name} becomes the owner when they accept. You stay in the journal as a co-owner, and can withdraw the offer until then.`,
            )
          : i18n._(
              msg`${name} becomes the owner when they accept, and you can withdraw the offer until then. You stay in the journal and can write in it, but no longer manage it.`,
            ),
        confirmLabel: i18n._(msg`Offer ownership`),
      };
    }
    case "leave":
      return {
        title: i18n._(msg`Leave “${journalTitle}”?`),
        description: i18n._(
          msg`Your entries stay in the journal, but you can no longer see them. The owner can invite you again.`,
        ),
        confirmLabel: i18n._(msg`Leave journal`),
        destructive: true,
      };
    case "stop":
      return {
        title: i18n._(msg`Stop sharing “${journalTitle}”?`),
        description: i18n._(
          msg`Everyone else loses access and open invitations are cancelled. Their entries stay in the journal.`,
        ),
        confirmLabel: i18n._(msg`Stop sharing`),
        destructive: true,
      };
  }
}

function MemberRow({
  member,
  isMe,
  actions,
}: {
  member: MemberResponse;
  isMe: boolean;
  actions: AppMenuAction[];
}) {
  const { t } = useLingui();
  const name = member.name;
  return (
    <li className="jv-member">
      <span className="jv-member__text">
        <span className="jv-member__name jv-truncate">
          {isMe ? t`${name} (you)` : name}
        </span>
        {member.email && (
          <span className="jv-meta jv-truncate">{member.email}</span>
        )}
      </span>
      {member.status === "invited" && (
        <StatusPill tone="warn" label={t`Invited`} />
      )}
      <StatusPill tone="muted" label={t(ROLE_LABEL[member.role])} />
      {actions.length > 0 ? (
        <AppAdaptiveMenu
          label={t`Actions for ${name}`}
          align="end"
          actions={actions}
        />
      ) : (
        <span className="jv-member__menu-space" aria-hidden="true" />
      )}
    </li>
  );
}

function PlusExtrasUpsell({
  plusInBuild,
  upgradeUrl,
}: {
  plusInBuild: boolean;
  upgradeUrl: string;
}) {
  return (
    <p className="jv-share__upsell jv-caption">
      <Sparkles aria-hidden="true" size={15} />
      {plusInBuild ? (
        <span>
          <Trans>
            Co-owners who help manage the journal, and a log of who joined and
            left, come with Journiv Plus.
          </Trans>{" "}
          <a href={upgradeUrl} target="_blank" rel="noreferrer">
            <Trans>Learn about Journiv Plus</Trans>
          </a>
        </span>
      ) : (
        <span>
          <Trans>
            Co-owners and the activity log are Journiv Plus features, which this
            server’s build doesn’t include.
          </Trans>
        </span>
      )}
    </p>
  );
}
