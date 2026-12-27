import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as speech from "../../platform/speechToText";
import type { QuillSurfaceHandle } from "./QuillSurface";
import { useVoiceNoteText } from "./useVoiceNoteText";

vi.mock("../../platform/speechToText", () => ({
  getSpeechLanguage: vi.fn(),
  getSpeechLanguages: vi.fn(),
  installSpeech: vi.fn(),
  setSpeechLanguage: vi.fn(),
  transcribe: vi.fn(),
}));

const recording = new File(["audio"], "note.m4a", { type: "audio/mp4" });
const anchor = { index: 4, before: "One ", after: "two" };
const surface = { getTextAround: vi.fn(), insertSpokenText: vi.fn() };

function open() {
  const ref = { current: surface as unknown as QuillSurfaceHandle };
  const { result } = renderHook(() => useVoiceNoteText(ref));
  return {
    result,
    item: () => result.current.items[0],
    record: (position?: () => number) =>
      act(() => result.current.begin(recording, anchor, position)),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(speech.getSpeechLanguage).mockResolvedValue("en-US");
  vi.mocked(speech.getSpeechLanguages).mockResolvedValue(["de-DE", "en-US"]);
  vi.mocked(speech.setSpeechLanguage).mockResolvedValue(undefined);
  vi.mocked(speech.transcribe).mockResolvedValue({
    status: "done",
    text: "Hello.",
  });
});

describe("useVoiceNoteText", () => {
  it("says nothing where the device can’t turn speech into text", async () => {
    vi.mocked(speech.getSpeechLanguage).mockResolvedValue(undefined);
    const { record, result } = open();
    await record();
    expect(result.current.items).toEqual([]);
    expect(speech.transcribe).not.toHaveBeenCalled();
  });

  it("adds the text only when asked, where the caret has moved to", async () => {
    const { record, item, result } = open();
    await record(() => 9);
    expect(item()).toMatchObject({ state: "done", text: "Hello." });
    expect(surface.insertSpokenText).not.toHaveBeenCalled();

    act(() => result.current.addToEntry(item()));
    expect(surface.insertSpokenText).toHaveBeenCalledWith(9, "Hello.", "en-US");
    expect(result.current.items).toEqual([]);
  });

  it("adds the text of a recovered recording at its place, or at the end if that is gone", async () => {
    const { record, item, result } = open();
    await record();
    surface.getTextAround.mockReturnValue({ before: "One ", after: "two" });
    act(() => result.current.addToEntry(item()));
    await record();
    surface.getTextAround.mockReturnValue({ before: "Else", after: "" });
    act(() => result.current.addToEntry(item()));
    expect(surface.insertSpokenText.mock.calls.map(([at]) => at)).toEqual([
      4,
      Number.POSITIVE_INFINITY,
    ]);
  });

  it("downloads a language only after a yes, then uses it", async () => {
    vi.mocked(speech.transcribe).mockResolvedValueOnce({
      status: "needsDownload",
    });
    const { record, item, result } = open();
    await record();
    expect(item().state).toBe("needsDownload");
    expect(speech.installSpeech).not.toHaveBeenCalled();

    vi.mocked(speech.installSpeech).mockRejectedValueOnce(new Error("offline"));
    await act(() => result.current.download(item()));
    expect(item().state).toBe("downloadFailed");

    vi.mocked(speech.installSpeech).mockResolvedValue("ready");
    await act(() => result.current.download(item()));
    expect(item()).toMatchObject({ state: "done", text: "Hello." });
  });

  it("doesn’t ask about a declined language with every voice note", async () => {
    vi.mocked(speech.getSpeechLanguage).mockResolvedValue("fr-FR");
    vi.mocked(speech.transcribe).mockResolvedValue({ status: "needsDownload" });
    const { record, item, result } = open();
    await record();
    act(() => result.current.decline(item()));
    await record();
    expect(result.current.items).toEqual([]);
  });

  it("remembers another language once it worked, and keeps the text if it is declined", async () => {
    const { record, item, result } = open();
    await record();
    vi.mocked(speech.transcribe).mockResolvedValueOnce({
      status: "needsDownload",
    });
    await act(() => result.current.changeLanguage(item(), "de-DE"));
    expect(item().state).toBe("needsDownload");
    expect(speech.setSpeechLanguage).not.toHaveBeenCalled();
    act(() => result.current.decline(item()));
    expect(item()).toMatchObject({
      state: "done",
      language: "en-US",
      text: "Hello.",
    });

    await act(() => result.current.changeLanguage(item(), "de-DE"));
    await waitFor(() =>
      expect(speech.setSpeechLanguage).toHaveBeenCalledWith("de-DE"),
    );
  });

  it("explains a recording that can’t be turned into text", async () => {
    vi.mocked(speech.transcribe).mockRejectedValue(new Error("no"));
    const { record, item } = open();
    await record();
    expect(item().state).toBe("failed");
  });
});
