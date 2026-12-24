/** Loads a page of the app from scratch, dropping everything in memory. */
export function openPageAfresh(path: string) {
  window.location.assign(path);
}
