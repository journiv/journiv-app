import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { sessionStore } from "../../api/auth/session";
import { api } from "../../api/client/api";
import { ApiError } from "../../api/client/errors";
import { instanceConfigQuery } from "../../api/query/options";
import {
  isSessionUnknown,
  retryRestore,
  useBootMode,
} from "../../app/offline/offlineMode";
import { useOverlayAutoFocus } from "../../components/journiv/AppAdaptiveDialog";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button, buttonVariants } from "../../components/ui/button";
import { Field, FieldGroup, FieldLabel } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Separator } from "../../components/ui/separator";
import { Spinner } from "../../components/ui/spinner";
import { cx } from "../../lib/cx";
import { getServerUrl } from "../../platform/serverUrl";
import { ServerLine } from "../connect/ServerLine";
import { AuthCard } from "./AuthCard";
import { OidcAction } from "./oidc";
import { PasswordInput } from "./PasswordInput";
import { useCompleteSignIn } from "./useCompleteSignIn";
import "./auth.css";

function SessionEndedNotice() {
  return (
    <Alert role="status">
      <AlertDescription>
        <Trans>Your session ended. Sign in to continue.</Trans>
      </AlertDescription>
    </Alert>
  );
}

export function LoginPage() {
  const { t } = useLingui();
  const autoFocus = useOverlayAutoFocus();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const { returnTo } = useSearch({ from: "/login" });
  const completeSignIn = useCompleteSignIn(returnTo);
  const [sessionEnded] = useState(sessionStore.wasEndedByServer);
  const instanceConfig = useQuery({
    ...instanceConfigQuery(),
    staleTime: 0,
    refetchOnMount: "always",
  });

  // Someone may still be signed in when the app started without a connection.
  const navigate = useNavigate();
  const [mayBeSignedIn] = useState(isSessionUnknown);
  const restored = useBootMode() === "normal";
  useEffect(() => {
    if (mayBeSignedIn && restored)
      void navigate({ href: returnTo, replace: true });
  }, [mayBeSignedIn, navigate, restored, returnTo]);
  const [retrying, setRetrying] = useState(false);
  async function tryAgain() {
    setRetrying(true);
    if (!(await retryRestore())) await instanceConfig.refetch();
    setRetrying(false);
  }

  async function submit(form: FormData) {
    if (submitting.current) return;

    submitting.current = true;
    setError("");
    setPending(true);
    try {
      await completeSignIn(() =>
        api.login(String(form.get("email")), String(form.get("password"))),
      );
    } catch (caught) {
      const status = caught instanceof ApiError ? caught.status : null;
      setError(
        status && status >= 500
          ? t`Sign in failed because the server had a problem. Try again in a moment.`
          : status === undefined
            ? t`Sign in failed because the server couldn’t be reached. Check your connection and try again.`
            : status === 429
              ? t`Too many sign-in attempts. Wait a minute, then try again.`
              : t`Sign in failed. Check your email and password.`,
      );
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  if (instanceConfig.isLoading) {
    return (
      <AuthCard
        heading={t`Checking sign-in options`}
        busy
        lede={
          <p className="jv-auth__lede jv-auth__status" role="status">
            <Spinner aria-hidden />
            <Trans>Checking how this Journiv instance accepts sign-ins…</Trans>
          </p>
        }
        // An unreachable server can take minutes to fail.
        footer={<ServerLine />}
      />
    );
  }

  if (!instanceConfig.data) {
    const serverUrl = getServerUrl();
    return (
      <AuthCard
        heading={t`Sign in unavailable`}
        lede={
          serverUrl
            ? t`Journiv couldn’t reach ${serverUrl}. Check your connection, or that you’re on the right network or VPN.`
            : t`Journiv couldn’t check the sign-in methods available on this instance.`
        }
        footer={<ServerLine />}
      >
        <Button
          className="jv-auth__action"
          variant="default"
          disabled={retrying}
          onClick={() => void tryAgain()}
        >
          {retrying && <Spinner data-icon="inline-start" aria-hidden />}
          <Trans>Try again</Trans>
        </Button>
      </AuthCard>
    );
  }

  const { disable_signup, oidc_enabled, oidc_only } = instanceConfig.data;

  if (oidc_only) {
    return (
      <AuthCard
        heading={t`Welcome back`}
        lede={t`This Journiv instance uses single sign-on. Continue with your identity provider to access your journal.`}
        footer={<ServerLine />}
      >
        {sessionEnded && <SessionEndedNotice />}
        <OidcAction returnTo={returnTo} primary />
      </AuthCard>
    );
  }

  return (
    <AuthCard
      heading={t`Welcome back`}
      lede={t`Sign in to continue to your journal.`}
      footer={<ServerLine />}
    >
      <form className="jv-auth__form" action={submit}>
        {sessionEnded && <SessionEndedNotice />}
        <FieldGroup className="jv-auth__fields">
          <Field>
            <FieldLabel htmlFor="email">
              <Trans>Email</Trans>
            </FieldLabel>
            <Input
              id="email"
              required
              name="email"
              type="email"
              autoComplete="email"
              autoFocus={autoFocus}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="password">
              <Trans>Password</Trans>
            </FieldLabel>
            <PasswordInput
              id="password"
              required
              name="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </Field>
        </FieldGroup>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <Button
          className="jv-auth__action"
          type="submit"
          variant="default"
          disabled={pending}
        >
          {pending && <Spinner data-icon="inline-start" aria-hidden />}
          {pending ? t`Signing in…` : t`Sign in`}
        </Button>
      </form>

      {!disable_signup && (
        <Link
          className={cx(
            buttonVariants({ variant: "outline" }),
            "jv-auth__action jv-auth__secondary",
          )}
          to="/signup"
          search={{ returnTo }}
        >
          <Trans>Create an account</Trans>
        </Link>
      )}

      {oidc_enabled && (
        <>
          <div className="jv-auth__divider">
            <Separator aria-hidden="true" />
            <span className="jv-caption">
              <Trans>or</Trans>
            </span>
            <Separator aria-hidden="true" />
          </div>
          <OidcAction returnTo={returnTo} />
        </>
      )}
    </AuthCard>
  );
}
