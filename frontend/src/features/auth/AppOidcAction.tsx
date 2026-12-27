import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { settleLogouts } from "../../api/auth/session";
import { ApiError } from "../../api/client/errors";
import { instanceConfigQuery } from "../../api/query/options";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { cx } from "../../lib/cx";
import {
  SignInCancelledError,
  signInWithSsoInApp,
} from "../../platform/authBridge";
import { useCompleteSignIn } from "./useCompleteSignIn";

/** Single sign-on in the mobile app: the shell opens the phone's browser and
 *  returns the finished sign-in, so this page never navigates away. */
export function AppOidcAction({
  returnTo,
  primary,
}: {
  returnTo: string;
  primary: boolean;
}) {
  const { t } = useLingui();
  const { data } = useQuery(instanceConfigQuery());
  const completeSignIn = useCompleteSignIn(returnTo);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  /** The server's codes, from app/api/v1/endpoints/oidc.py. */
  function explain(caught: unknown) {
    switch (caught instanceof ApiError ? caught.message : "") {
      case "email_not_verified":
        return t`Your identity provider hasn’t verified your email address. Verify it there, or sign in with another account.`;
      case "account_inactive":
        return t`This account is inactive. Ask your administrator to activate it, or sign in with another account.`;
      case "provisioning_denied":
        return t`This account can’t be used on this server. Ask your administrator to add it, or sign in with another account.`;
      case "invalid_state":
        return t`Signing in took too long. Try again.`;
      default:
        return t`Single sign-on wasn’t completed. Try again.`;
    }
  }

  async function signIn() {
    setPending(true);
    setError("");
    try {
      await completeSignIn(async () => {
        await settleLogouts();
        return signInWithSsoInApp(data?.oidc_origin);
      });
    } catch (caught) {
      if (!(caught instanceof SignInCancelledError)) setError(explain(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="jv-auth__form">
      <Button
        className={cx("jv-auth__action", !primary && "jv-auth__secondary")}
        variant={primary ? "default" : "outline"}
        disabled={pending}
        onClick={() => void signIn()}
      >
        {pending && <Spinner data-icon="inline-start" aria-hidden />}
        <Trans>Continue with single sign-on</Trans>
      </Button>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
