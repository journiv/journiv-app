import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import {
  currentUserQuery,
  instanceConfigQuery,
} from "../../../api/query/options";
import { StatusView } from "../../../components/journiv/StatusView";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { Skeleton } from "../../../components/ui/skeleton";
import { useSettingsForm } from "../SettingsModal";
import { SettingsSection } from "../SettingsSection";
import { AccountDeletionSection } from "./AccountDeletionSection";
import { AppLockSection } from "./AppLockSection";
import { SignOutDevicesSection } from "./SignOutDevicesSection";
import { usePasswordForm } from "./usePasswordForm";

function SecuritySkeleton() {
  const { t } = useLingui();
  return (
    <div
      className="jv-settings__skeleton"
      role="status"
      aria-label={t`Loading security settings`}
    >
      {[0, 1, 2].map((row) => (
        <div className="jv-settings__skeleton-row" key={row}>
          <Skeleton width="35%" height="0.8rem" />
          <Skeleton height="2.5rem" />
        </div>
      ))}
    </div>
  );
}

function PasswordForm({ email }: { email: string }) {
  const { t } = useLingui();
  const form = usePasswordForm();
  useSettingsForm({
    dirty: form.dirty,
    pending: form.submitting,
    canSave: form.canSubmit,
    onSave: form.submit,
    label: t`Change password`,
    pendingLabel: t`Changing…`,
  });

  const currentId = useId();
  const nextId = useId();
  const confirmId = useId();
  const ruleId = useId();

  const fieldError = (id: string, issue: string | null) =>
    form.touched && issue ? (
      <FieldError id={`${id}-error`} role="alert">
        {issue}
      </FieldError>
    ) : null;

  return (
    <form
      className="jv-settings__body"
      onSubmit={(event) => {
        event.preventDefault();
        form.submit();
      }}
    >
      <AppLockSection />
      <SettingsSection
        title={t`Password`}
        intro={t`Change the password you use to sign in to Journiv.`}
      >
        {form.succeeded && (
          <Alert role="status">
            <AlertDescription>
              <Trans>Your password has been changed.</Trans>
            </AlertDescription>
          </Alert>
        )}

        {/* Helps password managers attach the new credential to this account. */}
        <input
          type="text"
          name="username"
          autoComplete="username"
          value={email}
          readOnly
          tabIndex={-1}
          aria-hidden="true"
          className="sr-only"
        />

        <FieldGroup className="jv-settings-form">
          <Field data-invalid={form.touched && Boolean(form.issues.current)}>
            <FieldLabel htmlFor={currentId}>
              <Trans>Current password</Trans>
            </FieldLabel>
            <Input
              id={currentId}
              type="password"
              name="current-password"
              autoComplete="current-password"
              value={form.fields.current}
              onChange={(event) => form.set("current", event.target.value)}
              aria-invalid={form.touched && Boolean(form.issues.current)}
              aria-describedby={
                form.touched && form.issues.current
                  ? `${currentId}-error`
                  : undefined
              }
            />
            {fieldError(currentId, form.issues.current)}
          </Field>

          <Field data-invalid={form.touched && Boolean(form.issues.next)}>
            <FieldLabel htmlFor={nextId}>
              <Trans>New password</Trans>
            </FieldLabel>
            <Input
              id={nextId}
              type="password"
              name="new-password"
              autoComplete="new-password"
              value={form.fields.next}
              onChange={(event) => form.set("next", event.target.value)}
              aria-invalid={form.touched && Boolean(form.issues.next)}
              aria-describedby={
                form.touched && form.issues.next ? `${nextId}-error` : ruleId
              }
            />
            <FieldDescription id={ruleId}>
              <Trans>
                At least 8 characters, including a letter and a number.
              </Trans>
            </FieldDescription>
            {fieldError(nextId, form.issues.next)}
          </Field>

          <Field data-invalid={form.touched && Boolean(form.issues.confirm)}>
            <FieldLabel htmlFor={confirmId}>
              <Trans>Confirm new password</Trans>
            </FieldLabel>
            <Input
              id={confirmId}
              type="password"
              name="confirm-password"
              autoComplete="new-password"
              value={form.fields.confirm}
              onChange={(event) => form.set("confirm", event.target.value)}
              aria-invalid={form.touched && Boolean(form.issues.confirm)}
              aria-describedby={
                form.touched && form.issues.confirm
                  ? `${confirmId}-error`
                  : undefined
              }
            />
            {fieldError(confirmId, form.issues.confirm)}
          </Field>
        </FieldGroup>

        {form.failed && (
          <p role="alert" className="jv-settings__alert jv-body">
            <Trans>
              Your password couldn’t be changed. Check your current password and
              try again.
            </Trans>
          </p>
        )}
      </SettingsSection>

      <SignOutDevicesSection />
      <AccountDeletionSection />
    </form>
  );
}

function OidcNotice({ ssoEnabled }: { ssoEnabled: boolean }) {
  const { t } = useLingui();
  return (
    <div className="jv-settings__body">
      <AppLockSection />
      <SettingsSection title={t`Password`}>
        <Alert>
          <AlertDescription>
            {ssoEnabled
              ? t`You sign in to Journiv through your identity provider. Manage your password with that provider.`
              : t`This account signs in through an external identity provider, so there is no Journiv password to change.`}
          </AlertDescription>
        </Alert>
      </SettingsSection>
      <SignOutDevicesSection />
      <AccountDeletionSection />
    </div>
  );
}

export function SecurityPage() {
  const { t } = useLingui();
  const user = useQuery(currentUserQuery());
  const instance = useQuery(instanceConfigQuery());

  if (user.isLoading) return <SecuritySkeleton />;
  if (user.isError || !user.data)
    return (
      <div className="jv-settings__body">
        {/* It works without the server. */}
        <AppLockSection />
        <StatusView
          tone="danger"
          role="alert"
          title={t`We couldn’t load your security settings`}
          description={t`Something went wrong reaching the server.`}
          action={
            <Button variant="secondary" onClick={() => user.refetch()}>
              <Trans>Try again</Trans>
            </Button>
          }
        />
      </div>
    );

  if (user.data.is_oidc_user)
    return <OidcNotice ssoEnabled={instance.data?.oidc_enabled ?? true} />;

  return <PasswordForm email={user.data.email} />;
}
