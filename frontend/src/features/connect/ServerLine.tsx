import { Trans } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { buttonVariants } from "../../components/ui/button";
import { CardFooter } from "../../components/ui/card";
import { cx } from "../../lib/cx";
import { getServerUrl } from "../../platform/serverUrl";

/** Which server the sign-in and sign-up pages belong to: the `footer` of an
 *  `AuthCard`. Only in the app: in a browser the address bar says it. */
export function ServerLine() {
  const serverUrl = getServerUrl();
  if (!serverUrl) return null;
  return (
    <CardFooter className="jv-auth__footer">
      <span className="jv-auth__server">
        {serverUrl.replace(/^https:\/\//, "")}
      </span>
      <Link
        to="/connect"
        className={cx(
          buttonVariants({ variant: "link" }),
          "jv-auth__change-server",
        )}
      >
        <Trans>Change server</Trans>
      </Link>
    </CardFooter>
  );
}
