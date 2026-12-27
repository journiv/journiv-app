import { type RefObject, useCallback, useState } from "react";
import { uuid } from "../../lib/uuid";
import {
  getSpeechLanguage,
  getSpeechLanguages,
  installSpeech,
  setSpeechLanguage,
  transcribe,
} from "../../platform/speechToText";
import {
  ANCHOR_CONTEXT_CHARS,
  anchorMatches,
  type DictationAnchor,
} from "./dictationFormat";
import type { QuillSurfaceHandle } from "./QuillSurface";

export type VoiceNoteTextState =
  | "working"
  /** Apple's model for the language isn't on this phone: ask first. */
  | "needsDownload"
  | "downloading"
  | "downloadFailed"
  | "done"
  | "failed";

export type VoiceNoteText = {
  id: string;
  state: VoiceNoteTextState;
  language: string;
  /** The last text there was, in `textLanguage`. Empty when no words were heard. */
  text?: string;
  textLanguage?: string;
  recording: File;
  anchor: DictationAnchor;
  /** Where the caret was, moved along with the writing. Unknown after a reload. */
  position?: () => number;
};

/** Languages whose download was declined. Not asked again until the app restarts,
 *  or the question would come with every voice note. */
const declined = new Set<string>();

/**
 * Offers what was said in a voice note as text (docs/features/editor.md, Voice
 * notes). The writer decides: nothing here writes by itself. Where the device
 * can't do it, `items` simply stays empty.
 */
export function useVoiceNoteText(
  surfaceRef: RefObject<QuillSurfaceHandle | null>,
) {
  const [items, setItems] = useState<VoiceNoteText[]>([]);
  const [languages, setLanguages] = useState<string[]>([]);

  const patch = useCallback((id: string, changes: Partial<VoiceNoteText>) => {
    setItems((all) =>
      all.map((item) => (item.id === id ? { ...item, ...changes } : item)),
    );
  }, []);

  const dismiss = useCallback((id: string) => {
    setItems((all) => all.filter((item) => item.id !== id));
  }, []);

  const run = useCallback(
    async (item: VoiceNoteText, asked: boolean) => {
      const { id, language } = item;
      const answer = await transcribe(item.recording, language).catch(
        () => null,
      );
      if (answer?.status === "done") {
        patch(id, {
          state: "done",
          text: answer.text,
          textLanguage: language,
        });
        // Only a language that worked is worth using for the next one.
        if (asked) await setSpeechLanguage(language).catch(() => undefined);
      } else if (answer?.status === "needsDownload") {
        if (!asked && declined.has(language)) dismiss(id);
        else patch(id, { state: "needsDownload" });
      } else if (answer?.status === "unsupported" && !asked) dismiss(id);
      else patch(id, { state: "failed" });
    },
    [dismiss, patch],
  );

  const begin = useCallback(
    async (
      recording: File,
      anchor: DictationAnchor,
      position?: () => number,
    ) => {
      try {
        const language = await getSpeechLanguage();
        if (!language) return;
        setLanguages(await getSpeechLanguages());
        const item: VoiceNoteText = {
          id: uuid(),
          state: "working",
          language,
          recording,
          anchor,
          position,
        };
        setItems((all) => [...all, item]);
        await run(item, false);
      } catch {
        // No text, then. The voice note itself doesn't depend on it.
      }
    },
    [run],
  );

  const changeLanguage = useCallback(
    async (item: VoiceNoteText, language: string) => {
      patch(item.id, { state: "working", language });
      await run({ ...item, language }, true);
    },
    [patch, run],
  );

  const download = useCallback(
    async (item: VoiceNoteText) => {
      patch(item.id, { state: "downloading" });
      const status = await installSpeech(item.language).catch(() => null);
      if (status !== "ready") {
        patch(item.id, { state: "downloadFailed" });
        return;
      }
      declined.delete(item.language);
      patch(item.id, { state: "working" });
      await run(item, true);
    },
    [patch, run],
  );

  /** Not now. Text there already was, in another language, comes back. */
  const decline = useCallback(
    (item: VoiceNoteText) => {
      declined.add(item.language);
      if (item.text && item.textLanguage)
        patch(item.id, { state: "done", language: item.textLanguage });
      else dismiss(item.id);
    },
    [dismiss, patch],
  );

  const addToEntry = useCallback(
    (item: VoiceNoteText) => {
      const surface = surfaceRef.current;
      if (!surface || !item.text) return;
      const { anchor, language } = item;
      const at =
        item.position?.() ??
        (anchorMatches(
          anchor,
          surface.getTextAround(anchor.index, ANCHOR_CONTEXT_CHARS),
        )
          ? anchor.index
          : Number.POSITIVE_INFINITY);
      surface.insertSpokenText(at, item.text, language);
      dismiss(item.id);
    },
    [dismiss, surfaceRef],
  );

  return {
    items,
    languages,
    begin,
    changeLanguage,
    download,
    decline,
    addToEntry,
    dismiss,
  };
}
