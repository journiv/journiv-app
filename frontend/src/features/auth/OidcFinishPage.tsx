import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { sessionStore, userIdFromAuthResponse } from "../../api/auth/session";
import { api } from "../../api/client/api";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { buttonVariants } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { cx } from "../../lib/cx";
import { AuthCard } from "./AuthCard";
import { oidcReturnToStore } from "./oidc";
import "./auth.css";

const completionError = msg`We couldn’t complete single sign-on. The link may have expired or already been used.`;

export function OidcFinishPage() {
  const { t } = useLingui();
  const { ticket } = useSearch({ from: "/oidc-finish" });
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const started = useRef(false);
  const [error, setError] = useState(ticket ? "" : t(completionError));
  const returnTo = oidcReturnToStore.read();

  useEffect(() => {
    if (!ticket || started.current) return;
    // The ticket is single-use. This ref is load-bearing under React StrictMode,
    // whose development effect replay must never send a second exchange.
    started.current = true;
    void api
      .oidcExchange(ticket)
      .then(async (tokens) => {
        queryClient.clear();
        sessionStore.adopt({
          accessToken: tokens.access_token,
          userId: userIdFromAuthResponse(tokens.user),
        });
        oidcReturnToStore.clear();
        await navigate({ href: returnTo, replace: true });
      })
      .catch(() => setError(t(completionError)));
  }, [navigate, queryClient, returnTo, ticket, t]);

  if (error) {
    return (
      <AuthCard
        heading={t`Sign in wasn’t completed`}
        lede={t`Return to sign in to start a new, secure connection with your identity provider.`}
      >
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
        <Link
          className={cx(
            buttonVariants({ variant: "default" }),
            "jv-auth__action",
          )}
          to="/login"
          search={{ returnTo }}
        >
          <Trans>Return to sign in</Trans>
        </Link>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      heading={t`Completing sign in`}
      busy
      lede={
        <p className="jv-auth__lede jv-auth__status" role="status">
          <Spinner aria-hidden />
          <Trans>Establishing your Journiv session…</Trans>
        </p>
      }
    />
  );
}
