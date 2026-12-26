import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button, buttonVariants } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Spinner } from "../../components/ui/spinner";
import { cx } from "../../lib/cx";
import { getServerUrl } from "../../platform/serverUrl";
import { AuthCard } from "../auth/AuthCard";
import {
  checkServer,
  MIN_SERVER_VERSION,
  type ConnectionSecurity,
  type ServerCheck,
} from "./checkServer";
import { connectToServer } from "./connectToServer";
import "../auth/auth.css";

type Problem = Exclude<ServerCheck, { kind: "ok" }> | { kind: "notSaved" };

function useProblemText() {
  const { t } = useLingui();
  return (problem: Problem): string => {
    switch (problem.kind) {
      case "invalidAddress":
        return t`That doesn’t look like a server address. Enter the one you use to open Journiv in a browser.`;
      case "wrongName":
        return t`Journiv is running there, but it only accepts its own address. Use the address set as DOMAIN_NAME on the server.`;
      case "tooOld":
        return problem.version
          ? t`This server runs Journiv ${problem.version}, which is too old for the app. Update it to ${MIN_SERVER_VERSION} or later, then try again.`
          : t`This server is too old for the app. Update Journiv to ${MIN_SERVER_VERSION} or later, then try again.`;
      case "notJourniv":
        return t`Something answered at that address, but it isn’t Journiv. Check the address and port.`;
      case "blocked":
        return t`Something in front of this server asks for its own sign-in, which the app can’t pass. Let the app reach Journiv directly.`;
      case "serverError":
        return t`The server answered with an error. Check that Journiv is running, then try again.`;
      case "notSaved":
        return t`The server couldn’t be saved on this device. Try again.`;
      case "unreachable":
        switch (problem.reason) {
          case "offline":
            return t`This device is offline. Connect to a network, then try again.`;
          case "dns":
            return t`No server was found with that name. Check the spelling, and that you’re on the right network or VPN.`;
          case "refused":
            return t`Nothing is listening at that address. Check the port, and that Journiv is running.`;
          case "timeout":
            return t`The server didn’t answer in time. Check that you’re on the right network or VPN.`;
          case "tls":
            return t`A secure connection couldn’t be made. The server’s certificate may be expired, or not trusted by this device.`;
          case "localNetwork":
            return t`Journiv isn’t allowed to use your local network. Allow it in iOS Settings under Privacy & Security, Local Network.`;
          default:
            return t`The server couldn’t be reached. Check the address and your connection.`;
        }
    }
  };
}

/** Asks before using a connection others can read. */
function UnencryptedStep({
  url,
  security,
  pending,
  problem,
  onConfirm,
  onBack,
}: {
  url: string;
  security: ConnectionSecurity;
  pending: boolean;
  problem: string;
  onConfirm: () => void;
  onBack: () => void;
}) {
  const { t } = useLingui();
  const [accepted, setAccepted] = useState(false);
  const overInternet = security === "publicHttp";
  return (
    <AuthCard
      heading={t`This connection isn’t encrypted`}
      lede={
        overInternet
          ? t`${url} is on the public internet and doesn’t use HTTPS. Anyone along the way can read your password and your entries.`
          : t`${url} doesn’t use HTTPS. Others on the same network could read your password and your entries.`
      }
    >
      <div className="jv-auth__form">
        {overInternet && (
          <Field orientation="horizontal">
            <Checkbox
              id="accept-unencrypted"
              checked={accepted}
              onCheckedChange={(checked) => setAccepted(checked === true)}
            />
            <FieldLabel htmlFor="accept-unencrypted">
              <Trans>
                I understand that others can read everything I send.
              </Trans>
            </FieldLabel>
          </Field>
        )}
        {problem && (
          <Alert variant="destructive">
            <AlertDescription>{problem}</AlertDescription>
          </Alert>
        )}
        <Button
          className="jv-auth__action"
          variant="default"
          disabled={pending}
          onClick={onBack}
        >
          <Trans>Use a different address</Trans>
        </Button>
        <Button
          className="jv-auth__action jv-auth__secondary"
          variant="outline"
          disabled={pending || (overInternet && !accepted)}
          onClick={onConfirm}
        >
          {pending && <Spinner data-icon="inline-start" aria-hidden />}
          <Trans>Connect anyway</Trans>
        </Button>
      </div>
    </AuthCard>
  );
}

/** The mobile app's first screen: which Journiv server to use
 *  (docs/features/mobile-app.md). */
export function ConnectPage() {
  const { t } = useLingui();
  const current = getServerUrl();
  const [address, setAddress] = useState(current ?? "");
  const [pending, setPending] = useState(false);
  // From here on the change can't be taken back.
  const [switching, setSwitching] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const [unencrypted, setUnencrypted] =
    useState<Extract<ServerCheck, { kind: "ok" }>>();
  const busy = useRef(false);
  const problemText = useProblemText();

  // Cancel leaves the page while a check may still be running.
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);

  async function run(action: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setProblem(undefined);
    try {
      await action();
    } catch {
      setProblem({ kind: "notSaved" });
    } finally {
      busy.current = false;
      setPending(false);
      setSwitching(false);
    }
  }

  const submit = () =>
    run(async () => {
      const check = await checkServer(address);
      if (left.current) return;
      if (check.kind !== "ok") setProblem(check);
      else if (check.security === "encrypted" || check.url === current) {
        setSwitching(true);
        await connectToServer(check.url);
      } else setUnencrypted(check);
    });

  const problemMessage = problem ? problemText(problem) : "";

  if (unencrypted)
    return (
      <UnencryptedStep
        url={unencrypted.url}
        security={unencrypted.security}
        pending={pending}
        problem={problemMessage}
        onConfirm={() => void run(() => connectToServer(unencrypted.url))}
        onBack={() => {
          setProblem(undefined);
          setUnencrypted(undefined);
        }}
      />
    );

  return (
    <AuthCard
      heading={t`Connect to your server`}
      lede={t`Journiv keeps your journal on a server you or someone you trust runs.`}
    >
      <form
        className="jv-auth__form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <FieldGroup className="jv-auth__fields">
          <Field data-invalid={Boolean(problem) || undefined}>
            <FieldLabel htmlFor="server-address">
              <Trans>Server address</Trans>
            </FieldLabel>
            <Input
              id="server-address"
              name="server"
              type="text"
              inputMode="url"
              autoComplete="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="go"
              placeholder="https://journal.example.com"
              value={address}
              aria-invalid={Boolean(problem) || undefined}
              aria-describedby="server-address-help"
              onChange={(event) => setAddress(event.target.value)}
            />
            <FieldDescription id="server-address-help">
              <Trans>The address you use to open Journiv in a browser.</Trans>
            </FieldDescription>
          </Field>
        </FieldGroup>
        {problemMessage && (
          <Alert variant="destructive">
            <AlertDescription>{problemMessage}</AlertDescription>
          </Alert>
        )}
        <Button
          className="jv-auth__action"
          type="submit"
          variant="default"
          disabled={pending}
        >
          {pending && <Spinner data-icon="inline-start" aria-hidden />}
          {pending ? t`Connecting…` : t`Connect`}
        </Button>
        {current && !switching && (
          <Link
            to="/login"
            search={{ returnTo: "/timeline" }}
            className={cx(
              buttonVariants({ variant: "ghost" }),
              "jv-auth__action",
            )}
          >
            <Trans>Cancel</Trans>
          </Link>
        )}
      </form>
    </AuthCard>
  );
}
