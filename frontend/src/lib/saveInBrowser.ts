/** Hands a file to the browser's own downloads. In the apps, which have none,
 *  use `platform/saveFile.ts`. */
export function saveBlobInBrowser(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  saveUrlInBrowser(url, filename);
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function saveUrlInBrowser(url: string, filename: string) {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}
