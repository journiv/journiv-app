import { beforeEach, describe, expect, it } from "vitest";
import {
  photoExifSuggestionsEnabled,
  setPhotoExifSuggestionsEnabled,
} from "./photoExifPreference";

describe("photo EXIF preference", () => {
  beforeEach(() => localStorage.clear());

  it("defaults to enabled and persists the per-device choice", () => {
    expect(photoExifSuggestionsEnabled()).toBe(true);
    setPhotoExifSuggestionsEnabled(false);
    expect(photoExifSuggestionsEnabled()).toBe(false);
    setPhotoExifSuggestionsEnabled(true);
    expect(photoExifSuggestionsEnabled()).toBe(true);
  });
});
