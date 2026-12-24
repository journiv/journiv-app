import type { ExportJobStatusResponse } from "../../../api/generated/types.gen";
import { api } from "../../../api/client/api";
import { resolveMediaUrl } from "../../../lib/mediaUrl";
import { isNativeApp } from "../../../platform/env";
import { saveUrlInApp } from "../../../platform/saveFile";

/**
 * The signed link at the address this client uses for the server. The server
 * builds an absolute one from what it sees, which behind a reverse proxy can
 * be `http://` or an internal name.
 */
export function exportDownloadUrl(signedUrl: string): string {
  const { pathname, search } = new URL(signedUrl, window.location.origin);
  // A proxy may or may not have told the server about a sub-path.
  const start = Math.max(0, pathname.indexOf("/api/v1/"));
  return resolveMediaUrl(`${pathname.slice(start)}${search}`);
}

type Export = Pick<
  ExportJobStatusResponse,
  "id" | "export_format" | "result_data" | "completed_at"
>;

function exportFilename(job: Export): string {
  const { download_filename: name, pdf_count: pdfs } = job.result_data ?? {};
  if (typeof name === "string" && name) return name;
  const day = job.completed_at?.slice(0, 10);
  const extension =
    job.export_format === "pdf" && Number(pdfs) === 1 ? "pdf" : "zip";
  return `${["journiv-export", day].filter(Boolean).join("-")}.${extension}`;
}

/** Downloads a finished export through a fresh signed link: the browser's
 *  downloads, or the share sheet in the mobile app. */
export async function downloadExport(job: Export): Promise<void> {
  const url = exportDownloadUrl((await api.signExportUrl(job.id)).signed_url);
  if (isNativeApp()) await saveUrlInApp(url, exportFilename(job));
  else window.location.assign(url);
}
