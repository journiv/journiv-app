import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { onVoiceNoteRequest, requestVoiceNote } from "./voiceNoteRequest";

const start = vi.fn();
let stop = () => {};

beforeEach(() => {
  vi.useFakeTimers();
  start.mockClear();
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

it("starts once, when the editor is ready", () => {
  requestVoiceNote();
  stop = onVoiceNoteRequest(start);
  expect(start).toHaveBeenCalledTimes(1);
  stop();
  stop = onVoiceNoteRequest(start);
  expect(start).toHaveBeenCalledTimes(1);
});

it("starts at once in an editor that is already open", () => {
  stop = onVoiceNoteRequest(start);
  expect(start).not.toHaveBeenCalled();
  requestVoiceNote();
  expect(start).toHaveBeenCalledTimes(1);
});

it("never starts long after it was asked for", () => {
  requestVoiceNote();
  vi.advanceTimersByTime(60_000);
  stop = onVoiceNoteRequest(start);
  expect(start).not.toHaveBeenCalled();
});
