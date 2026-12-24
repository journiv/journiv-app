import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Menu } from "lucide-react";
import { formatNumber } from "../../app/i18n/i18n";
import { IconButton } from "../../components/ui/icon-button";
import { useInvitationCount } from "../sharing/InvitationsSection";
import { useShell } from "./shellContext";

/** Opens the navigation drawer from a compact `PageBar`. The invitation count
 *  sits inside the drawer, so a dot here says there is one to look for. */
export function NavigationButton() {
  const { t } = useLingui();
  const shell = useShell();
  const invitations = useInvitationCount();
  const count = formatNumber(invitations);
  return (
    <IconButton
      label={
        invitations
          ? plural(invitations, {
              one: `Open navigation, ${count} invitation`,
              other: `Open navigation, ${count} invitations`,
            })
          : t`Open navigation`
      }
      onClick={shell.openNavigation}
    >
      <Menu aria-hidden="true" size={19} />
      {invitations > 0 && <span className="jv-nav-dot" aria-hidden="true" />}
    </IconButton>
  );
}
