import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { TriangleAlert, UserPlus } from "lucide-react";
import { useId, useState } from "react";
import type { MemberResponse } from "../../api/generated/types.gen";
import { peopleSearchQuery } from "../../api/query/options";
import { Button } from "../../components/ui/button";
import { NativeSelect } from "../../components/ui/native-select";
import { SearchInput } from "../../components/ui/search-input";
import { ROLE_DESCRIPTION, ROLE_LABEL } from "./roleCopy";
import { SharingErrorText, sharingErrorCode } from "./sharingErrors";
import { useDebouncedValue } from "./useDebouncedValue";
import { useSharingMutations } from "./useSharingMutations";

type InviteRole = "co_owner" | "writer" | "viewer";

/**
 * "Add people": search everyone on this server by name or email, pick a role,
 * invite. People already in the journal or invited are marked, not offered.
 * Every user can find every active user this way (sharing plan D12).
 */
export function AddPeople({
  journalId,
  members,
  allowCoOwner,
  sharingEnabled,
}: {
  journalId: string;
  members: MemberResponse[];
  allowCoOwner: boolean;
  sharingEnabled: boolean;
}) {
  const { t } = useLingui();
  const roleId = useId();
  const [term, setTerm] = useState("");
  const [chosenRole, setRole] = useState<InviteRole>("writer");
  // Co-owner can stop being on offer while the panel is open.
  const role =
    chosenRole === "co_owner" && !allowCoOwner ? "writer" : chosenRole;
  const [failed, setFailed] = useState<string | null>(null);
  const [invitedNow, setInvitedNow] = useState<string | null>(null);
  const q = useDebouncedValue(term.trim(), 250);
  const search = useQuery({
    ...peopleSearchQuery(q),
    enabled: sharingEnabled && q.length >= 2,
  });
  const { invite } = useSharingMutations(journalId);
  const status = new Map(members.map((m) => [m.user_id, m.status]));
  const roles: InviteRole[] = allowCoOwner
    ? ["writer", "viewer", "co_owner"]
    : ["writer", "viewer"];

  if (!sharingEnabled) {
    return (
      <p className="jv-share__notice" role="note">
        <TriangleAlert aria-hidden="true" size={16} />
        <span>
          <Trans>
            Inviting people is turned off on this server. People already in the
            journal keep access.
          </Trans>
        </span>
      </p>
    );
  }

  async function add(userId: string, name: string) {
    setFailed(null);
    setInvitedNow(null);
    try {
      await invite.mutateAsync({ userId, role });
      setInvitedNow(name);
    } catch (caught) {
      setFailed(sharingErrorCode(caught));
    }
  }

  const results = q.length >= 2 ? (search.data ?? []) : [];

  return (
    <section className="jv-add-people" aria-label={t`Add people`}>
      <div className="jv-add-people__controls">
        <SearchInput
          label={t`Search people by name or email`}
          placeholder={t`Add people by name or email…`}
          maxLength={100}
          value={term}
          onChange={(event) => setTerm(event.target.value)}
          onClear={() => setTerm("")}
        />
        <label className="sr-only" htmlFor={roleId}>
          <Trans>Role for new people</Trans>
        </label>
        <NativeSelect
          id={roleId}
          className="w-auto"
          value={role}
          onChange={(event) => setRole(event.target.value as InviteRole)}
        >
          {roles.map((r) => (
            <option key={r} value={r}>
              {t(ROLE_LABEL[r])}
            </option>
          ))}
        </NativeSelect>
      </div>
      <p className="jv-caption">{t(ROLE_DESCRIPTION[role])}</p>

      {term.trim().length > 0 && term.trim().length < 2 && (
        <p className="jv-caption">
          <Trans>Type at least two characters.</Trans>
        </p>
      )}
      {q.length >= 2 && search.isError && (
        <p className="jv-share__error" role="alert">
          <TriangleAlert aria-hidden="true" size={15} />
          <SharingErrorText code={sharingErrorCode(search.error)} />
        </p>
      )}
      {q.length >= 2 && search.isSuccess && results.length === 0 && (
        <p className="jv-caption" role="status">
          <Trans>Nobody on this server matches “{q}”.</Trans>
        </p>
      )}
      {results.length > 0 && (
        <ul className="jv-share__members" aria-label={t`Search results`}>
          {results.map((person) => {
            const current = status.get(person.id);
            const name = person.name;
            return (
              <li className="jv-member" key={person.id}>
                <span className="jv-member__text">
                  <span className="jv-member__name jv-truncate">{name}</span>
                  <span className="jv-meta jv-truncate">{person.email}</span>
                </span>
                {current === "active" ? (
                  <span className="jv-caption">
                    <Trans>In this journal</Trans>
                  </span>
                ) : current === "invited" ? (
                  <span className="jv-caption">
                    <Trans>Invited</Trans>
                  </span>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={invite.isPending}
                    aria-label={t`Invite ${name}`}
                    onClick={() => void add(person.id, name)}
                  >
                    <UserPlus aria-hidden="true" size={15} />
                    <Trans>Invite</Trans>
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {invitedNow && (
        <p className="jv-caption" role="status">
          <Trans>Invited {invitedNow}. They join when they accept.</Trans>
        </p>
      )}
      {failed && (
        <p className="jv-share__error" role="alert">
          <TriangleAlert aria-hidden="true" size={15} />
          <SharingErrorText code={failed} />
        </p>
      )}
    </section>
  );
}
