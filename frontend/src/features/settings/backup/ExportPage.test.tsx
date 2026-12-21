import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../../api/client/api";
import { ApiError } from "../../../api/client/errors";
import type {
  ExportJobListResponse,
  ExportJobStatusResponse,
  JournalResponse,
} from "../../../api/generated/types.gen";
import { setTestViewportWidth } from "../../../test/viewport";
import { ExportPage } from "./ExportPage";

vi.mock("../../../api/client/api", () => ({
  api: {
    cancelExport: vi.fn(),
    createExport: vi.fn(),
    exportStatus: vi.fn(),
    signExportUrl: vi.fn(),
    listExports: vi.fn(),
    deleteExport: vi.fn(),
    journals: vi.fn(),
  },
}));

const NOW = "2026-09-06T09:00:00Z";

function job(
  over: Partial<ExportJobStatusResponse> = {},
): ExportJobStatusResponse {
  return {
    id: "e1",
    status: "pending",
    progress: 0,
    total_items: 0,
    processed_items: 0,
    created_at: NOW,
    export_type: "full",
    include_media: true,
    ...over,
  };
}

function page(
  items: ExportJobStatusResponse[],
  next: string | null = null,
): ExportJobListResponse {
  return {
    items,
    next_cursor_created_at: next,
    next_cursor_id: next,
  };
}

function journal(over: Partial<JournalResponse> = {}): JournalResponse {
  return {
    id: "j1",
    title: "Journal",
    created_at: NOW,
    updated_at: NOW,
    user_id: "u1",
    is_favorite: false,
    is_archived: false,
    entry_count: 0,
    total_words: 0,
    ...over,
  };
}

function renderPage(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{node}</QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  setTestViewportWidth(1440);
  vi.mocked(api.listExports).mockResolvedValue(page([]));
  vi.mocked(api.journals).mockResolvedValue([]);
});

describe("Settings · Export", () => {
  it("reveals a journal checklist for a scoped export and posts the chosen ids", async () => {
    const user = userEvent.setup();
    vi.mocked(api.journals).mockResolvedValue([
      journal({ id: "j1", title: "Work" }),
      journal({ id: "j2", title: "Old diary", is_archived: true }),
    ]);
    vi.mocked(api.createExport).mockResolvedValue(job({ status: "pending" }));
    vi.mocked(api.exportStatus).mockResolvedValue(
      job({ status: "running", progress: 5 }),
    );

    renderPage(<ExportPage />);

    await user.click(
      await screen.findByRole("radio", { name: /Choose journals/ }),
    );
    // Archived journals are offered too, marked as such.
    expect(
      await screen.findByRole("checkbox", { name: /Old diary/ }),
    ).toBeTruthy();
    expect(screen.getByText(/Archived/)).toBeTruthy();

    await user.click(screen.getByRole("checkbox", { name: /Work/ }));
    await user.click(screen.getByRole("button", { name: "Create export" }));

    await waitFor(() =>
      expect(api.createExport).toHaveBeenCalledWith({
        export_type: "journal",
        export_format: "journiv",
        include_media: true,
        journal_ids: ["j1"],
      }),
    );
  });

  it("defaults to the Journiv archive format and posts the Markdown vault format when chosen", async () => {
    const user = userEvent.setup();
    vi.mocked(api.createExport).mockResolvedValue(job({ status: "pending" }));

    renderPage(<ExportPage />);

    expect(
      screen.getByRole("radio", { name: /Journiv archive/ }).ariaChecked,
    ).toBe("true");

    await user.click(
      await screen.findByRole("radio", { name: /Markdown vault/ }),
    );
    await user.click(screen.getByRole("button", { name: "Create export" }));

    await waitFor(() =>
      expect(api.createExport).toHaveBeenCalledWith({
        export_type: "full",
        export_format: "markdown_vault",
        include_media: true,
      }),
    );
  });

  it("offers PDF and posts it, leaving out Moments without an entry unless asked", async () => {
    const user = userEvent.setup();
    vi.mocked(api.createExport).mockResolvedValue(job({ status: "pending" }));

    renderPage(<ExportPage />);

    await user.click(await screen.findByRole("radio", { name: /PDF/ }));
    // Off by default, and only offered here because the scope is everything.
    expect(
      (
        screen.getByRole("switch", {
          name: "Include Moments without an entry",
        }) as HTMLInputElement
      ).ariaChecked,
    ).toBe("false");
    await user.click(screen.getByRole("button", { name: "Create export" }));

    await waitFor(() =>
      expect(api.createExport).toHaveBeenCalledWith({
        export_type: "full",
        export_format: "pdf",
        include_media: true,
      }),
    );
  });

  it("posts include_entryless for an everything-scope PDF export when switched on", async () => {
    const user = userEvent.setup();
    vi.mocked(api.createExport).mockResolvedValue(job({ status: "pending" }));

    renderPage(<ExportPage />);

    await user.click(await screen.findByRole("radio", { name: /PDF/ }));
    await user.click(
      screen.getByRole("switch", { name: "Include Moments without an entry" }),
    );
    await user.click(screen.getByRole("button", { name: "Create export" }));

    await waitFor(() =>
      expect(api.createExport).toHaveBeenCalledWith({
        export_type: "full",
        export_format: "pdf",
        include_media: true,
        include_entryless: true,
      }),
    );
  });

  it("hides the Moments-without-an-entry option when choosing journals, or for other formats", async () => {
    const user = userEvent.setup();
    vi.mocked(api.journals).mockResolvedValue([
      journal({ id: "j1", title: "Work" }),
    ]);
    vi.mocked(api.createExport).mockResolvedValue(job({ status: "pending" }));
    const entryless = () =>
      screen.queryByRole("switch", {
        name: "Include Moments without an entry",
      });

    renderPage(<ExportPage />);

    expect(entryless()).toBeNull(); // Journiv archive
    await user.click(await screen.findByRole("radio", { name: /PDF/ }));
    await user.click(screen.getByRole("switch", { name: /Include Moments/ }));
    await user.click(screen.getByRole("radio", { name: /Choose journals/ }));
    // Entry-less Moments belong to no journal, so a chosen-journals export
    // can't include them — and a stale "on" must not be sent along.
    expect(entryless()).toBeNull();
    await user.click(await screen.findByRole("checkbox", { name: /Work/ }));
    await user.click(screen.getByRole("button", { name: "Create export" }));

    await waitFor(() =>
      expect(api.createExport).toHaveBeenCalledWith({
        export_type: "journal",
        export_format: "pdf",
        include_media: true,
        journal_ids: ["j1"],
      }),
    );
  });

  it("offers optional From/To date inputs for PDF and posts them when set", async () => {
    const user = userEvent.setup();
    vi.mocked(api.journals).mockResolvedValue([
      journal({ id: "j1", title: "Work" }),
    ]);
    vi.mocked(api.createExport).mockResolvedValue(job({ status: "pending" }));

    renderPage(<ExportPage />);

    // Hidden for non-PDF formats.
    expect(screen.queryByLabelText("From")).toBeNull();
    expect(screen.queryByLabelText("To")).toBeNull();

    await user.click(await screen.findByRole("radio", { name: /PDF/ }));
    await user.click(screen.getByRole("radio", { name: /Choose journals/ }));
    await user.click(await screen.findByRole("checkbox", { name: /Work/ }));

    await user.type(screen.getByLabelText("From"), "2024-03-01");
    await user.type(screen.getByLabelText("To"), "2024-03-31");
    await user.click(screen.getByRole("button", { name: "Create export" }));

    await waitFor(() =>
      expect(api.createExport).toHaveBeenCalledWith({
        export_type: "journal",
        export_format: "pdf",
        include_media: true,
        journal_ids: ["j1"],
        start_date: "2024-03-01",
        end_date: "2024-03-31",
      }),
    );
  });

  it("validates that From date is not after To date and allows clearing dates", async () => {
    const user = userEvent.setup();
    vi.mocked(api.createExport).mockResolvedValue(job({ status: "pending" }));

    renderPage(<ExportPage />);

    await user.click(await screen.findByRole("radio", { name: /PDF/ }));
    await user.type(screen.getByLabelText("From"), "2024-03-20");
    await user.type(screen.getByLabelText("To"), "2024-03-10");

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Start date must be on or before the end date.",
    );
    expect(
      (
        screen.getByRole("button", {
          name: "Create export",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    await user.click(screen.getByRole("button", { name: "Clear dates" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      (
        screen.getByRole("button", {
          name: "Create export",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);

    await user.click(screen.getByRole("button", { name: "Create export" }));
    await waitFor(() =>
      expect(api.createExport).toHaveBeenCalledWith({
        export_type: "full",
        export_format: "pdf",
        include_media: true,
      }),
    );
  });

  it("hides date range inputs and omits stale dates when switching away from PDF", async () => {
    const user = userEvent.setup();
    vi.mocked(api.createExport).mockResolvedValue(job({ status: "pending" }));

    renderPage(<ExportPage />);

    await user.click(await screen.findByRole("radio", { name: /PDF/ }));
    await user.type(screen.getByLabelText("From"), "2024-03-01");
    await user.click(screen.getByRole("radio", { name: /Markdown vault/ }));

    expect(screen.queryByLabelText("From")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Create export" }));

    await waitFor(() =>
      expect(api.createExport).toHaveBeenCalledWith({
        export_type: "full",
        export_format: "markdown_vault",
        include_media: true,
      }),
    );
  });

  it("shows the selected date range in Export details for a previous PDF export", async () => {
    const user = userEvent.setup();
    vi.mocked(api.listExports).mockResolvedValue(
      page([
        job({
          id: "e-pdf-range",
          status: "completed",
          export_format: "pdf",
          start_date: "2024-03-01",
          end_date: "2024-03-31",
          result_data: { journal_count: 1, entry_count: 3, pdf_count: 1 },
        }),
      ]),
    );

    renderPage(<ExportPage />);

    await user.click(
      await screen.findByRole("button", { name: "View export details" }),
    );

    const details = await screen.findByRole("dialog", {
      name: "Export details",
    });
    expect(within(details).getByText("Date range")).toBeTruthy();
    expect(
      within(details).getByText(/Mar 1, 2024 – Mar 31, 2024/),
    ).toBeTruthy();
  });

  it("preserves years below 100 when formatting date range bounds", async () => {
    const user = userEvent.setup();
    vi.mocked(api.listExports).mockResolvedValue(
      page([
        job({
          id: "e-pdf-year-1",
          status: "completed",
          export_format: "pdf",
          start_date: "0001-01-01",
          end_date: "0099-12-31",
          result_data: { journal_count: 1, entry_count: 1, pdf_count: 1 },
        }),
      ]),
    );

    renderPage(<ExportPage />);

    await user.click(
      await screen.findByRole("button", { name: "View export details" }),
    );

    const details = await screen.findByRole("dialog", {
      name: "Export details",
    });
    expect(within(details).queryByText(/1901/)).toBeNull();
    expect(within(details).queryByText(/1999/)).toBeNull();
    expect(within(details).getByText(/Jan 1, 1\b.*Dec 31, 99\b/)).toBeTruthy();
  });

  it("names what a partial PDF export skipped and offers the file it did make", async () => {
    const user = userEvent.setup();
    vi.mocked(api.createExport).mockResolvedValue(job({ status: "pending" }));
    vi.mocked(api.exportStatus).mockResolvedValue(
      job({
        status: "partial",
        progress: 100,
        export_format: "pdf",
        warnings: [
          "Skipped 'Huge': 1200 entries exceeds the 1000-entry PDF export limit",
        ],
        result_data: { journal_count: 1, entry_count: 40, pdf_count: 1 },
      }),
    );
    vi.mocked(api.signExportUrl).mockResolvedValue({
      signed_url: "https://example.test/download",
      expires_at: 0,
    });

    renderPage(<ExportPage />);
    await user.click(screen.getByRole("button", { name: "Create export" }));

    expect(await screen.findByText(/some items were skipped/)).toBeTruthy();
    expect(
      screen.getByText(
        "Skipped 'Huge': 1200 entries exceeds the 1000-entry PDF export limit",
      ),
    ).toBeTruthy();
    // One PDF was produced, so it is a bare .pdf, not an archive.
    expect(
      (
        await screen.findByRole("button", { name: "Download PDF" })
      ).getAttribute("href"),
    ).toBe("https://example.test/download");
  });

  it("labels a multi-journal PDF export as a zip download", async () => {
    const user = userEvent.setup();
    vi.mocked(api.createExport).mockResolvedValue(job({ status: "pending" }));
    vi.mocked(api.exportStatus).mockResolvedValue(
      job({
        status: "completed",
        progress: 100,
        export_format: "pdf",
        result_data: { journal_count: 3, entry_count: 40, pdf_count: 3 },
      }),
    );
    vi.mocked(api.signExportUrl).mockResolvedValue({
      signed_url: "https://example.test/download",
      expires_at: 0,
    });

    renderPage(<ExportPage />);
    await user.click(screen.getByRole("button", { name: "Create export" }));

    expect(
      await screen.findByRole("button", { name: "Download PDFs (.zip)" }),
    ).toBeTruthy();
  });

  it("explains a failed export from its recorded reason", async () => {
    const user = userEvent.setup();
    vi.mocked(api.createExport).mockResolvedValue(job({ status: "pending" }));
    vi.mocked(api.exportStatus).mockResolvedValue(
      job({
        status: "failed",
        export_format: "pdf",
        errors: [
          "Nothing was exported. 'Huge': 1200 entries exceeds the 1000-entry PDF export limit.",
        ],
      }),
    );

    renderPage(<ExportPage />);
    await user.click(screen.getByRole("button", { name: "Create export" }));

    await user.click(
      await screen.findByRole("button", { name: "View details" }),
    );

    const details = await screen.findByRole("dialog", {
      name: "Export details",
    });
    expect(within(details).getByText("Failed")).toBeTruthy();
    expect(within(details).getByText(/1200 entries exceeds/)).toBeTruthy();
  });

  it("shows the result stats and a download action once the export completes", async () => {
    const user = userEvent.setup();
    vi.mocked(api.createExport).mockResolvedValue(job({ status: "pending" }));
    vi.mocked(api.exportStatus).mockResolvedValue(
      job({
        status: "completed",
        progress: 100,
        processed_items: 10,
        total_items: 10,
        file_size: 2560,
        result_data: {
          journal_count: 2,
          entry_count: 10,
          media_count: 4,
          missing_media_count: 1,
        },
      }),
    );
    vi.mocked(api.signExportUrl).mockResolvedValue({
      signed_url: "https://example.test/download",
      expires_at: 0,
    });

    renderPage(<ExportPage />);
    await user.click(screen.getByRole("button", { name: "Create export" }));

    expect(await screen.findByText("10 entries")).toBeTruthy();
    expect(screen.getByText("1 media missing")).toBeTruthy();
    const link = await screen.findByRole("button", {
      name: "Download archive",
    });
    expect(link.getAttribute("href")).toBe("https://example.test/download");
  });

  it("shows vault counts and lets the format change once a vault export completes", async () => {
    const user = userEvent.setup();
    vi.mocked(api.createExport).mockResolvedValue(job({ status: "pending" }));
    vi.mocked(api.exportStatus).mockResolvedValue(
      job({
        status: "completed",
        progress: 100,
        export_format: "markdown_vault",
        result_data: { moment_count: 9, stub_count: 1, media_count: 2 },
      }),
    );
    vi.mocked(api.signExportUrl).mockResolvedValue({
      signed_url: "https://example.test/download",
      expires_at: 0,
    });

    renderPage(<ExportPage />);
    await user.click(
      await screen.findByRole("radio", { name: /Markdown vault/ }),
    );
    await user.click(screen.getByRole("button", { name: "Create export" }));

    expect(await screen.findByText("9 moments")).toBeTruthy();
    expect(screen.getByText("1 linked note")).toBeTruthy();
    const archive = screen.getByRole("radio", { name: /Journiv archive/ });
    expect(archive.hasAttribute("disabled")).toBe(false);
    expect(archive.getAttribute("aria-disabled")).not.toBe("true");
  });

  it("blocks a new export while one is still running", async () => {
    vi.mocked(api.listExports).mockResolvedValue(
      page([job({ id: "e9", status: "running", progress: 40 })]),
    );
    vi.mocked(api.exportStatus).mockResolvedValue(
      job({ id: "e9", status: "running", progress: 40 }),
    );

    renderPage(<ExportPage />);

    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: "Create export",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true),
    );
  });

  it("cancels a running export from the history after confirmation", async () => {
    const user = userEvent.setup();
    vi.mocked(api.listExports).mockResolvedValue(
      page([job({ id: "e9", status: "running", progress: 40 })]),
    );
    vi.mocked(api.exportStatus).mockResolvedValue(
      job({ id: "e9", status: "running", progress: 40 }),
    );
    vi.mocked(api.cancelExport).mockResolvedValue(
      job({ id: "e9", status: "cancelled", progress: 40 }),
    );

    renderPage(<ExportPage />);

    await user.click(
      await screen.findByRole("button", { name: "Cancel export" }),
    );
    await user.click(await screen.findByRole("button", { name: "Cancel job" }));

    await waitFor(() => expect(api.cancelExport).toHaveBeenCalledWith("e9"));
  });

  it("confirms before cancelling the in-progress export from its panel", async () => {
    const user = userEvent.setup();
    vi.mocked(api.listExports).mockResolvedValue(
      page([job({ id: "e9", status: "running", progress: 40 })]),
    );
    vi.mocked(api.exportStatus)
      .mockResolvedValueOnce(job({ id: "e9", status: "running", progress: 40 }))
      .mockResolvedValue(job({ id: "e9", status: "cancelled", progress: 40 }));
    vi.mocked(api.cancelExport).mockResolvedValue(
      job({ id: "e9", status: "cancelled", progress: 40 }),
    );

    renderPage(<ExportPage />);

    // The panel's own control, not the history row's icon button.
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    await user.click(await screen.findByRole("button", { name: "Cancel job" }));

    await waitFor(() => expect(api.cancelExport).toHaveBeenCalledWith("e9"));
    // The job is adopted so the neutral cancelled notice is shown.
    expect(await screen.findByText(/Export cancelled/)).toBeTruthy();
  });

  it("removes an export from the history after a confirmation", async () => {
    const user = userEvent.setup();
    vi.mocked(api.listExports).mockResolvedValue(
      page([job({ id: "e1", status: "completed", file_size: 1024 })]),
    );
    vi.mocked(api.deleteExport).mockResolvedValue(undefined);

    renderPage(<ExportPage />);

    await user.click(
      await screen.findByRole("button", { name: "Delete export" }),
    );
    await user.click(await screen.findByRole("button", { name: "Delete" }));

    await waitFor(() => expect(api.deleteExport).toHaveBeenCalledWith("e1"));
  });

  it.each([
    ["dialog", 1440],
    ["bottom sheet", 390],
  ])(
    "shows a previous export's details in the responsive %s",
    async (_name, width) => {
      const user = userEvent.setup();
      setTestViewportWidth(width);
      vi.mocked(api.listExports).mockResolvedValue(
        page([
          job({
            id: "e-details",
            status: "completed",
            progress: 100,
            processed_items: 9,
            total_items: 9,
            completed_at: "2026-09-06T09:01:00Z",
            file_size: 7168,
            export_format: "markdown_vault",
            result_data: {
              moment_count: 9,
              stub_count: 3,
              media_count: 4,
              missing_media_count: 1,
            },
          }),
        ]),
      );

      renderPage(<ExportPage />);

      await user.click(
        await screen.findByRole("button", { name: "View export details" }),
      );

      const details = await screen.findByRole("dialog", {
        name: "Export details",
      });
      expect(within(details).getByText("9 moments")).toBeTruthy();
      expect(within(details).getByText("3 linked notes")).toBeTruthy();
      expect(within(details).getByText("Markdown vault")).toBeTruthy();
      expect(within(details).getByText("4 media files")).toBeTruthy();
      expect(within(details).getByText("1 media file missing")).toBeTruthy();
      expect(within(details).getByText("7 KB")).toBeTruthy();
    },
  );

  it("lists a previous export's warnings and its PDF format in the details", async () => {
    const user = userEvent.setup();
    vi.mocked(api.listExports).mockResolvedValue(
      page([
        job({
          id: "e-pdf",
          status: "partial",
          export_format: "pdf",
          file_size: 2048,
          warnings: ["Skipped 'Huge': 1200 entries exceeds the limit"],
          result_data: { journal_count: 1, entry_count: 3, pdf_count: 1 },
        }),
      ]),
    );

    renderPage(<ExportPage />);

    await user.click(
      await screen.findByRole("button", { name: "View export details" }),
    );

    const details = await screen.findByRole("dialog", {
      name: "Export details",
    });
    expect(within(details).getByText("PDF")).toBeTruthy();
    expect(within(details).getByText("Completed with warnings")).toBeTruthy();
    expect(
      within(details).getByText(
        "Skipped 'Huge': 1200 entries exceeds the limit",
      ),
    ).toBeTruthy();
  });

  it("loads an older page of export jobs", async () => {
    const user = userEvent.setup();
    const cursor = "2026-01-01T00:00:00Z";
    vi.mocked(api.listExports)
      .mockResolvedValueOnce(
        page([job({ id: "e1", status: "failed" })], cursor),
      )
      .mockResolvedValueOnce(page([job({ id: "e2", status: "partial" })]));

    renderPage(<ExportPage />);

    await user.click(
      await screen.findByRole("button", { name: "Load older jobs" }),
    );

    await waitFor(() =>
      expect(api.listExports).toHaveBeenCalledWith({
        cursor_created_at: cursor,
        cursor_id: cursor,
      }),
    );
    expect(await screen.findByText("Partial")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Load older jobs" }),
    ).toBeNull();
  });

  it("shows the backend message when the server rejects an export with 503", async () => {
    const user = userEvent.setup();
    const detail =
      "Background worker broker (Redis/Valkey) is currently unreachable.";
    vi.mocked(api.createExport).mockRejectedValue(
      new ApiError(detail, { status: 503, body: { detail } }),
    );

    renderPage(<ExportPage />);

    await user.click(
      await screen.findByRole("button", { name: "Create export" }),
    );

    expect((await screen.findByRole("alert")).textContent).toContain(detail);
  });

  it("falls back to the generic message when a 503 response has an unstructured HTML body", async () => {
    const user = userEvent.setup();
    const html =
      "<html><body>503 Service Temporarily Unavailable</body></html>";
    vi.mocked(api.createExport).mockRejectedValue(
      new ApiError(html, { status: 503, body: html }),
    );

    renderPage(<ExportPage />);

    await user.click(
      await screen.findByRole("button", { name: "Create export" }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/The export couldn’t be started/);
    expect(alert.textContent).not.toContain("<html>");
  });
});
