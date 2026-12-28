import { Trans, useLingui } from "@lingui/react/macro";
import { CloudOff, TriangleAlert, Wifi } from "lucide-react";
import { useRef } from "react";
import { useOnlineStatus } from "../../app/offline/useOnlineStatus";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import type { KeepResult } from "./useLocalDraft";

/**
 * Done got no answer (docs/features/editor.md, "Saving without a connection").
 *
 * Not an error in the writing or in anything the person did, so it reads as a
 * state: where the entry is now, and the way to save it again. It turns into a
 * warning only when this device could not keep a copy either, because then
 * closing the page would lose the text.
 */
export function SaveUnsent({
  kept,
  onSaveAgain,
  onSendLater,
  onCopy,
}: {
  kept: KeepResult;
  onSaveAgain: () => void;
  /** A new entry can go by itself once the server answers. */
  onSendLater?: () => void;
  onCopy: () => void;
}) {
  const { t } = useLingui();
  const online = useOnlineStatus();
  const wasOffline = useRef(!online);
  if (!online) wasOffline.current = true;
  const failed = kept === "failed";

  const title = !online
    ? t`You’re offline`
    : wasOffline.current
      ? t`You’re back online`
      : t`Can’t reach your Journiv server`;

  return (
    <Alert
      variant={failed ? "destructive" : "default"}
      role={failed ? "alert" : "status"}
      className="jv-editor__unsent"
    >
      {failed ? (
        <TriangleAlert aria-hidden="true" />
      ) : online && wasOffline.current ? (
        <Wifi aria-hidden="true" />
      ) : (
        <CloudOff aria-hidden="true" />
      )}
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>
          {failed ? (
            <Trans>
              Your entry isn’t saved, and this device couldn’t keep a copy. Stay
              on this page until it is saved, or copy your text.
            </Trans>
          ) : kept === "nothing" ? (
            <Trans>
              This entry couldn’t be saved to your journal. Nothing on this page
              is lost.
            </Trans>
          ) : !online ? (
            <Trans>
              Your entry is saved on this device. Save it to your journal when
              you’re online again.
            </Trans>
          ) : wasOffline.current ? (
            <Trans>
              Your entry is saved on this device, but not in your journal yet.
            </Trans>
          ) : (
            <Trans>
              Your entry is saved on this device. Try again in a moment.
            </Trans>
          )}
        </p>
        <div className="jv-editor__unsent-actions">
          <Button variant="secondary" size="sm" onClick={onSaveAgain}>
            <Trans>Save again</Trans>
          </Button>
          {onSendLater && !failed && (
            <Button variant="ghost" size="sm" onClick={onSendLater}>
              <Trans>Send it later</Trans>
            </Button>
          )}
          {failed && (
            <Button variant="ghost" size="sm" onClick={onCopy}>
              <Trans>Copy my text</Trans>
            </Button>
          )}
        </div>
      </AlertDescription>
    </Alert>
  );
}
