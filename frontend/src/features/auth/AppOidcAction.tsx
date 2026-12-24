import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { settleLogouts } from "../../api/auth/session";
import { instanceConfigQuery } from "../../api/query/options";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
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

  async function signIn() {
    setPending(true);
    setError("");
    try {
      await completeSignIn(async () => {
        await settleLogouts();
        return signInWithSsoInApp(data?.oidc_origin);
      });
    } catch (caught) {
      if (!(caught instanceof SignInCancelledError))
        setError(t`Single sign-on wasn’t completed. Try again.`);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="jv-auth__form">
      <Button
        className="jv-auth__oidc"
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
