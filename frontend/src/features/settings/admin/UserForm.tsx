import { i18n, type MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useId, useMemo, useState } from "react";
import type {
  AdminUserCreate,
  AdminUserListResponse,
  AdminUserUpdate,
  UserRole,
} from "../../../api/generated/types.gen";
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
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../../components/ui/select";
import { Spinner } from "../../../components/ui/spinner";
import { SettingsSection } from "../SettingsSection";

const ROLE_ITEMS: Array<{ label: MessageDescriptor; value: UserRole }> = [
  { label: msg`User`, value: "user" },
  { label: msg`Administrator`, value: "admin" },
];

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function passwordError(password: string, required: boolean) {
  if (!password && !required) return "";
  if (!password) return i18n._(msg`Enter a temporary password.`);
  if (password.length < 8)
    return i18n._(msg`Use at least 8 characters with a letter and a number.`);
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password))
    return i18n._(msg`Use at least 8 characters with a letter and a number.`);
  return "";
}

export type UserFormValues = AdminUserCreate | AdminUserUpdate;

export function UserForm({
  user,
  saving,
  failedMessage,
  onCancel,
  onDirtyChange,
  onSubmit,
}: {
  user?: AdminUserListResponse;
  saving: boolean;
  failedMessage?: string;
  onCancel: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onSubmit: (values: UserFormValues) => Promise<void>;
}) {
  const { t } = useLingui();
  const roleItems = ROLE_ITEMS.map((item) => ({
    ...item,
    label: t(item.label),
  }));
  const editing = Boolean(user);
  const nameId = useId();
  const emailId = useId();
  const roleId = useId();
  const passwordId = useId();
  const [name, setName] = useState(user?.name ?? "");
  const [email, setEmail] = useState(user?.email ?? "");
  const [role, setRole] = useState<UserRole>(user?.role ?? "user");
  const [password, setPassword] = useState("");
  const [touched, setTouched] = useState(false);

  const trimmedName = name.trim();
  const trimmedEmail = email.trim().toLowerCase();
  const nameError = trimmedName ? "" : t`Enter a display name.`;
  const emailError = EMAIL_PATTERN.test(trimmedEmail)
    ? ""
    : t`Enter a valid email address.`;
  const canEditPassword = !user || user.login_type === "local";
  const currentPasswordError = canEditPassword
    ? passwordError(password, !editing)
    : "";
  const invalid = Boolean(nameError || emailError || currentPasswordError);

  const dirty = useMemo(() => {
    if (!user) return Boolean(name || email || password || role !== "user");
    return (
      trimmedName !== user.name ||
      trimmedEmail !== user.email.toLowerCase() ||
      role !== user.role ||
      Boolean(password)
    );
  }, [email, name, password, role, trimmedEmail, trimmedName, user]);

  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (invalid || saving) return;
    if (user) {
      // Send only what actually changed so an untouched field never routes
      // through the backend's role / email protections.
      const patch: AdminUserUpdate = {};
      if (trimmedName !== user.name) patch.name = trimmedName;
      if (trimmedEmail !== user.email.toLowerCase()) patch.email = trimmedEmail;
      if (role !== user.role) patch.role = role;
      if (password) patch.password = password;
      await onSubmit(patch);
    } else {
      await onSubmit({
        name: trimmedName,
        email: trimmedEmail,
        password,
        role,
      });
    }
  }

  return (
    <form className="jv-settings__body" noValidate onSubmit={submit}>
      <SettingsSection
        title={editing ? t`Edit user` : t`Add user`}
        titleId="user-form-title"
        intro={
          editing
            ? t`Update this account without leaving Settings.`
            : t`Create a local account that signs in with email and password.`
        }
        footer={
          <>
            <Button
              type="button"
              variant="ghost"
              disabled={saving}
              onClick={onCancel}
            >
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" variant="default" disabled={saving}>
              {saving && (
                <Spinner data-icon="inline-start" aria-hidden="true" />
              )}
              {saving ? t`Saving…` : editing ? t`Save changes` : t`Create user`}
            </Button>
          </>
        }
      >
        <FieldGroup>
          <Field data-invalid={touched && Boolean(nameError)}>
            <FieldLabel htmlFor={nameId}>
              <Trans>Display name</Trans>
            </FieldLabel>
            <Input
              id={nameId}
              value={name}
              autoComplete="name"
              autoFocus
              aria-invalid={touched && Boolean(nameError)}
              onChange={(event) => setName(event.target.value)}
            />
            {touched && <FieldError>{nameError}</FieldError>}
          </Field>

          <Field data-invalid={touched && Boolean(emailError)}>
            <FieldLabel htmlFor={emailId}>
              <Trans>Email</Trans>
            </FieldLabel>
            <Input
              id={emailId}
              type="email"
              value={email}
              autoComplete="email"
              aria-invalid={touched && Boolean(emailError)}
              onChange={(event) => setEmail(event.target.value)}
            />
            {touched && <FieldError>{emailError}</FieldError>}
          </Field>

          <Field>
            <FieldLabel htmlFor={roleId}>
              <Trans>Role</Trans>
            </FieldLabel>
            <Select
              items={roleItems}
              value={role}
              onValueChange={(value) => setRole(value as UserRole)}
            >
              <SelectTrigger id={roleId} className="jv-users-form__select">
                <SelectValue />
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false} align="start">
                <SelectGroup>
                  {roleItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <FieldDescription>
              <Trans>Administrators can manage every Journiv account.</Trans>
            </FieldDescription>
          </Field>

          {canEditPassword ? (
            <Field data-invalid={touched && Boolean(currentPasswordError)}>
              <FieldLabel htmlFor={passwordId}>
                {editing ? t`New password` : t`Temporary password`}
              </FieldLabel>
              <Input
                id={passwordId}
                type="password"
                value={password}
                autoComplete="new-password"
                aria-invalid={touched && Boolean(currentPasswordError)}
                onChange={(event) => setPassword(event.target.value)}
              />
              <FieldDescription>
                {editing
                  ? t`Leave blank to keep the existing password.`
                  : t`The user can change it later from Security.`}
              </FieldDescription>
              {touched && <FieldError>{currentPasswordError}</FieldError>}
            </Field>
          ) : (
            <Alert>
              <AlertDescription>
                <Trans>
                  This account signs in through OIDC. Password reset is not
                  available here.
                </Trans>
              </AlertDescription>
            </Alert>
          )}
        </FieldGroup>

        {failedMessage && (
          <Alert variant="destructive">
            <AlertDescription>{failedMessage}</AlertDescription>
          </Alert>
        )}
      </SettingsSection>
    </form>
  );
}
