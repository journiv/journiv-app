import { Trans } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { getServerUrl } from "../../platform/serverUrl";

/** Which server the sign-in and sign-up pages belong to. Only in the app: in a
 *  browser the address bar says it. */
export function ServerLine() {
  const serverUrl = getServerUrl();
  if (!serverUrl) return null;
  const server = serverUrl.replace(/^https:\/\//, "");
  return (
    <p className="jv-auth__alternate jv-caption">
      <Trans>
        Server: {server} <Link to="/connect">Change</Link>
      </Trans>
    </p>
  );
}
