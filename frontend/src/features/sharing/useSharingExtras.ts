import { useQuery } from "@tanstack/react-query";
import { instanceConfigQuery } from "../../api/query/options";
import { usePlusCapability } from "../plus/usePlusCapability";

export type ExtrasState = "active" | "grace" | "expired" | "unavailable";

/**
 * Whether the Journiv Plus sharing extras (the co-owner role and the activity
 * log) work on this instance, from `sharing` in `GET /instance/config`.
 *
 * - `usable`: active, or in the 14-day grace after a licence lapses.
 * - `paused`: the licence lapsed. Existing co-owners act as writers.
 * - `problem`: Plus is there but can't provide them (too old, or its service
 *   doesn't answer). Buying a licence wouldn't help, so no upsell.
 * - `offerPlus`: no licence, or one that doesn't include them. Show the upsell
 *   or "not in this build". Never in App Store and Google Play builds.
 */
export function useSharingExtras() {
  const { data } = useQuery(instanceConfigQuery());
  const plus = usePlusCapability();
  const sharing = data?.sharing;
  const raw = sharing?.plus_extras;
  const state: ExtrasState =
    raw === "active" || raw === "grace" || raw === "expired"
      ? raw
      : "unavailable";
  const reason = sharing?.reason;
  const problem =
    state === "unavailable" &&
    (reason === "plus_outdated" || reason === "plus_unreachable")
      ? reason
      : null;
  const enabled = sharing?.enabled ?? true;
  const otherTier = state === "expired" && reason === "tier";
  return {
    /** Basic sharing is on (`SHARING_ENABLED`). Old servers report nothing. */
    enabled,
    state,
    usable: state === "active" || state === "grace",
    paused: state === "expired" && !otherTier,
    /** This build may say that Journiv Plus brings the extras back. */
    canOffer: plus.canOffer,
    problem,
    offerPlus:
      plus.canOffer &&
      enabled &&
      (otherTier || (state === "unavailable" && !problem)),
    graceUntil: sharing?.grace_until ?? null,
    /** Plus code is in this build, so the upsell can link to a licence. */
    plusInBuild: plus.available,
    upgradeUrl: plus.upgradeUrl,
  };
}
