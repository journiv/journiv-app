import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import type { MediaViewerItem } from "./mediaViewerItem";
import {
  canShare,
  type ShareProblem,
  shareMedia,
  shareProblem,
} from "./shareMedia";

/** Long enough to read, in ms. */
const SHOWN = 6000;

/** The viewer's share button and what it has to say. */
export function useShareMedia(item: MediaViewerItem | undefined) {
  const { t } = useLingui();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ShareProblem>();
  const running = useRef(false);
  /** Set while the person is asked whether to share a video with its place. */
  const [answer, setAnswer] = useState<(share: boolean) => void>();
  const id = item?.id;
  const shown = useRef(id);
  useEffect(() => {
    shown.current = id;
    return () => {
      shown.current = undefined;
    };
  }, [id]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: it was about the photo before.
  useEffect(() => setProblem(undefined), [id]);
  useEffect(() => {
    if (!problem) return;
    const timer = window.setTimeout(() => setProblem(undefined), SHOWN);
    return () => window.clearTimeout(timer);
  }, [problem]);

  // Leaving the video, or the viewer, is a no.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it was about the video before.
  useEffect(() => () => answer?.(false), [id, answer]);

  const shareAnyway = (about: string) =>
    new Promise<boolean>((resolve) => {
      // The download took so long that the person went on.
      if (shown.current !== about) return resolve(false);
      setAnswer(() => (share: boolean) => {
        setAnswer(undefined);
        resolve(share);
      });
    });

  const share = async () => {
    if (!item || running.current) return;
    running.current = true;
    setBusy(true);
    setProblem(undefined);
    try {
      await shareMedia(item, () => shareAnyway(item.id));
    } catch (caught) {
      setProblem(shareProblem(caught));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const shares = item !== undefined && canShare(item);
  const messages: Record<ShareProblem, string> = {
    offline: t`There is no connection to your Journiv server. Try again later.`,
    missing: t`This file is no longer on the server.`,
    failed: shares
      ? t`This file couldn’t be shared. Try again.`
      : t`This file couldn’t be downloaded. Try again.`,
  };
  return {
    share,
    shares,
    busy,
    label: shares ? t`Share` : t`Download`,
    answer,
    message: busy ? t`Preparing the file…` : problem && messages[problem],
  };
}
