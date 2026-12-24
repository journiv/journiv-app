import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { formatNumber } from "../../../app/i18n/i18n";
import { UserRound } from "lucide-react";
import { useId } from "react";
import { StatusView } from "../../../components/journiv/StatusView";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "../../../components/ui/avatar";
import { Button } from "../../../components/ui/button";
import { FieldError } from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { Skeleton } from "../../../components/ui/skeleton";
import { useInvitationCount } from "../../sharing/InvitationsSection";
import { useSharingExtras } from "../../sharing/useSharingExtras";
import { useSettingsForm } from "../SettingsModal";
import { SettingsRow, SettingsSection } from "../SettingsSection";
import { TimezoneField } from "./TimezoneField";
import { useProfileForm } from "./useProfileForm";
import { resolveMediaUrl } from "../../../lib/mediaUrl";

function initials(name: string, email: string): string {
  const source = name.trim() || email.trim();
  if (!source) return "";
  const parts = source.split(/\s+/).filter(Boolean);
  const letters =
    parts.length > 1
      ? `${parts[0][0]}${parts[parts.length - 1][0]}`
      : source.slice(0, 2);
  return letters.toUpperCase();
}

function ProfileSkeleton() {
  const { t } = useLingui();
  return (
    <div
      className="jv-settings__skeleton"
      role="status"
      aria-label={t`Loading profile`}
    >
      {[0, 1, 2].map((row) => (
        <div className="jv-settings__skeleton-row" key={row}>
          <Skeleton width="30%" height="0.8rem" />
          <Skeleton height="2.5rem" />
        </div>
      ))}
    </div>
  );
}

export function ProfilePage() {
  const { t } = useLingui();
  const form = useProfileForm();
  useSettingsForm({
    dirty: form.dirty,
    pending: form.saving,
    canSave: form.canSave,
    onSave: form.save,
  });

  const nameId = useId();
  const timezoneId = useId();
  const nameErrorId = `${nameId}-error`;
  const showNameError = form.touched && form.invalid;

  if (form.status === "loading") return <ProfileSkeleton />;
  if (form.status === "error")
    return (
      <StatusView
        tone="danger"
        role="alert"
        title={t`We couldn’t load your profile`}
        description={t`Something went wrong reaching the server.`}
        action={
          <Button variant="secondary" onClick={form.retry}>
            <Trans>Try again</Trans>
          </Button>
        }
      />
    );

  return (
    <form
      className="jv-settings__body"
      onSubmit={(event) => {
        event.preventDefault();
        form.save();
      }}
    >
      <SettingsSection
        title={t`Personal information`}
        intro={t`How you appear in Journiv, and the timezone new moments are stamped with.`}
      >
        <div className="jv-settings__identity">
          <Avatar className="jv-settings__avatar" aria-hidden="true">
            {form.user?.profile_picture_url && (
              <AvatarImage
                src={resolveMediaUrl(form.user.profile_picture_url)}
                alt=""
              />
            )}
            <AvatarFallback>
              {initials(form.name, form.email) || (
                <UserRound aria-hidden="true" />
              )}
            </AvatarFallback>
          </Avatar>
          <div className="jv-settings__identity-text">
            <p className="jv-settings__identity-name jv-label jv-truncate">
              {form.name || "—"}
            </p>
            <p className="jv-settings__identity-email jv-caption jv-truncate">
              {form.email}
            </p>
          </div>
        </div>

        <SettingsRow
          label={t`Display name`}
          htmlFor={nameId}
          description={t`Shown in the sidebar and against this account.`}
        >
          <Input
            id={nameId}
            value={form.name}
            autoComplete="name"
            onChange={(event) => form.setName(event.target.value)}
            aria-invalid={showNameError}
            aria-describedby={showNameError ? nameErrorId : undefined}
          />
          {showNameError && (
            <FieldError id={nameErrorId} role="alert">
              <Trans>Enter a display name.</Trans>
            </FieldError>
          )}
        </SettingsRow>

        <SettingsRow
          label={t`Email`}
          description={t`Email can’t be changed from here.`}
        >
          <p className="jv-settings-row__readonly jv-body">{form.email}</p>
        </SettingsRow>

        <SettingsRow
          label={t`Timezone`}
          htmlFor={timezoneId}
          description={t`Used for new moments unless your device reports a different one.`}
        >
          <TimezoneField
            id={timezoneId}
            value={form.timezone}
            onChange={form.setTimezone}
            disabled={form.saving}
          />
        </SettingsRow>

        <SharedJournalsRow />
      </SettingsSection>

      {form.failed && (
        <p role="alert" className="jv-settings__alert jv-body">
          <Trans>
            Your changes couldn’t be saved. Check your connection and try again.
          </Trans>
        </p>
      )}
      {form.saved && (
        <Alert role="status">
          <AlertDescription>
            <Trans>Profile saved.</Trans>
          </AlertDescription>
        </Alert>
      )}
    </form>
  );
}

/** Where invitations to shared journals are answered, and who can find you
 *  (every user can search every active user by name or email, D12). */
function SharedJournalsRow() {
  const { t } = useLingui();
  const count = useInvitationCount();
  const shown = formatNumber(count);
  const { enabled } = useSharingExtras();
  return (
    <SettingsRow
      label={t`Shared journals`}
      description={
        enabled
          ? t`People on this server can find you by name or email to invite you to a journal.`
          : t`Inviting people to journals is turned off on this server.`
      }
    >
      <Button
        type="button"
        variant="secondary"
        nativeButton={false}
        render={<Link to="/journals" search={{ q: "" }} hash="invitations" />}
      >
        {count > 0
          ? plural(count, {
              one: `Review ${shown} invitation`,
              other: `Review ${shown} invitations`,
            })
          : t`Open journals`}
      </Button>
    </SettingsRow>
  );
}
