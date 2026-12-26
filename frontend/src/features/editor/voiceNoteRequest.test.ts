import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  forgetVoiceNoteRequest,
  onVoiceNoteRequest,
  requestVoiceNote,
} from "./voiceNoteRequest";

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
  requestVoiceNote(Date.now());
  stop = onVoiceNoteRequest(start);
  expect(start).toHaveBeenCalledTimes(1);
  stop();
  stop = onVoiceNoteRequest(start);
  expect(start).toHaveBeenCalledTimes(1);
});

it("starts at once in an editor that is already open", () => {
  stop = onVoiceNoteRequest(start);
  expect(start).not.toHaveBeenCalled();
  requestVoiceNote(Date.now());
  expect(start).toHaveBeenCalledTimes(1);
});

it("never starts long after it was asked for", () => {
  requestVoiceNote(Date.now());
  vi.advanceTimersByTime(60_000);
  stop = onVoiceNoteRequest(start);
  expect(start).not.toHaveBeenCalled();
});

it("counts the time before the page got the request", () => {
  stop = onVoiceNoteRequest(start);
  requestVoiceNote(Date.now() - 60_000);
  expect(start).not.toHaveBeenCalled();
});

it("doesn’t start in the next entry once its own was left", () => {
  requestVoiceNote(Date.now());
  forgetVoiceNoteRequest();
  stop = onVoiceNoteRequest(start);
  expect(start).not.toHaveBeenCalled();
});
