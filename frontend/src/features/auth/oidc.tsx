import { Trans } from "@lingui/react/macro";
import { apiBaseUrl } from "../../api/client/baseUrl";
import { buttonVariants } from "../../components/ui/button";
import { cx } from "../../lib/cx";
import { isNativeApp } from "../../platform/env";
import { AppOidcAction } from "./AppOidcAction";
import { safeReturnTo } from "./returnTo";

const returnToKey = "journiv.auth.oidc-return-to.v1";

export const oidcReturnToStore = {
  read: () => {
    try {
      return safeReturnTo(sessionStorage.getItem(returnToKey));
    } catch {
      return safeReturnTo(undefined);
    }
  },
  write: (returnTo: string) => {
    sessionStorage.setItem(returnToKey, safeReturnTo(returnTo));
  },
  clear: () => {
    sessionStorage.removeItem(returnToKey);
  },
};

export function oidcLoginHref() {
  return `${apiBaseUrl().replace(/\/$/, "")}/api/v1/auth/oidc/login`;
}

export function oidcLogoutHref() {
  return `${apiBaseUrl().replace(/\/$/, "")}/api/v1/auth/oidc/logout`;
}

export function startOidcLogout(
  navigate: (href: string) => void = (href) => window.location.assign(href),
) {
  // The provider's sign-out is a page of its own, which would replace the app.
  if (isNativeApp()) return;
  navigate(oidcLogoutHref());
}

export function OidcAction({
  returnTo,
  primary = false,
}: {
  returnTo: string;
  primary?: boolean;
}) {
  if (isNativeApp())
    return <AppOidcAction returnTo={returnTo} primary={primary} />;
  return (
    <a
      className={cx(
        buttonVariants({ variant: primary ? "default" : "outline" }),
        "jv-auth__action",
        !primary && "jv-auth__secondary",
      )}
      href={oidcLoginHref()}
      onClick={() => oidcReturnToStore.write(returnTo)}
    >
      <Trans>Continue with single sign-on</Trans>
    </a>
  );
}
