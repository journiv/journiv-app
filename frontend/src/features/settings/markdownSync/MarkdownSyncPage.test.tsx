import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sessionStore } from "../../../api/auth/session";
import { api } from "../../../api/client/api";
import { ApiError } from "../../../api/client/errors";
import type {
  InstanceConfigResponse,
  SyncRunListResponse,
  SyncRunResponse,
  SyncTargetResponse,
  SyncTargetStatusResponse,
} from "../../../api/generated/types.gen";
import { createAppQueryClient } from "../../../app/queryClient";
import { createAppRouter } from "../../../app/router";

vi.mock("../../../api/client/api", () => ({
  api: {
    me: vi.fn(),
    instanceConfig: vi.fn(),
    journals: vi.fn(),
    moments: vi.fn(),
    syncTargets: vi.fn(),
    createSyncTarget: vi.fn(),
    updateSyncTarget: vi.fn(),
    syncStatus: vi.fn(),
    syncRuns: vi.fn(),
    syncNow: vi.fn(),
    verifyVault: vi.fn(),
    rebuildVault: vi.fn(),
    cancelSyncRun: vi.fn(),
  },
}));

const NOW = "2026-09-13T09:00:00Z";

function config(available = true): InstanceConfigResponse {
  return {
    import_export_max_file_size_mb: 500,
    max_file_size_mb: 100,
    disable_signup: false,
    oidc_enabled: false,
    oidc_only: false,
    map_style_url: "https://tiles.openfreemap.org/styles/liberty",
    markdown_sync_available: available,
    plus: {
      available: false,
      tier: "member",
      upgrade_url: "https://journiv.com/plus",
    },
  };
}

function target(over: Partial<SyncTargetResponse> = {}): SyncTargetResponse {
  return {
    id: "t1",
    type: "filesystem",
    enabled: true,
    relative_path: "ObsidianVault",
    schedule: "manual",
    scope: "full",
    include_drafts: true,
    include_archived: true,
    include_entryless: true,
    media_mode: "copy",
    deletion_mode: "delete",
    generate_stubs: true,
    generate_base: true,
    generate_readme: true,
    config_generation: 0,
    note_count: 12,
    media_bytes: 2048,
    created_at: NOW,
    updated_at: NOW,
    ...over,
  };
}

function run(over: Partial<SyncRunResponse> = {}): SyncRunResponse {
  return {
    id: "r1",
    sync_target_id: "t1",
    status: "completed",
    trigger: "manual",
    mode: "incremental",
    progress: 100,
    total_items: 0,
    processed_items: 0,
    notes_written: 0,
    notes_skipped: 0,
    notes_moved: 0,
    notes_deleted: 0,
    media_linked: 0,
    media_copied: 0,
    media_bytes: 0,
    created_at: NOW,
    ...over,
  };
}

function status(
  over: Partial<SyncTargetStatusResponse> = {},
): SyncTargetStatusResponse {
  return { target: target(), current_run: null, last_run: null, ...over };
}

function runsPage(items: SyncRunResponse[]): SyncRunListResponse {
  return { items };
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  sessionStore.adopt({ accessToken: "a", userId: "user-1" });
  vi.mocked(api.me).mockResolvedValue({
    id: "user-1",
    email: "writer@example.com",
    name: "Writer",
    role: "user",
    is_active: true,
    is_oidc_user: false,
    created_at: NOW,
    updated_at: NOW,
  });
  vi.mocked(api.journals).mockResolvedValue([]);
  vi.mocked(api.moments).mockResolvedValue({ items: [] });
});

async function view() {
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: ["/settings/data/markdown-sync"] }),
  );
  const queryClient = createAppQueryClient();
  queryClient.setDefaultOptions({ queries: { retry: false } });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await router.load();
  return within(await screen.findByRole("dialog"));
}

describe("Settings · Markdown sync", () => {
  it("shows a StatusView when the instance has no sync root mounted", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue(config(false));
    vi.mocked(api.syncTargets).mockResolvedValue([]);

    const page = await view();

    expect(
      await page.findByText("Markdown sync isn’t enabled on this instance"),
    ).toBeTruthy();
    expect(page.queryByPlaceholderText("ObsidianVault/Journiv")).toBeNull();
  });

  it("creates a new target from the empty form", async () => {
    const user = userEvent.setup();
    vi.mocked(api.instanceConfig).mockResolvedValue(config(true));
    vi.mocked(api.syncTargets).mockResolvedValue([]);
    vi.mocked(api.createSyncTarget).mockResolvedValue(target());

    const page = await view();

    const saveButton = await page.findByRole("button", {
      name: "Turn on Markdown sync",
    });
    expect((saveButton as HTMLButtonElement).disabled).toBe(true);

    const pathInput = page.getByPlaceholderText("ObsidianVault/Journiv");
    await user.type(pathInput, "MyVault");

    await waitFor(() =>
      expect((saveButton as HTMLButtonElement).disabled).toBe(false),
    );
    await user.click(saveButton);

    await waitFor(() =>
      expect(api.createSyncTarget).toHaveBeenCalledWith(
        expect.objectContaining({
          relative_path: "MyVault",
          enabled: true,
          scope: "full",
          media_mode: "copy",
        }),
      ),
    );
  });

  it("seeds the form from an existing target and shows its Activity section", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue(config(true));
    vi.mocked(api.syncTargets).mockResolvedValue([
      target({ relative_path: "ExistingVault" }),
    ]);
    vi.mocked(api.syncStatus).mockResolvedValue(status());
    vi.mocked(api.syncRuns).mockResolvedValue(runsPage([run()]));

    const page = await view();

    expect(await page.findByDisplayValue("ExistingVault")).toBeTruthy();
    expect(await page.findByText("Activity")).toBeTruthy();
    expect(page.getByText("12 notes")).toBeTruthy();
    expect(page.getByRole("button", { name: "Save changes" })).toBeTruthy();
  });

  it("requires confirmation before turning Enabled off, and cancelling leaves it on", async () => {
    const user = userEvent.setup();
    vi.mocked(api.instanceConfig).mockResolvedValue(config(true));
    vi.mocked(api.syncTargets).mockResolvedValue([target()]);
    vi.mocked(api.syncStatus).mockResolvedValue(status());
    vi.mocked(api.syncRuns).mockResolvedValue(runsPage([]));

    const page = await view();

    const enabledSwitch = await page.findByRole("switch", {
      name: "Enabled",
    });
    expect(enabledSwitch.ariaChecked).toBe("true");

    await user.click(enabledSwitch);
    expect(await screen.findByText("Turn off Markdown sync?")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(enabledSwitch.ariaChecked).toBe("true"));

    await user.click(enabledSwitch);
    await user.click(await screen.findByRole("button", { name: "Turn off" }));
    await waitFor(() => expect(enabledSwitch.ariaChecked).toBe("false"));
    expect(
      (
        page.getByRole("button", {
          name: "Save changes",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it("triggers Sync now and Verify vault without confirmation", async () => {
    const user = userEvent.setup();
    vi.mocked(api.instanceConfig).mockResolvedValue(config(true));
    vi.mocked(api.syncTargets).mockResolvedValue([target()]);
    vi.mocked(api.syncStatus).mockResolvedValue(status());
    vi.mocked(api.syncRuns).mockResolvedValue(runsPage([]));
    vi.mocked(api.syncNow).mockResolvedValue(run({ trigger: "manual" }));
    vi.mocked(api.verifyVault).mockResolvedValue(
      run({ trigger: "verify", mode: "verify" }),
    );

    const page = await view();

    await user.click(await page.findByRole("button", { name: "Sync now" }));
    await waitFor(() => expect(api.syncNow).toHaveBeenCalledWith("t1"));

    await user.click(page.getByRole("button", { name: "Verify vault" }));
    await waitFor(() => expect(api.verifyVault).toHaveBeenCalledWith("t1"));
  });

  it("refreshes the target's totals when a run finishes", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue(config(true));
    vi.mocked(api.syncTargets)
      .mockResolvedValueOnce([target({ note_count: 0 })])
      .mockResolvedValue([target({ note_count: 302 })]);
    vi.mocked(api.syncStatus)
      .mockResolvedValueOnce(
        status({ current_run: run({ status: "running", progress: 40 }) }),
      )
      .mockResolvedValue(status({ last_run: run() }));
    vi.mocked(api.syncRuns).mockResolvedValue(runsPage([]));

    const page = await view();

    expect(await page.findByText("0 notes")).toBeTruthy();
    expect(
      await page.findByText("302 notes", {}, { timeout: 4000 }),
    ).toBeTruthy();
  });

  it("explains that a turned-off target can't sync", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue(config(true));
    vi.mocked(api.syncTargets).mockResolvedValue([target({ enabled: false })]);
    vi.mocked(api.syncStatus).mockResolvedValue(status());
    vi.mocked(api.syncRuns).mockResolvedValue(runsPage([]));

    const page = await view();

    const syncButton = await page.findByRole("button", { name: "Sync now" });
    expect((syncButton as HTMLButtonElement).disabled).toBe(true);
    expect(
      page.getByText("Markdown sync is turned off. Turn it on above to sync."),
    ).toBeTruthy();
  });

  it("marks a sync that finished with warnings", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue(config(true));
    vi.mocked(api.syncTargets).mockResolvedValue([
      target({ last_success_at: NOW }),
    ]);
    vi.mocked(api.syncStatus).mockResolvedValue(
      status({ last_run: run({ status: "partial" }) }),
    );
    vi.mocked(api.syncRuns).mockResolvedValue(runsPage([]));

    const page = await view();

    expect(await page.findByText("Synced with warnings")).toBeTruthy();
  });

  it("says when settings changed since the last sync", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue(config(true));
    vi.mocked(api.syncTargets).mockResolvedValue([
      target({ last_success_at: NOW, settings_pending_sync: true }),
    ]);
    vi.mocked(api.syncStatus).mockResolvedValue(
      status({ last_run: run({ status: "completed" }) }),
    );
    vi.mocked(api.syncRuns).mockResolvedValue(runsPage([]));

    const page = await view();

    expect(await page.findByText("Settings changed")).toBeTruthy();
    expect(
      page.getByText(
        "Your settings changed since then. They apply at the next sync.",
      ),
    ).toBeTruthy();
  });

  it("shows the server's reason when a save is refused", async () => {
    const user = userEvent.setup();
    vi.mocked(api.instanceConfig).mockResolvedValue(config(true));
    vi.mocked(api.syncTargets).mockResolvedValue([target()]);
    vi.mocked(api.syncStatus).mockResolvedValue(status());
    vi.mocked(api.syncRuns).mockResolvedValue(runsPage([]));
    vi.mocked(api.updateSyncTarget).mockRejectedValue(
      new ApiError("Another sync target already uses this folder.", {
        status: 400,
      }),
    );

    const page = await view();

    const pathInput = await page.findByDisplayValue("ObsidianVault");
    await user.clear(pathInput);
    await user.type(pathInput, "Taken");
    await user.click(page.getByRole("button", { name: "Save changes" }));

    expect(
      await page.findByText("Another sync target already uses this folder."),
    ).toBeTruthy();
  });

  it("requires confirmation stating the cost before Rebuild vault runs", async () => {
    const user = userEvent.setup();
    vi.mocked(api.instanceConfig).mockResolvedValue(config(true));
    vi.mocked(api.syncTargets).mockResolvedValue([
      target({ note_count: 20100 }),
    ]);
    vi.mocked(api.syncStatus).mockResolvedValue(
      status({ target: target({ note_count: 20100 }) }),
    );
    vi.mocked(api.syncRuns).mockResolvedValue(runsPage([]));
    vi.mocked(api.rebuildVault).mockResolvedValue(
      run({ trigger: "rebuild", mode: "full" }),
    );

    const page = await view();

    await user.click(
      await page.findByRole("button", { name: "Rebuild vault" }),
    );
    expect(await screen.findByText("Rebuild the vault?")).toBeTruthy();
    expect(screen.getByText(/rewrites all 20,100 notes/)).toBeTruthy();

    const dialog = within(
      await screen.findByRole("alertdialog", { name: "Rebuild the vault?" }),
    );
    await user.click(dialog.getByRole("button", { name: "Rebuild vault" }));
    await waitFor(() => expect(api.rebuildVault).toHaveBeenCalledWith("t1"));
  });

  it("shows the running progress and cancels an active run", async () => {
    const user = userEvent.setup();
    vi.mocked(api.instanceConfig).mockResolvedValue(config(true));
    vi.mocked(api.syncTargets).mockResolvedValue([target()]);
    const activeRun = run({
      status: "running",
      progress: 40,
      total_items: 10,
      processed_items: 4,
    });
    vi.mocked(api.syncStatus).mockResolvedValue(
      status({ current_run: activeRun }),
    );
    vi.mocked(api.syncRuns).mockResolvedValue(runsPage([activeRun]));
    vi.mocked(api.cancelSyncRun).mockResolvedValue(
      run({ status: "cancelled" }),
    );

    const page = await view();

    expect(await page.findByText("4 of 10 items")).toBeTruthy();
    await user.click(page.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(api.cancelSyncRun).toHaveBeenCalledWith("t1"));
  });

  it("shows Stopping… while a cancelled run's worker winds down", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue(config(true));
    vi.mocked(api.syncTargets).mockResolvedValue([target()]);
    const stoppingRun = run({ status: "running", cancel_requested: true });
    vi.mocked(api.syncStatus).mockResolvedValue(
      status({ current_run: stoppingRun }),
    );
    vi.mocked(api.syncRuns).mockResolvedValue(runsPage([stoppingRun]));

    const page = await view();

    const button = await page.findByRole("button", { name: "Stopping…" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows only the latest action's failure", async () => {
    const user = userEvent.setup();
    vi.mocked(api.instanceConfig).mockResolvedValue(config(true));
    vi.mocked(api.syncTargets).mockResolvedValue([target()]);
    vi.mocked(api.syncStatus).mockResolvedValue(status());
    vi.mocked(api.syncRuns).mockResolvedValue(runsPage([]));
    vi.mocked(api.syncNow).mockRejectedValue(
      new ApiError("A sync run is already in progress for this target", {
        status: 409,
        body: { detail: "A sync run is already in progress for this target" },
      }),
    );
    vi.mocked(api.verifyVault).mockResolvedValue(
      run({ trigger: "verify", mode: "verify" }),
    );

    const page = await view();

    await user.click(await page.findByRole("button", { name: "Sync now" }));
    expect(
      await page.findByText(
        "A sync run is already in progress for this target",
      ),
    ).toBeTruthy();
    await user.click(page.getByRole("button", { name: "Verify vault" }));
    await waitFor(() =>
      expect(
        page.queryByText("A sync run is already in progress for this target"),
      ).toBeNull(),
    );
  });

  it("offers a retry when the journals can't be loaded", async () => {
    const user = userEvent.setup();
    vi.mocked(api.instanceConfig).mockResolvedValue(config(true));
    vi.mocked(api.syncTargets).mockResolvedValue([target()]);
    vi.mocked(api.syncStatus).mockResolvedValue(status());
    vi.mocked(api.syncRuns).mockResolvedValue(runsPage([]));
    vi.mocked(api.journals).mockRejectedValue(new Error("offline"));

    const page = await view();

    await user.click(
      await page.findByRole("radio", { name: /Choose journals/ }),
    );
    expect(
      await page.findByText("Your journals couldn’t be loaded."),
    ).toBeTruthy();
    expect(page.queryByText("You have no journals to sync.")).toBeNull();
  });

  it("never marks an invalid folder as allowed", async () => {
    const user = userEvent.setup();
    vi.mocked(api.instanceConfig).mockResolvedValue(config(true));
    vi.mocked(api.syncTargets).mockResolvedValue([]);

    const page = await view();

    await user.type(
      await page.findByPlaceholderText("ObsidianVault/Journiv"),
      "../escape",
    );
    expect(page.queryByText("Inside the allowed folder")).toBeNull();
  });

  it("hides Markdown sync from the settings list when it isn't set up", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue(config(false));
    vi.mocked(api.syncTargets).mockResolvedValue([]);

    const page = await view();

    await page.findByText("Markdown sync isn’t enabled on this instance");
    const nav = page.getAllByRole("navigation", { name: "Settings sections" });
    for (const list of nav) {
      expect(
        within(list).queryByRole("link", { name: "Markdown sync" }),
      ).toBeNull();
    }
  });

  it("keeps an edit made while a new sync was being created", async () => {
    const user = userEvent.setup();
    vi.mocked(api.instanceConfig).mockResolvedValue(config(true));
    vi.mocked(api.syncTargets)
      .mockResolvedValueOnce([])
      .mockResolvedValue([target({ relative_path: "First" })]);
    vi.mocked(api.syncStatus).mockResolvedValue(status());
    vi.mocked(api.syncRuns).mockResolvedValue(runsPage([]));
    let finishCreate: (value: SyncTargetResponse) => void = () => {};
    vi.mocked(api.createSyncTarget).mockReturnValue(
      new Promise((resolve) => {
        finishCreate = resolve;
      }),
    );

    const page = await view();
    const pathInput = await page.findByPlaceholderText("ObsidianVault/Journiv");
    await user.type(pathInput, "First");
    await user.click(
      page.getByRole("button", { name: "Turn on Markdown sync" }),
    );
    await user.clear(pathInput);
    await user.type(pathInput, "Second");
    finishCreate(target({ relative_path: "First" }));

    await page.findByRole("button", { name: "Sync now" });
    expect((pathInput as HTMLInputElement).value).toBe("Second");
  });
});
