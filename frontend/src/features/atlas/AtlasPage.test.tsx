import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { resetServerUrlForTests } from "../../platform/serverUrl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sessionStore } from "../../api/auth/session";
import { api } from "../../api/client/api";
import { ApiError } from "../../api/client/errors";
import type {
  InstanceConfigResponse,
  PlusCapability,
  UserResponse,
} from "../../api/generated/types.gen";
import { createAppQueryClient } from "../../app/queryClient";
import { createAppRouter } from "../../app/router";

vi.mock("../../api/client/api", () => ({
  api: {
    me: vi.fn(),
    journals: vi.fn(),
    instanceConfig: vi.fn(),
    atlasMap: vi.fn(),
    atlasPlaces: vi.fn(),
    atlasPlaceDetail: vi.fn(),
    batchSignMedia: vi.fn(),
  },
}));

// Keep maplibre-gl (WebGL) out of the test entirely — the map body is stubbed.
// It hands `onStyleLoad` a fake map, so camera moves can be asserted.
const fakeMap = vi.hoisted(() => ({
  jumpTo: vi.fn(),
  once: vi.fn(),
  getStyle: () => ({ layers: [] }),
}));
vi.mock("../../components/ui/map", async () => {
  const { useEffect } = await import("react");
  return {
    MapGL: ({
      children,
      label,
      onStyleLoad,
    }: {
      children?: React.ReactNode;
      label: string;
      onStyleLoad?: (map: unknown) => void;
    }) => {
      // biome-ignore lint/correctness/useExhaustiveDependencies: once, like the real `style.load`.
      useEffect(() => onStyleLoad?.(fakeMap), []);
      return (
        <section data-testid="map-gl" aria-label={label}>
          {children}
        </section>
      );
    },
    useMapGL: () => null,
  };
});
// Drive the peek/reader flow without WebGL: expose `onPeek` as buttons.
// `?sel=` is UUID-validated by `validateAtlasSearch`, so these must be real.
const M1 = "3f0e6a1c-9b2d-4c7a-8e1f-2a3b4c5d6e70";
const M2 = "3f0e6a1c-9b2d-4c7a-8e1f-2a3b4c5d6e71";
const CLUSTER: Array<Record<string, unknown>> = [
  {
    moment_id: M1,
    lat: 1,
    lng: 2,
    logged_at_utc: "2026-05-01T10:00:00",
    logged_timezone: "UTC",
    media_item_count: 0,
    representative_media_id: null,
    label: "Kraków",
    journal_id: null,
  },
  {
    moment_id: M2,
    lat: 1,
    lng: 2,
    logged_at_utc: "2026-05-02T10:00:00",
    logged_timezone: "UTC",
    media_item_count: 0,
    representative_media_id: null,
    label: "Kraków",
    journal_id: null,
  },
];
/** Filled by the test that needs a cluster bigger than one page. */
const big: { points: unknown[] } = { points: [] };
vi.mock("./AtlasMarkers", () => ({
  ATLAS_MAX_ZOOM: 19,
  AtlasMarkers: ({ onPeek }: { onPeek: (points: unknown[]) => void }) => (
    <>
      <button type="button" onClick={() => onPeek(CLUSTER)}>
        fake-cluster
      </button>
      <button type="button" onClick={() => onPeek([CLUSTER[0]])}>
        fake-pin
      </button>
      <button type="button" onClick={() => onPeek(big.points)}>
        fake-big-cluster
      </button>
    </>
  ),
}));

// The Places map needs a live maplibre instance; the split-view UX is covered
// by its own state, so stub it out of the page test.
vi.mock("./AtlasPlacesMap", () => ({
  AtlasPlacesMap: () => <div data-testid="places-map" />,
}));

// The reader body reuses well-covered display components; here we only assert
// the map ↔ list ↔ panel state machine, so stub the panel.
vi.mock("./AtlasReaderPanel", () => ({
  AtlasReaderPanel: ({
    momentId,
    siblings,
    onBack,
    onSelectSibling,
  }: {
    momentId: string;
    siblings: unknown[];
    onBack: () => void;
    onSelectSibling: (id: string) => void;
  }) => (
    <aside
      data-testid="reader-panel"
      data-moment={momentId}
      data-siblings={siblings.length}
    >
      <button type="button" onClick={onBack}>
        panel-back
      </button>
      <button type="button" onClick={() => onSelectSibling(M2)}>
        panel-next
      </button>
    </aside>
  ),
}));

const now = "2026-08-28T09:00:00Z";
const user: UserResponse = {
  id: "u1",
  email: "w@example.com",
  name: "W",
  role: "user",
  is_active: true,
  created_at: now,
  updated_at: now,
};

function config(plus: PlusCapability): InstanceConfigResponse {
  return {
    import_export_max_file_size_mb: 100,
    max_file_size_mb: 50,
    disable_signup: false,
    oidc_enabled: false,
    oidc_only: false,
    map_style_url: "https://tiles.openfreemap.org/styles/liberty",
    map_style_url_dark: null,
    plus,
  };
}

const MEMBER: PlusCapability = {
  available: true,
  tier: "member",
  upgrade_url: "https://journiv.com/plus",
};
const SUPPORTER: PlusCapability = { ...MEMBER, tier: "supporter" };
const UNBUILT: PlusCapability = { ...MEMBER, available: false };

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  sessionStore.adopt({ accessToken: "a", userId: "u1" });
  vi.mocked(api.me).mockResolvedValue(user);
  vi.mocked(api.journals).mockResolvedValue([]);
  vi.mocked(api.instanceConfig).mockResolvedValue(config(SUPPORTER));
  vi.mocked(api.atlasMap).mockResolvedValue({
    generated_at: now,
    truncated: false,
    points: [],
  });
  vi.mocked(api.atlasPlaces).mockResolvedValue({
    generated_at: now,
    named: [],
    unnamed: [],
  });
  vi.mocked(api.batchSignMedia).mockResolvedValue({ results: [], errors: [] });
});

async function view(path = "/atlas?tab=map") {
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: [path] }),
  );
  const queryClient = createAppQueryClient();
  queryClient.setDefaultOptions({ queries: { retry: false } });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await router.load();
  return router;
}

describe("AtlasPage — Plus gating", () => {
  it("shows the upsell when Plus is available but not licensed", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue(config(MEMBER));
    await view();
    expect(await screen.findByText("Map is part of Journiv Plus")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Learn about Plus" })
        .getAttribute("href"),
    ).toBe("https://journiv.com/plus");
    expect(api.atlasMap).not.toHaveBeenCalled();
    // On a phone this button is the only way to the rest of the app.
    expect(
      screen.getByRole("button", { name: "Open navigation" }),
    ).toBeTruthy();
  });

  it("shows the not-in-this-build state, without a call to action", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue(config(UNBUILT));
    await view();
    expect(
      await screen.findByText("The map isn’t available on this server"),
    ).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Learn about Plus" })).toBeNull();
  });

  it.each([MEMBER, UNBUILT])(
    "says nothing about Plus in a store build (%j)",
    async (plus) => {
      vi.stubGlobal("Capacitor", { isNativePlatform: () => true });
      resetServerUrlForTests("https://journal.example.com");
      vi.mocked(api.instanceConfig).mockResolvedValue(config(plus));
      await view();
      expect(
        await screen.findByText("The map isn’t available on this server"),
      ).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/Plus/);
      vi.unstubAllGlobals();
      resetServerUrlForTests();
    },
  );

  it("a failed capability check is an error with a retry, not a missing feature", async () => {
    vi.mocked(api.instanceConfig).mockRejectedValue(
      new ApiError("down", { status: 500 }),
    );
    await view();
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByText(/isn’t available on this server/)).toBeNull();

    vi.mocked(api.atlasMap).mockResolvedValue({
      generated_at: now,
      truncated: false,
      points: CLUSTER as never,
    });
    vi.mocked(api.instanceConfig).mockResolvedValue(config(SUPPORTER));
    await userEvent.click(retry);
    expect(await screen.findByTestId("map-gl")).toBeTruthy();
  });
});

describe("AtlasPage — supporter", () => {
  it("renders the map body and fetches the points once", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue(config(SUPPORTER));
    vi.mocked(api.atlasMap).mockResolvedValue({
      generated_at: now,
      truncated: false,
      points: CLUSTER as never,
    });
    await view();
    await screen.findByRole("heading", { name: "Map", level: 1 });
    expect(await screen.findByTestId("map-gl")).toBeTruthy();
    await waitFor(() => expect(api.atlasMap).toHaveBeenCalledTimes(1));
    expect(api.atlasMap).toHaveBeenCalledWith({
      journal_id: undefined,
      start_date: undefined,
      end_date: undefined,
    });
  });

  it("shows the empty state when there are no located moments", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue(config(SUPPORTER));
    vi.mocked(api.atlasMap).mockResolvedValue({
      generated_at: now,
      truncated: false,
      points: [],
    });
    await view();
    expect(await screen.findByText("No located moments yet")).toBeTruthy();
  });

  it("keeps the filters usable when they match nothing", async () => {
    await view("/atlas?tab=map&from=2026-01-01&to=2026-01-31");
    expect(await screen.findByText("No moments match")).toBeTruthy();
    expect(screen.queryByText("No located moments yet")).toBeNull();
    expect(screen.getByTestId("map-gl")).toBeTruthy();
  });

  it("says so when only the newest moments fit on the map", async () => {
    vi.mocked(api.atlasMap).mockResolvedValue({
      generated_at: now,
      truncated: true,
      points: CLUSTER as never,
    });
    await view();
    expect(
      await screen.findByText(/Showing your newest 2 moments/),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/Showing your newest/)).toBeNull();
  });

  it("lists a big cluster a page at a time, and signs only what it shows", async () => {
    const many = Array.from({ length: 60 }, (_, index) => ({
      ...CLUSTER[0],
      moment_id: `m${index}`,
      label: `Spot ${index}`,
      media_item_count: 1,
      representative_media_id: `media-${index}`,
    }));
    vi.mocked(api.atlasMap).mockResolvedValue({
      generated_at: now,
      truncated: false,
      points: many as never,
    });
    big.points = many;
    await view();
    await userEvent.click(await screen.findByText("fake-big-cluster"));
    expect(await screen.findByText("60 moments")).toBeTruthy();
    expect(screen.getByText("Spot 49")).toBeTruthy();
    expect(screen.queryByText("Spot 50")).toBeNull();
    const signed = () =>
      JSON.stringify(vi.mocked(api.batchSignMedia).mock.calls);
    await waitFor(() => expect(signed()).toContain("media-49"));
    expect(signed()).not.toContain("media-50");

    await userEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(await screen.findByText("Spot 59")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("keeps the map when switching to Places and back", async () => {
    vi.mocked(api.atlasMap).mockResolvedValue({
      generated_at: now,
      truncated: false,
      points: CLUSTER as never,
    });
    const router = await view();
    const map = await screen.findByTestId("map-gl");

    await router.navigate({ to: "/atlas", search: { tab: "places" } });
    expect(await screen.findByText("No places yet")).toBeTruthy();
    expect(map.isConnected).toBe(true);
    expect(map.closest("[hidden]")).not.toBeNull();

    await router.navigate({ to: "/atlas", search: { tab: "map" } });
    await waitFor(() => expect(map.closest("[hidden]")).toBeNull());
    expect(screen.getByTestId("map-gl")).toBe(map);
    expect(api.atlasMap).toHaveBeenCalledTimes(1);
  });

  it("moves the kept map to a place shown from Places", async () => {
    vi.mocked(api.atlasMap).mockResolvedValue({
      generated_at: now,
      truncated: false,
      points: CLUSTER as never,
    });
    const router = await view("/atlas?tab=map&c=10,20,5");
    await screen.findByTestId("map-gl");
    await router.navigate({ to: "/atlas", search: { tab: "places" } });
    await screen.findByText("No places yet");
    fakeMap.jumpTo.mockClear();

    // "Show … on the map" replaces the URL with the place's camera.
    await router.navigate({
      to: "/atlas",
      search: { tab: "map", c: "38.71180,-9.12950,14.00" },
      replace: true,
    });
    await waitFor(() =>
      expect(fakeMap.jumpTo).toHaveBeenCalledWith({
        center: [-9.1295, 38.7118],
        zoom: 14,
      }),
    );
  });

  it("closes the reading panel while the map is hidden", async () => {
    vi.mocked(api.atlasMap).mockResolvedValue({
      generated_at: now,
      truncated: false,
      points: CLUSTER as never,
    });
    const router = await view(`/atlas?tab=map&sel=${M1}`);
    expect(await screen.findByTestId("reader-panel")).toBeTruthy();
    // Its keys are page-wide, so a hidden panel must not stay mounted.
    await router.navigate({ to: "/atlas", search: { tab: "places" } });
    await screen.findByText("No places yet");
    expect(screen.queryByTestId("reader-panel")).toBeNull();
  });

  it("a hidden tab does not follow filter changes", async () => {
    const router = await view("/atlas?tab=places");
    await waitFor(() => expect(api.atlasPlaces).toHaveBeenCalledTimes(1));
    await router.navigate({ to: "/atlas", search: { tab: "map" } });
    await waitFor(() => expect(api.atlasMap).toHaveBeenCalledTimes(1));
    await router.navigate({
      to: "/atlas",
      search: { tab: "map", from: "2026-01-01", to: "2026-01-31" },
    });
    await waitFor(() => expect(api.atlasMap).toHaveBeenCalledTimes(2));
    expect(api.atlasPlaces).toHaveBeenCalledTimes(1);
  });

  it("Places tab fetches places, not map points", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue(config(SUPPORTER));
    await view("/atlas?tab=places");
    await waitFor(() => expect(api.atlasPlaces).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("No places yet")).toBeTruthy();
    expect(api.atlasMap).not.toHaveBeenCalled();
  });

  it("renders named places and a separate Unnamed locations section", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue(config(SUPPORTER));
    vi.mocked(api.atlasPlaces).mockResolvedValue({
      generated_at: now,
      named: [
        {
          key: "p1_a",
          label: "Kraków",
          street: null,
          locality: "Kraków",
          admin_area: "Lesser Poland",
          country: "Poland",
          moment_count: 6,
          media_item_count: 3,
          moments_with_media_count: 2,
          first_logged_date: "2026-05-01",
          last_logged_date: "2026-05-06",
          centroid_lat: 50.06,
          centroid_lng: 19.94,
          representative_media_id: null,
        },
      ],
      unnamed: [
        {
          key: "u1_b",
          approx_label: "Near 38.74, -9.19",
          moment_count: 2,
          media_item_count: 0,
          moments_with_media_count: 0,
          first_logged_date: "2026-01-02",
          last_logged_date: "2026-01-02",
          centroid_lat: 38.74,
          centroid_lng: -9.19,
          representative_media_id: null,
        },
      ],
    });
    await view("/atlas?tab=places");
    expect(await screen.findByText("Kraków")).toBeTruthy();
    expect(screen.getByText("Lesser Poland · Poland")).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Unnamed locations" }),
    ).toBeTruthy();
    expect(screen.getByText("Near 38.74, -9.19")).toBeTruthy();
    // The row opens the Place detail…
    expect(
      screen.getByRole("link", { name: /^Kraków/ }).getAttribute("href"),
    ).toContain("/atlas/places/p1_a");
    // …and carries a "Show on map" shortcut to the Map tab, centred there.
    const toMap = screen
      .getByRole("link", { name: "Show Kraków on the map" })
      .getAttribute("href");
    expect(toMap).toContain("tab=map");
    expect(toMap).toContain("c=");
  });

  it("the Map / Places switch moves tab in the URL", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue(config(SUPPORTER));
    const router = await view("/atlas?tab=map");
    await screen.findByRole("heading", { name: "Map", level: 1 });
    await userEvent.click(screen.getByRole("link", { name: "Places" }));
    await waitFor(() =>
      expect(router.state.location.search.tab).toBe("places"),
    );
  });

  it("a 403 from the points endpoint falls back to the locked message", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue(config(SUPPORTER));
    vi.mocked(api.atlasMap).mockRejectedValue(
      new ApiError("plus_tier_required", { status: 403 }),
    );
    await view();
    expect(await screen.findByText("Map is unavailable")).toBeTruthy();
  });

  it("a 413 from Places says to narrow the filters and offers no retry", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue(config(SUPPORTER));
    vi.mocked(api.atlasPlaces).mockRejectedValue(
      new ApiError("atlas_filter_too_broad", { status: 413 }),
    );
    await view("/atlas?tab=places");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Too many places to list at once",
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("cluster → pick a moment → reader panel, and Back returns to the list", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue(config(SUPPORTER));
    vi.mocked(api.atlasMap).mockResolvedValue({
      generated_at: now,
      truncated: false,
      points: CLUSTER as never,
    });
    const router = await view("/atlas?tab=map");
    await screen.findByRole("heading", { name: "Map", level: 1 });

    // A coincident cluster opens the list, no `sel` in the URL.
    await userEvent.click(await screen.findByText("fake-cluster"));
    expect(await screen.findByText("2 moments")).toBeTruthy();
    expect(router.state.location.search.sel).toBeUndefined();

    // Picking a row opens the panel for that moment, with the list as siblings.
    const firstRow = screen
      .getAllByText("Kraków")
      .map((el) => el.closest("button"))
      .find(Boolean);
    await userEvent.click(firstRow as HTMLElement);
    const panel = await screen.findByTestId("reader-panel");
    expect(panel.getAttribute("data-moment")).toBe(M1);
    expect(panel.getAttribute("data-siblings")).toBe("2");
    await waitFor(() => expect(router.state.location.search.sel).toBe(M1));
    expect(screen.queryByText("2 moments")).toBeNull();

    // The stepper moves within the set without leaving the panel.
    await userEvent.click(screen.getByText("panel-next"));
    await waitFor(() => expect(router.state.location.search.sel).toBe(M2));

    // Back drops `sel`; the list (peek state) reappears.
    await userEvent.click(screen.getByText("panel-back"));
    expect(await screen.findByText("2 moments")).toBeTruthy();
    await waitFor(() =>
      expect(router.state.location.search.sel).toBeUndefined(),
    );
  });

  it("a lone pin opens the reader panel directly, with no list", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue(config(SUPPORTER));
    vi.mocked(api.atlasMap).mockResolvedValue({
      generated_at: now,
      truncated: false,
      points: CLUSTER as never,
    });
    const router = await view("/atlas?tab=map");
    await screen.findByRole("heading", { name: "Map", level: 1 });

    await userEvent.click(await screen.findByText("fake-pin"));
    const panel = await screen.findByTestId("reader-panel");
    expect(panel.getAttribute("data-moment")).toBe(M1);
    expect(panel.getAttribute("data-siblings")).toBe("1");
    expect(screen.queryByText("1 moment")).toBeNull();
    await waitFor(() => expect(router.state.location.search.sel).toBe(M1));

    // Back goes straight to the bare map — no orphan one-row list.
    await userEvent.click(screen.getByText("panel-back"));
    await waitFor(() =>
      expect(router.state.location.search.sel).toBeUndefined(),
    );
    expect(screen.queryByTestId("reader-panel")).toBeNull();
  });

  it("opens the reader panel from a ?sel= deep link", async () => {
    vi.mocked(api.instanceConfig).mockResolvedValue(config(SUPPORTER));
    await view("/atlas?tab=map&sel=3f0e6a1c-9b2d-4c7a-8e1f-2a3b4c5d6e7f");
    const panel = await screen.findByTestId("reader-panel");
    expect(panel.getAttribute("data-moment")).toBe(
      "3f0e6a1c-9b2d-4c7a-8e1f-2a3b4c5d6e7f",
    );
    expect(panel.getAttribute("data-siblings")).toBe("0");
  });

  it("a filter change drops the open moment and the list it came from", async () => {
    vi.mocked(api.atlasMap).mockResolvedValue({
      generated_at: now,
      truncated: false,
      points: CLUSTER as never,
    });
    const router = await view();
    await userEvent.click(await screen.findByText("fake-cluster"));
    await userEvent.click(
      (await screen.findAllByText("Kraków"))
        .map((el) => el.closest("button"))
        .find(Boolean) as HTMLElement,
    );
    await screen.findByTestId("reader-panel");

    await userEvent.selectOptions(
      screen.getByLabelText("Filter by date range"),
      "30d",
    );
    await waitFor(() =>
      expect(screen.queryByTestId("reader-panel")).toBeNull(),
    );
    expect(router.state.location.search.sel).toBeUndefined();
    expect(screen.queryByText("2 moments")).toBeNull();
    const { from, to } = router.state.location.search;
    const days = (Date.parse(to ?? "") - Date.parse(from ?? "")) / 86_400_000;
    expect(days + 1).toBe(30);
  });
});

describe("AtlasPlaceDetailPage", () => {
  const row = (id: string, title: string) => ({
    moment_id: id,
    logged_at_utc: "2026-05-01T10:00:00Z",
    logged_timezone: "UTC",
    logged_date_tz: "2026-05-01",
    title,
    lead: null,
    kind: "entry",
    media_item_count: 0,
    representative_media_id: null,
    journal_id: null,
  });
  const page = (moment: ReturnType<typeof row>, more: boolean) => ({
    place: {
      key: "u1_b",
      approx_label: "Near 12.34, -56.78",
      moment_count: 2,
      media_item_count: 0,
      moments_with_media_count: 0,
      first_logged_date: "2026-05-01",
      last_logged_date: "2026-05-01",
      centroid_lat: 12.34,
      centroid_lng: -56.78,
      representative_media_id: null,
    },
    moments: [moment],
    next_cursor_logged_at_utc: more ? "2026-05-01T10:00:00Z" : null,
    next_cursor_id: more ? M1 : null,
  });

  it("keeps the loaded moments when the next page fails, and retries that page", async () => {
    vi.mocked(api.atlasPlaceDetail)
      .mockResolvedValueOnce(page(row(M1, "First one"), true) as never)
      .mockRejectedValueOnce(new ApiError("down", { status: 400 }))
      .mockResolvedValueOnce(page(row(M2, "Second one"), false) as never);

    await view("/atlas/places/u1_b");
    await screen.findByText("First one");
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByText("First one")).toBeTruthy();

    await userEvent.click(retry);
    expect(await screen.findByText("Second one")).toBeTruthy();
    expect(screen.getByText("First one")).toBeTruthy();
    expect(api.atlasPlaceDetail).toHaveBeenCalledTimes(3);
  });

  it("a later page with too many moments asks for a narrower filter", async () => {
    vi.mocked(api.atlasPlaceDetail)
      .mockResolvedValueOnce(page(row(M1, "First one"), true) as never)
      .mockRejectedValueOnce(
        new ApiError("atlas_filter_too_broad", { status: 413 }),
      );
    await view("/atlas/places/u1_b");
    await userEvent.click(
      await screen.findByRole("button", { name: "Load more" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Too many moments to open this place",
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});
