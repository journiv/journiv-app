import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type {
  ExportFormat,
  ExportJobStatusResponse,
} from "../../../api/generated/types.gen";

export function exportFormatLabel(format: ExportFormat | undefined): string {
  if (format === "markdown_vault") return i18n._(msg`Markdown vault`);
  if (format === "pdf") return "PDF";
  return i18n._(msg`Journiv archive`);
}

/**
 * What the finished file is, for the download action. A PDF export of a single
 * journal is a bare `.pdf`; several are delivered as a `.zip`. `pdf_count` is
 * recorded by the export job, so this never guesses from the scope.
 */
export function exportDownloadLabel(
  job: Pick<ExportJobStatusResponse, "export_format" | "result_data">,
): string {
  if (job.export_format !== "pdf") return i18n._(msg`Download archive`);
  return Number(job.result_data?.pdf_count) === 1
    ? i18n._(msg`Download PDF`)
    : i18n._(msg`Download PDFs (.zip)`);
}
