import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { sessionStore } from "../../api/auth/session";
import { queryKeys } from "../../api/query/keys";
import { reconnect, useBootMode } from "../../app/offline/offlineMode";
import { toast } from "../../components/ui/toast";
import { localDraftsQuery } from "./localDraftsQuery";
import { isWaiting, sendWaiting } from "./sendWaiting";

/** For a server that comes back without the device noticing anything. */
const RETRY_MS = 30_000;

/**
 * Sends finished entries that are waiting on this device: at once, whenever the
 * connection or the app comes back, and now and then in between. Does nothing
 * while none is waiting. Mounted once, by the shell.
 */
export function useSendWaiting() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const router = useRouter();
  const { pathname } = useLocation();
  const offline = useBootMode() === "offline-restricted";
  const userId = sessionStore.getUserId();
  const waiting =
    useQuery(localDraftsQuery(userId)).data?.filter(isWaiting).length ?? 0;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `pathname`: an entry open in the editor is skipped until the editor is left
  useEffect(() => {
    if (!waiting || !userId) return;
    const isOpen = (localDraftId?: string) =>
      Boolean(localDraftId) &&
      (router.latestLocation.search as { draft?: string }).draft ===
        localDraftId;
    const send = async () => {
      if (offline) return reconnect();
      const { sent, refused } = await sendWaiting(userId, isOpen);
      if (!sent && !refused) return;
      if (sent)
        toast.add({
          type: "success",
          description: plural(sent, {
            one: "Your entry is in your journal now.",
            other: "# entries are in your journals now.",
          }),
        });
      if (refused)
        toast.add({
          type: "error",
          description: t`An entry couldn’t be added to its journal. It is in Drafts.`,
        });
      await Promise.all(
        [
          queryKeys.localDrafts(userId),
          queryKeys.allMoments,
          queryKeys.allMomentCalendars,
          queryKeys.journals,
          queryKeys.insights,
          queryKeys.prompts,
        ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
    };
    const attempt = () =>
      void send().catch((error) =>
        // This device's storage. The entries stay where they are.
        console.warn("Waiting entries couldn't be sent", error),
      );
    const onReturn = () => {
      if (document.visibilityState === "visible") attempt();
    };
    attempt();
    const timer = window.setInterval(onReturn, RETRY_MS);
    window.addEventListener("online", attempt);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", attempt);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [offline, pathname, queryClient, router, t, userId, waiting]);
}
