import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../../../api/client/api";
import { saveUrlInApp } from "../../../platform/saveFile";
import { resetServerUrlForTests } from "../../../platform/serverUrl";
import { downloadExport, exportDownloadUrl } from "./downloadExport";

vi.mock("../../../api/client/api", () => ({ api: { signExportUrl: vi.fn() } }));
vi.mock("../../../platform/saveFile", () => ({ saveUrlInApp: vi.fn() }));

const path = "/api/v1/export/1/download/signed?uid=u&exp=1&sig=s";

beforeEach(() => {
  vi.clearAllMocks();
  // What a server behind a reverse proxy sends: its own view of the address.
  vi.mocked(api.signExportUrl).mockResolvedValue({
    signed_url: `http://journiv-app:8000${path}`,
    expires_at: 1,
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetServerUrlForTests();
});

function inApp(serverUrl: string) {
  vi.stubGlobal("Capacitor", { isNativePlatform: () => true });
  resetServerUrlForTests(serverUrl);
}

it("uses the page's own address in a browser", () => {
  expect(exportDownloadUrl(`http://journiv-app:8000${path}`)).toBe(path);
});

it("uses the connected server in the app, with its sub-path once", () => {
  inApp("https://example.com/journiv");
  const expected = `https://example.com/journiv${path}`;
  expect(exportDownloadUrl(`http://internal${path}`)).toBe(expected);
  expect(exportDownloadUrl(`http://internal/journiv${path}`)).toBe(expected);
});

it.each([
  [
    { export_format: "pdf", pdf_count: 1, download_filename: "Trip.pdf" },
    "Trip.pdf",
  ],
  [{ export_format: "pdf", pdf_count: 1 }, "journiv-export-2026-12-23.pdf"],
  [{ export_format: "pdf", pdf_count: 3 }, "journiv-export-2026-12-23.zip"],
  [{ export_format: "journiv" }, "journiv-export-2026-12-23.zip"],
])("names the file for %j", async ({ export_format, ...result_data }, name) => {
  inApp("https://journal.example.com");
  await downloadExport({
    id: "1",
    export_format: export_format as never,
    result_data,
    completed_at: "2026-12-23T09:00:00Z",
  });
  expect(saveUrlInApp).toHaveBeenCalledWith(
    `https://journal.example.com${path}`,
    name,
  );
});
