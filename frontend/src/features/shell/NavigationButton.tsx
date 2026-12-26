import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useRouter } from "@tanstack/react-router";
import { ArrowLeft, ChevronLeft, Menu } from "lucide-react";
import { formatNumber } from "../../app/i18n/i18n";
import {
  goUp,
  TAB_FIRST_PAGE,
  tabOf,
  useIsFirstPage,
} from "../../app/router/tabs";
import { IconButton } from "../../components/ui/icon-button";
import { usePhone } from "../../lib/usePhone";
import { nativePlatform } from "../../platform/env";
import { useInvitationCount } from "../sharing/InvitationsSection";
import { useShell } from "./shellContext";

/** The start of a compact `PageBar`: the menu on a tablet. A phone has its tab
 *  bar for that, so there it is the way back, on every page but a first one. */
export function NavigationButton() {
  return usePhone() ? <BackButton /> : <MenuButton />;
}

/** Each platform's own arrow: a chevron on iOS, an arrow everywhere else. */
export function BackIcon() {
  return nativePlatform() === "ios" ? (
    <ChevronLeft aria-hidden="true" size={24} />
  ) : (
    <ArrowLeft aria-hidden="true" size={20} />
  );
}

function BackButton() {
  const { t } = useLingui();
  const { history } = useRouter();
  if (useIsFirstPage()) return null;
  return (
    <IconButton
      label={t`Back`}
      onClick={() =>
        goUp(history, TAB_FIRST_PAGE[tabOf(history, history.location)])
      }
    >
      <BackIcon />
    </IconButton>
  );
}

/** Opens the navigation drawer. The invitation count sits inside the drawer, so
 *  a dot here says there is one to look for. */
function MenuButton() {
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
