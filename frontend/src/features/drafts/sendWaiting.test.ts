import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetSessionForTests, sessionStore } from "../../api/auth/session";
import { api } from "../../api/client/api";
import { ApiError } from "../../api/client/errors";
import { draftRepository, type EditorDraftV1 } from "../editor/draftRepository";
import { sendWaiting } from "./sendWaiting";

vi.mock("../../api/client/api", () => ({
  api: { createMoment: vi.fn(), updateMoment: vi.fn() },
}));

const never = () => false;

function waiting(id: string, userId = "user-1"): EditorDraftV1 {
  return {
    key: `${userId}:new:${id}`,
    userId,
    localDraftId: id,
    journalId: "journal-1",
    title: id,
    contentDelta: { ops: [{ insert: `${id}\n` }] } as never,
    modifiedAt: `2026-12-27T10:00:0${id.length}Z`,
    dirty: true,
    send: {
      key: `key-${id}`,
      waiting: true,
      body: JSON.stringify({ entry: { title: id }, logged_at_utc: "x" }),
    },
  };
}
const left = async (userId = "user-1") =>
  (await draftRepository.listForUser(userId)).map((record) => record.title);

beforeEach(() => {
  sessionStore.adopt({ accessToken: "token", userId: "user-1" });
  vi.mocked(api.createMoment)
    .mockReset()
    .mockResolvedValue({ id: "moment-1", entry: { id: "entry-1" } } as never);
});
afterEach(async () => {
  for (const userId of ["user-1", "user-2"])
    await draftRepository.deleteForUser(userId);
  resetSessionForTests();
});

it("sends what is waiting, oldest first, and then forgets it", async () => {
  await draftRepository.write(waiting("bb"));
  await draftRepository.write(waiting("a"));
  await draftRepository.write({ ...waiting("ccc"), send: undefined });
  expect(await sendWaiting("user-1", never)).toEqual({ sent: 2, refused: 0 });
  expect(vi.mocked(api.createMoment).mock.calls.map(([, key]) => key)).toEqual([
    "key-a",
    "key-bb",
  ]);
  // An ordinary draft is not finished, so it stays.
  expect(await left()).toEqual(["ccc"]);
});

it("keeps everything when there is no answer", async () => {
  await draftRepository.write(waiting("a"));
  await draftRepository.write(waiting("bb"));
  vi.mocked(api.createMoment).mockRejectedValue(new ApiError("offline"));
  expect(await sendWaiting("user-1", never)).toEqual({ sent: 0, refused: 0 });
  expect(api.createMoment).toHaveBeenCalledTimes(1);
  expect(await draftRepository.listForUser("user-1")).toEqual([
    waiting("a"),
    waiting("bb"),
  ]);
});

it("keeps a refused entry as a draft with a new key, and sends the others", async () => {
  await draftRepository.write(waiting("a"));
  await draftRepository.write(waiting("bb"));
  vi.mocked(api.createMoment).mockRejectedValueOnce(
    new ApiError("gone", { status: 404 }),
  );
  expect(await sendWaiting("user-1", never)).toEqual({ sent: 1, refused: 1 });
  const [kept] = await draftRepository.listForUser("user-1");
  expect(kept.title).toBe("a");
  expect(kept.send).toEqual({ key: expect.any(String), refused: true });
  expect(kept.send?.key).not.toBe("key-a");
  expect(await sendWaiting("user-1", never)).toEqual({ sent: 0, refused: 0 });
});

it("leaves alone an entry that is open, and another account's", async () => {
  await draftRepository.write(waiting("a"));
  await draftRepository.write(waiting("bb", "user-2"));
  await sendWaiting("user-1", (id) => id === "a");
  await sendWaiting("user-2", never);
  expect(api.createMoment).not.toHaveBeenCalled();
  expect(await left("user-2")).toEqual(["bb"]);
});

it("stops when the account signs out in between", async () => {
  await draftRepository.write(waiting("a"));
  await draftRepository.write(waiting("bb"));
  vi.mocked(api.createMoment).mockImplementationOnce(async () => {
    sessionStore.clear();
    return { id: "moment-1" } as never;
  });
  await sendWaiting("user-1", never);
  expect(api.createMoment).toHaveBeenCalledTimes(1);
  expect(await left()).toEqual(["bb"]);
});

it("leaves out an entry deleted while the one before it was sent", async () => {
  await draftRepository.write(waiting("a"));
  await draftRepository.write(waiting("bb"));
  vi.mocked(api.createMoment).mockImplementationOnce(async () => {
    await draftRepository.delete(waiting("bb").key);
    return { id: "moment-1" } as never;
  });
  expect(await sendWaiting("user-1", never)).toEqual({ sent: 1, refused: 0 });
  expect(api.createMoment).toHaveBeenCalledTimes(1);
});

it("doesn't put older text over what was saved in the meantime", async () => {
  const record = waiting("a");
  await draftRepository.write({
    ...record,
    send: { ...record.send, key: "key-a", changed: true },
  });
  vi.mocked(api.createMoment).mockImplementationOnce(async () => {
    // Done in the editor saved a newer version and dropped the draft.
    await draftRepository.delete(record.key);
    return { id: "moment-1", entry: { id: "entry-1" } } as never;
  });
  await sendWaiting("user-1", never);
  expect(api.updateMoment).not.toHaveBeenCalled();
});

it("keeps a version that was changed while the first was on its way", async () => {
  await draftRepository.write(waiting("a"));
  const edited = { ...waiting("a"), title: "edited", modifiedAt: "2026-12-28" };
  vi.mocked(api.createMoment).mockImplementationOnce(async () => {
    await draftRepository.write(edited);
    return { id: "moment-1" } as never;
  });
  await sendWaiting("user-1", never);
  expect(await left()).toEqual(["edited"]);
});
