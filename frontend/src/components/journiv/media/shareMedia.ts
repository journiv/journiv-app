import { api } from "../../../api/client/api";
import {
  isUnreachable,
  isWithdrawn,
  toApiError,
} from "../../../api/client/errors";
import { resolveMediaUrl, serverAddress } from "../../../lib/mediaUrl";
import {
  saveBlobInBrowser,
  saveUrlInBrowser,
} from "../../../lib/saveInBrowser";
import { withoutPlace } from "../../../lib/withoutPlace";
import { isNativeApp } from "../../../platform/env";
import { saveUrlInApp } from "../../../platform/saveFile";
import type { MediaViewerItem } from "./mediaViewerItem";

export type ShareProblem = "offline" | "missing" | "failed";

/** Whether this file goes to a share sheet. If not, it is downloaded: a video
 *  in a browser would have to be held in memory as a whole. */
export function canShare(item: MediaViewerItem): boolean {
  if (isNativeApp()) return true;
  if (item.kind === "video" || !navigator.canShare) return false;
  const file = new File([], "photo.jpg", { type: "image/jpeg" });
  return navigator.canShare({ files: [file] });
}

/** The first is for a file without one. */
const EXTENSIONS: Record<string, string[]> = {
  "image/jpeg": ["jpg", "jpeg"],
  "image/png": ["png"],
  "image/gif": ["gif"],
  "image/webp": ["webp"],
  "video/mp4": ["mp4", "m4v"],
  "video/quicktime": ["mov"],
  "video/webm": ["webm"],
};

/** The name it was uploaded with. The type can have changed since: the server
 *  sends photos from iPhones (HEIC) as WebP. */
export function fileNameOf(item: MediaViewerItem, sentAs?: string): string {
  const stored = /hei[cf]/i.test(item.mimeType ?? "")
    ? "image/webp"
    : item.mimeType;
  const name = item.filename || (item.kind === "video" ? "video" : "photo");
  const has = name.match(/\.([a-z0-9]{1,8})$/i)?.[1];
  const fitting = EXTENSIONS[(sentAs || stored || "").toLowerCase()];
  if (!fitting || (has && fitting.includes(has.toLowerCase()))) return name;
  return `${has ? name.slice(0, -has.length - 1) : name}.${fitting[0]}`;
}

/** Asks for the file at its own address, and reads it unless `probe`. */
async function fetchFile(url: string, probe = false): Promise<Blob> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: probe ? { Range: "bytes=0-0" } : undefined,
    });
    if (response.ok) return await response.blob();
  } catch (caught) {
    throw toApiError(caught);
  }
  throw toApiError(null, response);
}

/**
 * Sends one photo or video on: to the phone's share sheet in the apps, to the
 * browser's where it takes files, and otherwise to the downloads. Closing a
 * share sheet is a choice, not a failure.
 *
 * A photo is shared without the place it was taken: the file says it, and hardly
 * anyone knows. A download is the person's own copy and stays the original, and
 * so does a video, which can be too large to read.
 */
export async function shareMedia(item: MediaViewerItem): Promise<void> {
  // The address the viewer shows it from may have expired by now.
  const { signed_url } = await api.signMedia(item.id);
  if (isNativeApp())
    return saveUrlInApp(
      serverAddress(signed_url),
      fileNameOf(item),
      item.kind === "video" ? undefined : withoutPlace,
    );

  const url = resolveMediaUrl(signed_url);
  if (item.kind === "video") {
    // A download that fails says nothing to the page.
    await fetchFile(url, true);
    saveUrlInBrowser(url, fileNameOf(item));
    return;
  }
  const blob = await fetchFile(url);
  const shares = canShare(item);
  const content = shares
    ? withoutPlace(new Uint8Array(await blob.arrayBuffer()))
    : blob;
  const file = new File([content], fileNameOf(item, blob.type), {
    type: blob.type,
  });
  if (shares && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === "AbortError")
        return;
      // Fetching took longer than the browser lets a click count.
    }
  }
  saveBlobInBrowser(file, file.name);
}

/** Codes of `@capacitor/file-transfer`. */
const NO_CONNECTION = "OS-PLUG-FLTR-0008";

export function shareProblem(caught: unknown): ShareProblem {
  const { code, data, httpStatus } = (caught ?? {}) as {
    code?: string;
    httpStatus?: number;
    data?: { httpStatus?: number };
  };
  const status = httpStatus ?? data?.httpStatus;
  const error = status
    ? toApiError(null, new Response(null, { status }))
    : caught;
  if (isWithdrawn(error)) return "missing";
  if (code === NO_CONNECTION || isUnreachable(error)) return "offline";
  return "failed";
}
