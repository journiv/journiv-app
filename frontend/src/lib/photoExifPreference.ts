const STORAGE_KEY = "journiv:photo-exif-suggestions";

/** EXIF suggestions are enabled by default and can be disabled per device. */
export function photoExifSuggestionsEnabled(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setPhotoExifSuggestionsEnabled(enabled: boolean): void {
  window.localStorage.setItem(STORAGE_KEY, String(enabled));
}
