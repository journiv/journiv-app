import { beforeEach, expect, it, vi } from "vitest";
import { sessionStore } from "../../api/auth/session";
import { getServerUrl } from "../../platform/serverUrl";
import { forgetSharedContent } from "../editor/sharedContent";
import { connectToServer } from "./connectToServer";

vi.mock("../../api/auth/session", () => ({
  forgetAccounts: vi.fn(),
  sessionStore: { getLastAccount: vi.fn() },
}));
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
  ["another server", "https://old.example.com", "robin", 1],
  ["another server after signing out", "https://old.example.com", undefined, 0],
  ["the first server", undefined, undefined, 0],
  ["the same server", garden, "robin", 0],
])(
  "connecting to %s: %s, %s, deletes shares %i times",
  async (_, previous, account, times) => {
    vi.mocked(getServerUrl).mockReturnValue(previous as string);
    vi.mocked(sessionStore.getLastAccount).mockReturnValue(account);
    await connectToServer(garden);
    expect(forgetSharedContent).toHaveBeenCalledTimes(times);
  },
);
