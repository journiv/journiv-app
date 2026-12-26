import { beforeEach, expect, it, vi } from "vitest";
import { getServerUrl } from "../../platform/serverUrl";
import { forgetSharedContent } from "../editor/sharedContent";
import { connectToServer } from "./connectToServer";

vi.mock("../../api/auth/session", () => ({ forgetAccounts: vi.fn() }));
vi.mock("../../app/offline/db", () => ({
  closeOfflineDb: vi.fn(),
  offlineKv: { clear: vi.fn(async () => {}) },
}));
vi.mock("../../app/offline/offlineCache", () => ({
  teardownOfflineCache: vi.fn(),
}));
vi.mock("../../platform/openPage", () => ({ openPageAfresh: vi.fn() }));
vi.mock("../../platform/serverUrl", () => ({
  getServerUrl: vi.fn(),
  saveServerUrl: vi.fn(),
}));
vi.mock("../auth/oidc", () => ({ oidcReturnToStore: { clear: vi.fn() } }));
vi.mock("../editor/sharedContent", () => ({
  forgetSharedContent: vi.fn(async () => {}),
}));

beforeEach(() => vi.mocked(forgetSharedContent).mockClear());

const garden = "https://garden.example.com";

it.each([
  ["another server", "https://old.example.com", 1],
  ["the first server", undefined, 0],
  ["the same server", garden, 0],
])(
  "deletes waiting shares before connecting to %s: %s, %i",
  async (_, previous, times) => {
    vi.mocked(getServerUrl).mockReturnValue(previous as string);
    await connectToServer(garden);
    expect(forgetSharedContent).toHaveBeenCalledTimes(times);
  },
);
