import { uuid } from "../lib/uuid";
import { nativePlatform } from "./env";
import type { SpeechAnswer, SpeechSupport } from "./nativePlugins";
import { toBase64 } from "./saveFile";

/**
 * Turns a voice note into text on the phone itself: the audio is never sent
 * anywhere (docs/features/mobile-app.md). Only the iPhone app can, from iOS 26
 * on; everywhere else each function says so without failing.
 */

const LANGUAGE_KEY = "journiv.speech-language.v1";
/** The shell empties this folder, in its cache, whenever the app starts. */
const FOLDER = "speech";
/** A multiple of 3, so the pieces' Base64 has no padding inside the file. */
const PIECE_BYTES = 3 * 256 * 1024;

const isOffered = () => nativePlatform() === "ios";

/** Languages as in "en-US". Empty when this phone can't turn speech into text. */
export async function getSpeechLanguages(): Promise<string[]> {
  if (!isOffered()) return [];
  const { JournivSpeech } = await import("./nativePlugins");
  return (await JournivSpeech.getLanguages()).languages;
}

/** The language chosen on this phone, or else the phone's own. */
export async function getSpeechLanguage(): Promise<string | undefined> {
  if (!isOffered()) return undefined;
  const { JournivSpeech, Preferences } = await import("./nativePlugins");
  const [{ languages, preferred }, { value }] = await Promise.all([
    JournivSpeech.getLanguages(),
    Preferences.get({ key: LANGUAGE_KEY }),
  ]);
  return value && languages.includes(value) ? value : preferred;
}

export async function setSpeechLanguage(language: string): Promise<void> {
  const { Preferences } = await import("./nativePlugins");
  await Preferences.set({ key: LANGUAGE_KEY, value: language });
}

export async function getSpeechSupport(
  language: string,
): Promise<SpeechSupport> {
  if (!isOffered()) return "unsupported";
  const { JournivSpeech } = await import("./nativePlugins");
  return (await JournivSpeech.getSupport({ language })).status;
}

/** Downloads Apple's model for the language. Ask first: it can be large.
 *  Rejects when the download fails. */
export async function installSpeech(language: string): Promise<SpeechSupport> {
  if (!isOffered()) return "unsupported";
  const { JournivSpeech } = await import("./nativePlugins");
  return (await JournivSpeech.install({ language })).status;
}

/** `recording` must be something iOS can read: not WebM. */
export async function transcribe(
  recording: Blob,
  language: string,
): Promise<SpeechAnswer> {
  if (!isOffered()) return { status: "unsupported" };
  const { Directory, Filesystem, JournivSpeech } = await import(
    "./nativePlugins"
  );
  const file = uuid();
  const target = { path: `${FOLDER}/${file}`, directory: Directory.Cache };
  try {
    // In pieces: a long recording as one text could exhaust the memory.
    await Filesystem.writeFile({ ...target, data: "", recursive: true });
    for (let at = 0; at < recording.size; at += PIECE_BYTES) {
      const data = await toBase64(recording.slice(at, at + PIECE_BYTES));
      await Filesystem.appendFile({ ...target, data });
    }
  } catch (caught) {
    await Filesystem.deleteFile(target).catch(() => {});
    throw caught;
  }
  // The shell deletes the file.
  return JournivSpeech.transcribe({ file, language });
}
