import { i18n, type MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { sessionStore } from "../../api/auth/session";
import {
  CLIENT_FEATURES,
  CLIENT_FEATURES_HEADER,
} from "../../api/client/config";
import type { MomentMediaResponse } from "../../api/generated/types.gen";
import { resolveMediaUrl } from "../../lib/mediaUrl";
import { isNativeApp } from "../../platform/env";
import { appVersionHeaders } from "../../platform/request";

/**
 * Multipart media upload, deliberately isolated from the generated Fetch client.
 *
 * `fetch` cannot report upload progress and its abort story is coarser than we
 * want for a large video on a phone, so this one endpoint uses XMLHttpRequest.
 * Nothing else in the application changes transport, and no Axios is
 * introduced. If a future platform gives `fetch` real upload progress, only
 * this file needs to change.
 */

export type UploadErrorKind =
  | "unsupported-type"
  | "too-large"
  | "invalid"
  | "unauthorized"
  | "moment-missing"
  | "network"
  | "backgrounded"
  | "server"
  | "aborted";

export class MediaUploadError extends Error {
  readonly kind: UploadErrorKind;
  constructor(kind: UploadErrorKind, message: string) {
    super(message);
    this.name = "MediaUploadError";
    this.kind = kind;
  }
}

/** Human messages. The backend's own text is never shown to the reader. */
const MESSAGES: Record<UploadErrorKind, MessageDescriptor> = {
  "unsupported-type": msg`That file type isn’t supported.`,
  "too-large": msg`That file is too large to upload.`,
  invalid: msg`That file couldn’t be read.`,
  unauthorized: msg`Your session expired. Sign in and try again.`,
  "moment-missing": msg`This moment is no longer available.`,
  network: msg`Upload failed. Check your connection and try again.`,
  backgrounded: msg`The upload stopped while the app was in the background. Try again and keep the app open.`,
  server: msg`Upload failed. Try again in a moment.`,
  aborted: msg`Upload cancelled.`,
};

function kindForStatus(status: number): UploadErrorKind {
  if (status === 413) return "too-large";
  if (status === 415) return "unsupported-type";
  if (status === 400 || status === 422) return "invalid";
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 404) return "moment-missing";
  if (status === 0) return "network";
  return "server";
}

export function uploadErrorMessage(error: unknown): string {
  if (error instanceof MediaUploadError) return i18n._(MESSAGES[error.kind]);
  return i18n._(MESSAGES.server);
}

/**
 * Accepted media formats, grouped by kind.
 *
 * `GET /media/formats` declares no response model in the OpenAPI document
 * (`200: unknown`), so the shape is validated here rather than trusted. If the
 * backend ever gains a schema, delete this and use the generated type.
 */
export type SupportedMediaFormats = {
  images: string[];
  videos: string[];
  audio: string[];
};

/**
 * Builds a file-picker `accept` string from the backend's own format list, so
 * the frontend can never offer something the server will reject — or hide
 * something it allows. Falls back to broad wildcards while the list is loading:
 * a picker that opens is better than one that filters everything out. Shared by
 * the editor's inline media picker and the Quick Log sheet.
 */
export function acceptAttribute(value: unknown): string {
  const formats = parseSupportedFormats(value);
  const extensions = formats
    ? [...formats.images, ...formats.videos, ...formats.audio]
    : [];
  if (!extensions.length) return "image/*,video/*,audio/*";
  return extensions.join(",");
}

export function parseSupportedFormats(
  value: unknown,
): SupportedMediaFormats | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const list = (key: string) =>
    Array.isArray(record[key])
      ? (record[key] as unknown[]).filter(
          (item): item is string =>
            typeof item === "string" && item.startsWith("."),
        )
      : [];
  const formats = {
    images: list("images"),
    videos: list("videos"),
    audio: list("audio"),
  };
  const total =
    formats.images.length + formats.videos.length + formats.audio.length;
  return total > 0 ? formats : null;
}

export type UploadHandle = {
  promise: Promise<MomentMediaResponse>;
  /** User-initiated cancellation; resolves as an `aborted` error, not a failure. */
  abort: () => void;
};

const UPLOAD_TIMEOUT_MS = 60_000;

export function uploadMedia({
  file,
  momentId,
  altText,
  onProgress,
}: {
  file: File;
  momentId: string;
  altText?: string;
  /** 0..1, or undefined when the browser cannot report real progress. */
  onProgress?: (fraction: number | undefined) => void;
}): UploadHandle {
  const request = new XMLHttpRequest();
  let aborted = false;
  // A phone stops the app's uploads soon after it goes to the background.
  let leftApp = false;
  const onVisibility = () => {
    if (document.visibilityState === "hidden") leftApp = isNativeApp();
  };
  // One that waited for others may start in the background.
  onVisibility();
  document.addEventListener("visibilitychange", onVisibility);
  const noAnswer = (message: string) =>
    new MediaUploadError(leftApp ? "backgrounded" : "network", message);

  const promise = new Promise<MomentMediaResponse>((resolve, reject) => {
    const body = new FormData();
    body.append("file", file);
    body.append("moment_id", momentId);
    if (altText) body.append("alt_text", altText);

    request.open("POST", resolveMediaUrl("/api/v1/media/upload"));
    request.timeout = UPLOAD_TIMEOUT_MS;
    const accessToken = sessionStore.getAccessToken();
    if (accessToken) {
      request.setRequestHeader("Authorization", `Bearer ${accessToken}`);
    }

    // Without it the server hides journals shared with you, and answers 404.
    request.setRequestHeader(CLIENT_FEATURES_HEADER, CLIENT_FEATURES);
    for (const [name, value] of Object.entries(appVersionHeaders())) {
      request.setRequestHeader(name, value);
    }

    request.upload.addEventListener("progress", (event) => {
      // It survived, so a later failure has another cause.
      if (document.visibilityState !== "hidden") leftApp = false;
      // Never invent a percentage: report undefined when length is unknown.
      onProgress?.(
        event.lengthComputable ? event.loaded / event.total : undefined,
      );
    });

    request.addEventListener("load", () => {
      if (request.status >= 200 && request.status < 300) {
        try {
          resolve(JSON.parse(request.responseText) as MomentMediaResponse);
        } catch {
          reject(new MediaUploadError("server", "Malformed upload response"));
        }
        return;
      }
      reject(
        new MediaUploadError(kindForStatus(request.status), "Upload failed"),
      );
    });
    request.addEventListener("error", () => reject(noAnswer("Upload failed")));
    request.addEventListener("timeout", () =>
      reject(noAnswer("Upload timed out")),
    );
    request.addEventListener("abort", () =>
      reject(new MediaUploadError("aborted", "Upload cancelled")),
    );

    request.send(body);
  }).finally(() =>
    document.removeEventListener("visibilitychange", onVisibility),
  );

  return {
    promise,
    abort: () => {
      if (aborted) return;
      aborted = true;
      request.abort();
    },
  };
}

/**
 * Runs uploads with a small concurrency limit.
 *
 * Selecting twenty photos must not open twenty simultaneous connections — on a
 * phone that is slower than doing them a few at a time, and it starves the rest
 * of the app. Two is enough to keep the pipe busy without that.
 */
export async function runWithConcurrency<T>(
  tasks: Array<() => Promise<T>>,
  limit = 2,
): Promise<void> {
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, tasks.length) },
    async () => {
      while (next < tasks.length) {
        const index = next;
        next += 1;
        // A single upload failure must not leave later selections unstarted.
        // Individual tasks surface their own failures to the attachment state.
        await tasks[index]().catch(() => undefined);
      }
    },
  );
  await Promise.all(workers);
}
