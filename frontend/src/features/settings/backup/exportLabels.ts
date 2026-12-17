import type {
  ExportFormat,
  ExportJobStatusResponse,
} from "../../../api/generated/types.gen";

export function exportFormatLabel(format: ExportFormat | undefined): string {
  if (format === "markdown_vault") return "Markdown vault";
  if (format === "pdf") return "PDF";
  return "Journiv archive";
}

/**
 * What the finished file is, for the download action. A PDF export of a single
 * journal is a bare `.pdf`; several are delivered as a `.zip`. `pdf_count` is
 * recorded by the export job, so this never guesses from the scope.
 */
export function exportDownloadLabel(
  job: Pick<ExportJobStatusResponse, "export_format" | "result_data">,
): string {
  if (job.export_format !== "pdf") return "Download archive";
  return Number(job.result_data?.pdf_count) === 1
    ? "Download PDF"
    : "Download PDFs (.zip)";
}
