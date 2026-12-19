import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sessionStore } from "../../api/auth/session";
import { api } from "../../api/client/api";
import type {
  MoodGroupWithMoodsResponse,
  MoodResponse,
  UserResponse,
} from "../../api/generated/types.gen";
import { createAppQueryClient } from "../../app/queryClient";
import { createAppRouter } from "../../app/router";

vi.mock("../../api/client/api", () => ({
  api: {
    me: vi.fn(),
    journals: vi.fn(),
    moods: vi.fn(),
    moodGroups: vi.fn(),
    createMood: vi.fn(),
    updateMood: vi.fn(),
    deleteMood: vi.fn(),
    createMoodGroup: vi.fn(),
    updateMoodGroup: vi.fn(),
    deleteMoodGroup: vi.fn(),
  },
}));

const now = "2026-08-28T09:00:00Z";
const user: UserResponse = {
  id: "user-1",
  email: "writer@example.com",
  name: "Writer",
  role: "user",
  is_active: true,
  created_at: now,
  updated_at: now,
};
const awesome: MoodResponse = {
  id: "mood-awesome",
  user_id: user.id,
  name: "Awesome",
  key: "awesome",
  icon: "sentiment_very_satisfied",
  color_value: 4280391411,
  category: "positive",
  score: 5,
  position: 10,
  is_active: true,
  created_at: now,
  updated_at: now,
};
const good: MoodResponse = {
  ...awesome,
  id: "mood-good",
  name: "Good",
  key: "good",
  icon: "sentiment_satisfied",
  score: 4,
  position: 20,
};
const meh: MoodResponse = {
  ...awesome,
  id: "mood-meh",
  name: "Meh",
  key: "meh",
  icon: "sentiment_neutral",
  category: "neutral",
  score: 3,
  position: 30,
};
const bad: MoodResponse = {
  ...awesome,
  id: "mood-bad",
  name: "Bad",
  key: "bad",
  icon: "sentiment_dissatisfied",
  category: "negative",
  score: 2,
  position: 40,
};
const awful: MoodResponse = {
  ...awesome,
  id: "mood-awful",
  name: "Awful",
  key: "awful",
  icon: "sentiment_very_dissatisfied",
  category: "negative",
  score: 1,
  position: 50,
};
const starterMoods = [awesome, good, meh, bad, awful];
const dailyMoods: MoodGroupWithMoodsResponse = {
  id: "group-daily",
  user_id: user.id,
  name: "Daily Moods",
  icon: "mood",
  color_value: 4282400832,
  position: 10,
  moods: starterMoods,
  created_at: now,
  updated_at: now,
};

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  sessionStore.adopt({ accessToken: "a", userId: "user-1" });
  vi.mocked(api.me).mockResolvedValue(user);
  vi.mocked(api.journals).mockResolvedValue([]);
  vi.mocked(api.moods).mockResolvedValue(starterMoods);
  vi.mocked(api.moodGroups).mockResolvedValue([dailyMoods]);
  vi.mocked(api.createMood).mockResolvedValue(meh);
  vi.mocked(api.updateMood).mockResolvedValue(awesome);
  vi.mocked(api.deleteMood).mockResolvedValue(undefined);
  vi.mocked(api.createMoodGroup).mockResolvedValue(dailyMoods);
  vi.mocked(api.updateMoodGroup).mockResolvedValue(dailyMoods);
  vi.mocked(api.deleteMoodGroup).mockResolvedValue(undefined);
});

async function view(path = "/settings/journaling/moods?q=ignored") {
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
  await screen.findByRole("heading", { name: "Moods" });
  return router;
}

describe("Library · Moods", () => {
  it("opens the real route and renders the complete seeded mood group", async () => {
    const router = await view();

    expect(router.state.location.pathname).toBe("/settings/journaling/moods");
    expect(
      screen.getByRole("link", { name: "Moods" }).getAttribute("aria-current"),
    ).toBe("page");
    expect(await screen.findByText("Daily Moods")).toBeTruthy();
    expect(screen.getByText("5 moods")).toBeTruthy();
    for (const mood of starterMoods) {
      expect(screen.getByText(mood.name)).toBeTruthy();
    }
    expect(screen.getByText("Positive · 5 out of 5")).toBeTruthy();
  });

  it("shows moods not present in any group in the fallback bucket", async () => {
    const focused = { ...meh, id: "mood-focused", name: "Focused" };
    vi.mocked(api.moods).mockResolvedValue([...starterMoods, focused]);
    await view();
    await userEvent.click(
      screen.getByRole("button", { name: /without a group/i }),
    );
    expect(await screen.findByText("Focused")).toBeTruthy();
  });

  it("creates a mood with the supported definition fields", async () => {
    await view();
    await userEvent.click(screen.getByRole("button", { name: "Add mood" }));
    const dialog = await screen.findByRole("dialog", { name: "Add mood" });
    await userEvent.type(within(dialog).getByLabelText("Mood name"), "Calm");
    await userEvent.selectOptions(
      within(dialog).getByLabelText("Feeling score"),
      "4",
    );
    await userEvent.click(within(dialog).getByLabelText("Blue"));
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Add mood" }),
    );

    await waitFor(() =>
      expect(api.createMood).toHaveBeenCalledWith({
        name: "Calm",
        score: 4,
        color_value: 4282090230,
        icon: null,
      }),
    );
  });

  it("edits name, score and colour while disabling a no-op save", async () => {
    await view();
    await userEvent.click(
      screen.getByRole("button", { name: "Actions for Awesome" }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Edit mood" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Edit Awesome" });
    expect(
      (
        within(dialog).getByRole("button", {
          name: "Save",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    const name = within(dialog).getByLabelText("Mood name");
    await userEvent.clear(name);
    await userEvent.type(name, "Brilliant");
    await userEvent.selectOptions(
      within(dialog).getByLabelText("Feeling score"),
      "3",
    );
    await userEvent.click(within(dialog).getByLabelText("No colour"));
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(api.updateMood).toHaveBeenCalledWith(awesome.id, {
        name: "Brilliant",
        score: 3,
        color_value: null,
      }),
    );
  });

  it("keeps entered values and reports a failed save", async () => {
    vi.mocked(api.createMood).mockRejectedValueOnce(new Error("network"));
    await view();
    await userEvent.click(screen.getByRole("button", { name: "Add mood" }));
    const dialog = await screen.findByRole("dialog", { name: "Add mood" });
    const input = within(dialog).getByLabelText(
      "Mood name",
    ) as HTMLInputElement;
    await userEvent.type(input, "Hopeful");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Add mood" }),
    );

    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "could not be saved",
    );
    expect(input.value).toBe("Hopeful");
  });

  it("creates a mood group through the shared group manager", async () => {
    await view();
    await userEvent.click(
      screen.getByRole("button", { name: "Manage groups" }),
    );
    let dialog = await screen.findByRole("dialog", { name: "Manage groups" });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "New group" }),
    );
    dialog = await screen.findByRole("dialog", { name: "New group" });
    await userEvent.type(
      within(dialog).getByLabelText("Group name"),
      "Workday",
    );
    await userEvent.click(within(dialog).getByLabelText("Blue"));
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Create group" }),
    );

    await waitFor(() =>
      expect(api.createMoodGroup).toHaveBeenCalledWith({
        name: "Workday",
        color_value: 4282090230,
        icon: null,
      }),
    );
  });

  describe("group membership", () => {
    const work: MoodGroupWithMoodsResponse = {
      ...dailyMoods,
      id: "group-work",
      name: "Work",
      position: 20,
      moods: [],
    };
    const calm: MoodResponse = {
      ...good,
      id: "mood-calm",
      name: "Calm",
      color_value: null,
    };
    /** What the server returns once it has filed Calm in the starter group. */
    const afterCreate = [
      { ...dailyMoods, moods: [...starterMoods, calm] },
      work,
    ];

    beforeEach(() => {
      vi.mocked(api.moodGroups).mockResolvedValue([dailyMoods, work]);
      vi.mocked(api.createMood).mockImplementation(async () => {
        vi.mocked(api.moodGroups).mockResolvedValue(afterCreate);
        return calm;
      });
    });

    async function openGroupAction(group: string, action: string) {
      await userEvent.click(
        await screen.findByRole("button", {
          name: `Actions for group ${group}`,
        }),
      );
      await userEvent.click(
        await screen.findByRole("menuitem", { name: action }),
      );
    }

    it("moves a new mood from the starter group to the chosen one", async () => {
      await view();
      await openGroupAction("Work", "Add mood to group");
      const dialog = await screen.findByRole("dialog", { name: "Add mood" });
      expect(
        within(dialog)
          .getByRole("checkbox", { name: "Work" })
          .getAttribute("aria-checked"),
      ).toBe("true");
      await userEvent.type(within(dialog).getByLabelText("Mood name"), "Calm");
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Add mood" }),
      );

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(vi.mocked(api.updateMoodGroup).mock.calls).toEqual([
        ["group-daily", { remove_mood_ids: ["mood-calm"] }],
        ["group-work", { add_mood_ids: ["mood-calm"] }],
      ]);
    });

    it("leaves placement to the server when no group is chosen", async () => {
      await view();
      await userEvent.click(screen.getByRole("button", { name: "Add mood" }));
      const dialog = await screen.findByRole("dialog", { name: "Add mood" });
      await userEvent.type(within(dialog).getByLabelText("Mood name"), "Calm");
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Add mood" }),
      );

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(api.createMood).toHaveBeenCalledTimes(1);
      expect(api.updateMoodGroup).not.toHaveBeenCalled();
    });

    it("moves an existing mood without rewriting its definition", async () => {
      await view();
      await userEvent.click(
        await screen.findByRole("button", { name: "Actions for Good" }),
      );
      await userEvent.click(
        await screen.findByRole("menuitem", { name: "Edit mood" }),
      );
      const dialog = await screen.findByRole("dialog", { name: "Edit Good" });
      await userEvent.click(
        within(dialog).getByRole("checkbox", { name: "Daily Moods" }),
      );
      await userEvent.click(
        within(dialog).getByRole("checkbox", { name: "Work" }),
      );
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Save" }),
      );

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(vi.mocked(api.updateMoodGroup).mock.calls).toEqual([
        ["group-daily", { remove_mood_ids: [good.id] }],
        ["group-work", { add_mood_ids: [good.id] }],
      ]);
      expect(api.updateMood).not.toHaveBeenCalled();
    });

    it("retries a failed group save on the created mood", async () => {
      vi.mocked(api.updateMoodGroup).mockRejectedValueOnce(
        new Error("network"),
      );
      await view();
      await openGroupAction("Work", "Add mood to group");
      let dialog = await screen.findByRole("dialog", { name: "Add mood" });
      await userEvent.type(within(dialog).getByLabelText("Mood name"), "Calm");
      await userEvent.selectOptions(
        within(dialog).getByLabelText("Feeling score"),
        "4",
      );
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Add mood" }),
      );

      dialog = await screen.findByRole("dialog", { name: "Edit Calm" });
      expect((await within(dialog).findByRole("alert")).textContent).toContain(
        "could not be saved",
      );
      vi.mocked(api.updateMoodGroup).mockClear();
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Save" }),
      );

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(api.createMood).toHaveBeenCalledTimes(1);
      expect(vi.mocked(api.updateMoodGroup).mock.calls).toEqual([
        ["group-daily", { remove_mood_ids: ["mood-calm"] }],
        ["group-work", { add_mood_ids: ["mood-calm"] }],
      ]);
    });

    it("changes nothing when a chosen group was deleted elsewhere", async () => {
      vi.mocked(api.createMood).mockImplementation(async () => {
        vi.mocked(api.moodGroups).mockResolvedValue([afterCreate[0]]);
        return calm;
      });
      await view();
      await openGroupAction("Work", "Add mood to group");
      let dialog = await screen.findByRole("dialog", { name: "Add mood" });
      await userEvent.type(within(dialog).getByLabelText("Mood name"), "Calm");
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Add mood" }),
      );

      dialog = await screen.findByRole("dialog", { name: "Edit Calm" });
      expect((await within(dialog).findByRole("alert")).textContent).toContain(
        "no longer exists",
      );
      expect(api.updateMoodGroup).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(
          within(dialog).queryByRole("checkbox", { name: "Work" }),
        ).toBeNull(),
      );

      // The deleted group must not block the next try.
      await userEvent.click(
        within(dialog).getByRole("checkbox", { name: "Daily Moods" }),
      );
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Save" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(api.createMood).toHaveBeenCalledTimes(1);
      expect(api.updateMoodGroup).not.toHaveBeenCalled();
    });

    it("saves a name put back after the groups failed to save", async () => {
      vi.mocked(api.updateMood).mockImplementation(async (_, body) => ({
        ...good,
        name: body.name ?? good.name,
      }));
      vi.mocked(api.updateMoodGroup).mockRejectedValueOnce(
        new Error("network"),
      );
      await view();
      await userEvent.click(
        await screen.findByRole("button", { name: "Actions for Good" }),
      );
      await userEvent.click(
        await screen.findByRole("menuitem", { name: "Edit mood" }),
      );
      const dialog = await screen.findByRole("dialog", { name: "Edit Good" });
      const name = within(dialog).getByLabelText("Mood name");
      await userEvent.clear(name);
      await userEvent.type(name, "Better");
      await userEvent.click(
        within(dialog).getByRole("checkbox", { name: "Work" }),
      );
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Save" }),
      );
      await within(dialog).findByRole("alert");

      await userEvent.clear(name);
      await userEvent.type(name, "Good");
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Save" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(
        vi.mocked(api.updateMood).mock.calls.map(([, body]) => body.name),
      ).toEqual(["Better", "Good"]);
    });

    it.each(["succeeds", "fails"])(
      "leaves a newer form alone when a dismissed save %s",
      async (outcome) => {
        let finishCreate = (_: MoodResponse) => {};
        vi.mocked(api.createMood).mockImplementation(
          () =>
            new Promise((resolve) => {
              finishCreate = resolve;
            }),
        );
        if (outcome === "fails")
          vi.mocked(api.updateMoodGroup).mockRejectedValue(
            new Error("network"),
          );
        await view();
        await openGroupAction("Work", "Add mood to group");
        let dialog = await screen.findByRole("dialog", { name: "Add mood" });
        await userEvent.type(
          within(dialog).getByLabelText("Mood name"),
          "Calm",
        );
        await userEvent.click(
          within(dialog).getByRole("button", { name: "Add mood" }),
        );
        await userEvent.click(
          within(dialog).getByRole("button", { name: "Cancel" }),
        );
        await userEvent.click(screen.getByRole("button", { name: "Add mood" }));
        dialog = await screen.findByRole("dialog", { name: "Add mood" });
        await userEvent.type(
          within(dialog).getByLabelText("Mood name"),
          "Second",
        );

        const reads = vi.mocked(api.moods).mock.calls.length;
        finishCreate(calm);
        // The page refreshes once the first save has finished either way.
        await waitFor(() =>
          expect(vi.mocked(api.moods).mock.calls.length).toBeGreaterThan(reads),
        );

        dialog = screen.getByRole("dialog", { name: "Add mood" });
        const name = within(dialog).getByLabelText(
          "Mood name",
        ) as HTMLInputElement;
        expect(name.value).toBe("Second");
        expect(within(dialog).queryByRole("alert")).toBeNull();
      },
    );

    it("chooses the moods in a group from its menu", async () => {
      await view();
      await openGroupAction("Work", "Choose moods");
      const dialog = await screen.findByRole("dialog", {
        name: "Choose moods for Work",
      });
      const save = within(dialog).getByRole("button", {
        name: "Save",
      }) as HTMLButtonElement;
      expect(save.disabled).toBe(true);
      await userEvent.click(
        within(dialog).getByRole("checkbox", { name: "Good" }),
      );
      await userEvent.click(
        within(dialog).getByRole("checkbox", { name: "Bad" }),
      );
      await userEvent.click(save);

      await waitFor(() =>
        expect(api.updateMoodGroup).toHaveBeenCalledWith("group-work", {
          add_mood_ids: [good.id, bad.id],
        }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    /** Saves are applied, but the first response never arrives. */
    function loseFirstGroupResponse(members: Set<string>) {
      let lost = false;
      vi.mocked(api.updateMoodGroup).mockImplementation(async (_, body) => {
        for (const id of body.add_mood_ids ?? []) members.add(id);
        for (const id of body.remove_mood_ids ?? []) members.delete(id);
        if (!lost) {
          lost = true;
          throw new Error("response lost");
        }
        return work;
      });
    }

    it("undoes an earlier choice that was saved without a response", async () => {
      const members = new Set<string>();
      loseFirstGroupResponse(members);
      await view();
      await openGroupAction("Work", "Choose moods");
      const dialog = await screen.findByRole("dialog");
      const toggle = (name: string) =>
        userEvent.click(within(dialog).getByRole("checkbox", { name }));
      const save = () =>
        userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
      await toggle("Good");
      await save();
      await within(dialog).findByRole("alert");
      expect([...members]).toEqual([good.id]);
      // Added on another device meanwhile: not this dialog's to remove.
      members.add(meh.id);

      await toggle("Good");
      await toggle("Bad");
      await save();

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect([...members].sort()).toEqual([bad.id, meh.id].sort());
    });

    it("restores a member whose removal was saved without a response", async () => {
      const members = new Set(starterMoods.map((mood) => mood.id));
      loseFirstGroupResponse(members);
      await view();
      await openGroupAction("Daily Moods", "Choose moods");
      const dialog = await screen.findByRole("dialog");
      const goodBox = within(dialog).getByRole("checkbox", { name: "Good" });
      const save = within(dialog).getByRole("button", { name: "Save" });
      await userEvent.click(goodBox);
      await userEvent.click(save);
      await within(dialog).findByRole("alert");
      expect(members.has(good.id)).toBe(false);

      await userEvent.click(goodBox);
      await userEvent.click(save);

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(members.size).toBe(starterMoods.length);
    });

    it("sends a restored name when the first save lost its response", async () => {
      let savedName = good.name;
      vi.mocked(api.updateMood)
        .mockImplementationOnce(async (_, body) => {
          savedName = body.name ?? savedName;
          throw new Error("response lost");
        })
        .mockImplementation(async (_, body) => {
          savedName = body.name ?? savedName;
          return { ...good, name: savedName };
        });
      await view();
      await userEvent.click(
        await screen.findByRole("button", { name: "Actions for Good" }),
      );
      await userEvent.click(
        await screen.findByRole("menuitem", { name: "Edit mood" }),
      );
      const dialog = await screen.findByRole("dialog", { name: "Edit Good" });
      const name = within(dialog).getByLabelText("Mood name");
      const save = within(dialog).getByRole("button", { name: "Save" });
      await userEvent.clear(name);
      await userEvent.type(name, "Better");
      await userEvent.click(save);
      await within(dialog).findByRole("alert");
      expect(savedName).toBe("Better");

      await userEvent.clear(name);
      await userEvent.type(name, "Good");
      await userEvent.click(save);

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(savedName).toBe("Good");
    });
  });

  it("confirms soft deletion and refreshes moods and groups", async () => {
    await view();
    await userEvent.click(
      screen.getByRole("button", { name: "Actions for Awesome" }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Delete mood…" }),
    );
    const dialog = await screen.findByRole("alertdialog", {
      name: "Delete Awesome?",
    });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Delete mood" }),
    );

    await waitFor(() =>
      expect(api.deleteMood).toHaveBeenCalledWith(awesome.id),
    );
    await waitFor(() => {
      expect(vi.mocked(api.moods).mock.calls.length).toBeGreaterThan(1);
      expect(vi.mocked(api.moodGroups).mock.calls.length).toBeGreaterThan(1);
    });
  });
});
