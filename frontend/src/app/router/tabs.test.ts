import { createMemoryHistory } from "@tanstack/react-router";
import { beforeEach, describe, expect, it } from "vitest";
import {
  canGoBackInTab,
  goBackOnPhone,
  goUp,
  isFirstPageOf,
  journalLeftOn,
  openTab,
  returnTo,
  returnToFirstPage,
  tabOf,
  trackTabs,
} from "./tabs";

function start(href = "/timeline") {
  const history = createMemoryHistory({ initialEntries: [href] });
  trackTabs(history);
  return {
    history,
    tab: () => tabOf(history, history.location),
    href: () => history.location.href,
  };
}

beforeEach(() => sessionStorage.clear());

describe("which tab a page belongs to", () => {
  it.each([
    ["/timeline", "timeline"],
    ["/timeline?view=calendar", "timeline"],
    ["/timeline/moment-1", "timeline"],
    ["/journals", "journals"],
    ["/journals/journal-1", "journals"],
    ["/insights", "insights"],
    ["/library/tags", "more"],
    ["/settings/appearance", "more"],
    ["/timeline?tag=tag-1", "more"],
  ])("%s, opened by a link, is in %s", (href, tab) => {
    expect(start(href).tab()).toBe(tab);
  });

  it("keeps a page in the tab it was opened from", () => {
    const { history, tab } = start("/more");
    history.push("/favorites");
    history.push("/timeline/moment-1");
    expect(tab()).toBe("more");
  });

  it("counts a journal chosen in the timeline as its first page", () => {
    expect(isFirstPageOf("timeline", "/journals/journal-1")).toBe(true);
    expect(isFirstPageOf("journals", "/journals/journal-1")).toBe(false);
  });

  it("forgets everything when somebody signs out", () => {
    const { history, href } = start("/timeline?q=rain");
    history.push("/login");
    history.push("/more");
    openTab(history, "timeline");
    expect(href()).toBe("/timeline");
  });
});

describe("switching tabs", () => {
  it("returns to a tab as it was left", () => {
    const { history, href } = start("/timeline?q=rain");
    openTab(history, "journals");
    openTab(history, "timeline");
    expect(href()).toBe("/timeline?q=rain");
  });

  it("knows the journal a tab was left on", () => {
    const { history } = start();
    history.replace("/journals/journal-1?q=", { tab: "timeline" } as never);
    openTab(history, "more");
    expect(journalLeftOn(history, "timeline")).toBe("journal-1");
    openTab(history, "timeline", { first: true });
    expect(history.location.href).toBe("/timeline");
  });

  it("leads back to the first page, then clears its filters", () => {
    const { history, href } = start("/timeline?q=rain");
    history.push("/timeline/moment-1?q=rain");
    returnToFirstPage(history);
    expect(href()).toBe("/timeline?q=rain");
    returnToFirstPage(history);
    expect(href()).toBe("/timeline");
  });
});

describe("a page's own way back", () => {
  it("returns to where the page was opened from", () => {
    const { history, href } = start("/more");
    history.push("/favorites");
    history.push("/timeline/moment-1");
    goUp(history, "/timeline");
    expect(href()).toBe("/favorites");
  });

  it("passes the photo viewer and entries read one after another", () => {
    const { history, href } = start();
    history.push("/timeline/moment-1");
    history.push("/timeline/moment-2");
    history.push("/timeline/moment-2?media=photo-1");
    goUp(history, "/timeline", { skipReaders: true });
    expect(href()).toBe("/timeline");
  });

  it("uses the fallback for a page opened by a link", () => {
    const { history, href } = start("/timeline/moment-1");
    goUp(history, "/timeline");
    expect(href()).toBe("/timeline");
    expect(history.length).toBe(1);
  });

  it("does not leave a finished editor in the history", () => {
    const { history, href } = start();
    history.push("/timeline/new");
    returnTo(history, "/timeline/moment-1");
    expect(href()).toBe("/timeline/moment-1");
    history.back();
    expect(href()).toBe("/timeline");
  });

  it("returns to the reader the editor was opened from", () => {
    const { history, href } = start();
    history.push("/timeline/moment-1?q=");
    history.push("/timeline/moment-1/edit?q=");
    returnTo(history, "/timeline/moment-1?q=");
    expect(href()).toBe("/timeline/moment-1?q=");
    history.back();
    expect(href()).toBe("/timeline");
  });
});

describe("Android's Back", () => {
  it("leaves the app from the timeline only", () => {
    const { history, href } = start();
    openTab(history, "journals");
    expect(canGoBackInTab(history)).toBe(false);
    expect(goBackOnPhone(history)).toBe(true);
    expect(href()).toBe("/timeline");
    expect(goBackOnPhone(history)).toBe(false);
  });

  it("goes back inside a tab first", () => {
    const { history, href } = start("/more");
    history.push("/library/tags");
    expect(canGoBackInTab(history)).toBe(true);
    expect(goBackOnPhone(history)).toBe(true);
    expect(href()).toBe("/more");
  });

  it("opens the tab's first page from a page opened by a link", () => {
    const { history, href } = start("/library/tags");
    expect(goBackOnPhone(history)).toBe(true);
    expect(href()).toBe("/more");
  });

  it.each([
    ["/settings/security", ["/settings", "/more", "/timeline"]],
    ["/settings/integrations/immich", ["/settings/integrations", "/settings"]],
    ["/settings/journaling/people", ["/more"]],
  ])("leads up from %s opened by a link", (link, pages) => {
    const { history, href } = start(link);
    for (const page of pages) {
      goBackOnPhone(history);
      expect(href()).toBe(page);
    }
  });

  it("clears a search before leaving", () => {
    const { history, href } = start("/timeline?q=rain");
    expect(goBackOnPhone(history)).toBe(true);
    expect(href()).toBe("/timeline");
    expect(goBackOnPhone(history)).toBe(false);
  });
});
