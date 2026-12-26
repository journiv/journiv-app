import {
  type RouterHistory,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";

/**
 * The phone's tabs, and which of them each page in the history belongs to
 * (docs/architecture/frontend.md, "Tabs on phones").
 *
 * The browser keeps one history for the whole app, and a reader opened from
 * Favorites has the same address as one opened from the timeline. So the tab is
 * recorded per history entry: some pages always belong to one, the rest stay in
 * the tab they were opened from.
 */
export type Tab = "timeline" | "journals" | "insights" | "more";

export const TAB_FIRST_PAGE: Record<Tab, string> = {
  timeline: "/timeline",
  journals: "/journals",
  insights: "/insights",
  more: "/more",
};

type Entry = { href: string; tab: Tab };
type TabMemory = {
  /** By the router's own history index. */
  entries: Record<number, Entry>;
  /** Each tab's first page as it was left: its search, filter or view. */
  firstPages: Partial<Record<Tab, string>>;
};

type HistoryPlace = {
  href: string;
  state: { __TSR_index?: number; tab?: Tab };
};

const STORAGE_KEY = "journiv.tabs.v1";
const SCOPES = ["person", "tag", "activity", "mood", "goal"];
const OUTSIDE = /^\/(login|signup|connect|oidc-finish)$/;
const EDITOR = /^\/(timeline|journals\/[^/]+)\/(new|[^/]+\/edit)$/;
const READER = /^\/(timeline|journals\/[^/]+)\/[^/]+$/;
const JOURNAL_LIST = /^\/journals\/[^/]+$/;

function parse(href: string) {
  const url = new URL(href, "http://journiv");
  return { pathname: url.pathname, params: url.searchParams };
}

const isScoped = (params: URLSearchParams) =>
  SCOPES.some((key) => params.get(key));

/** The tab a page belongs to wherever it was opened from, if it has one. */
function fixedTab(href: string): Tab | undefined {
  const { pathname, params } = parse(href);
  if (pathname === "/timeline")
    return isScoped(params) ? undefined : "timeline";
  if (pathname === "/journals") return "journals";
  if (pathname === "/insights") return "insights";
  if (/^\/(timeline|journals)\//.test(pathname)) return undefined;
  return "more";
}

/** For a page that was not opened from another: a link, or a reload. */
function defaultTab(href: string): Tab {
  const { pathname, params } = parse(href);
  if (isScoped(params)) return "more";
  return pathname.startsWith("/journals/") ? "journals" : "timeline";
}

/** A tab's first page, whatever it is filtered to. The timeline of one journal
 *  is the timeline's own first page when it was chosen there. */
export function isFirstPageOf(tab: Tab, href: string): boolean {
  const { pathname, params } = parse(href);
  if (tab === "timeline" && JOURNAL_LIST.test(pathname)) return true;
  return pathname === TAB_FIRST_PAGE[tab] && !isScoped(params);
}

/** Nothing searched, filtered or switched: there is nothing to reset. */
function isPristine(tab: Tab, href: string): boolean {
  const { pathname, params } = parse(href);
  if (pathname !== TAB_FIRST_PAGE[tab]) return false;
  if (tab === "insights")
    return (
      (params.get("tab") ?? "overview") === "overview" &&
      (params.get("period") ?? "30") === "30"
    );
  // The router writes an empty search as `?q=`.
  return [...params.values()].every((value) => !value);
}

function load(): TabMemory {
  try {
    const stored = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null");
    if (stored?.entries && stored?.firstPages) return stored;
  } catch {
    // Unreadable or blocked storage: start over.
  }
  return { entries: {}, firstPages: {} };
}

const memories = new WeakMap<RouterHistory, TabMemory>();

function memoryOf(history: RouterHistory): TabMemory {
  let memory = memories.get(history);
  if (!memory) {
    memory = { entries: {}, firstPages: {} };
    memories.set(history, memory);
  }
  return memory;
}

/** Starts recording. Called once per router. */
export function trackTabs(history: RouterHistory): void {
  const memory = load();
  memories.set(history, memory);

  const record = (action: string) => {
    const { href, state } = history.location;
    const index = state.__TSR_index ?? 0;
    const { entries } = memory;
    if (OUTSIDE.test(parse(href).pathname)) {
      // Signed out: the next person starts with nothing of this one's.
      memory.entries = {};
      memory.firstPages = {};
    } else {
      if (action === "PUSH") {
        for (const key of Object.keys(entries)) {
          if (Number(key) >= index) delete entries[Number(key)];
        }
      }
      if (action === "BACK" || action === "FORWARD" || action === "GO") {
        if (entries[index]?.href === href) return;
      }
      const tab =
        fixedTab(href) ??
        (state as HistoryPlace["state"]).tab ??
        entries[index]?.tab ??
        entries[index - 1]?.tab ??
        defaultTab(href);
      entries[index] = { href, tab };
      if (isFirstPageOf(tab, href)) memory.firstPages[tab] = href;
    }
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(memory));
    } catch {
      // Without storage, a reload starts over.
    }
  };

  record("START");
  history.subscribe(({ action }) => record(action.type));
}

/** The tab a location belongs to. */
export function tabOf(history: RouterHistory, place: HistoryPlace): Tab {
  const entry = memoryOf(history).entries[place.state.__TSR_index ?? 0];
  if (entry && parse(entry.href).pathname === parse(place.href).pathname)
    return entry.tab;
  return fixedTab(place.href) ?? place.state.tab ?? defaultTab(place.href);
}

/**
 * How many steps back lead out of the page on screen, within its tab: past the
 * photo viewer, which only changes the address, and past the editor, which is
 * finished with. `skipReaders` also passes entries read one after another
 * beside the list. 0 when there is nothing of this tab behind the page.
 */
function stepsOut(history: RouterHistory, skipReaders: boolean): number {
  const { entries } = memoryOf(history);
  const index = history.location.state.__TSR_index;
  const { pathname } = parse(history.location.href);
  const tab = tabOf(history, history.location);
  for (let at = index - 1; at >= 0; at -= 1) {
    const entry = entries[at];
    if (!entry || entry.tab !== tab) return 0;
    const behind = parse(entry.href).pathname;
    const passed =
      behind === pathname ||
      EDITOR.test(behind) ||
      (skipReaders && READER.test(behind));
    if (!passed) return index - at;
  }
  return 0;
}

/**
 * The page's own way back. Returns to where the page was opened from, so the
 * list keeps its place and the history does not grow. A page opened by a link
 * has nothing behind it: `fallback` takes its place.
 */
export function goUp(
  history: RouterHistory,
  fallback: string,
  {
    skipReaders = false,
    state,
  }: {
    skipReaders?: boolean;
    /** For the fallback. */
    state?: object;
  } = {},
): void {
  const steps = stepsOut(history, skipReaders);
  if (steps > 0) history.go(-steps);
  else history.replace(fallback, state);
}

/**
 * Leaves the page for one it may have been opened from. When that page is in
 * the history, goes back to it. Otherwise it takes this one's place, so that
 * Back never returns to a page that is finished with, such as the editor.
 */
export function returnTo(history: RouterHistory, href: string): void {
  const { entries } = memoryOf(history);
  const index = history.location.state.__TSR_index;
  const { pathname } = parse(href);
  for (let at = index - 1; at >= 0 && entries[at]; at -= 1) {
    if (parse(entries[at].href).pathname === pathname) {
      history.go(at - index);
      return;
    }
  }
  history.replace(href);
}

/** Where a page of Settings leads when nothing is behind it, as after a link.
 *  Its arrow and Android's Back both go there. */
export function pageAbove(pathname: string): string | undefined {
  if (pathname === "/settings") return "/more";
  if (pathname.startsWith("/settings/integrations/"))
    return "/settings/integrations";
  // People, moods, activities and goals are pages of their own.
  if (/^\/settings\/(?!journaling\/)/.test(pathname)) return "/settings";
  return undefined;
}

/** Whether going back one step stays in this tab. */
export function canGoBackInTab(history: RouterHistory): boolean {
  const { location } = history;
  const tab = tabOf(history, location);
  if (isFirstPageOf(tab, location.href)) return false;
  const behind = memoryOf(history).entries[location.state.__TSR_index - 1];
  return behind?.tab === tab;
}

/** Whether a swipe may go back one step. The editor has its own way out, and the
 *  photo viewer uses the same swipe for its photos. */
export function canSwipeBack(history: RouterHistory): boolean {
  const { pathname, params } = parse(history.location.href);
  return (
    !EDITOR.test(pathname) && !params.has("media") && canGoBackInTab(history)
  );
}

/** The one journal a tab was left on. It may be gone by now. */
export function journalLeftOn(
  history: RouterHistory,
  tab: Tab,
): string | undefined {
  const href = memoryOf(history).firstPages[tab];
  return href && parse(href).pathname.match(/^\/journals\/([^/]+)$/)?.[1];
}

/** Opens a tab as it was left. */
export function openTab(
  history: RouterHistory,
  tab: Tab,
  {
    replace = false,
    first = false,
  }: {
    replace?: boolean;
    /** Without its filters. */
    first?: boolean;
  } = {},
): void {
  const href =
    (!first && memoryOf(history).firstPages[tab]) || TAB_FIRST_PAGE[tab];
  history[replace ? "replace" : "push"](href, { tab, tabSwitch: true });
}

/** Leads back to the tab's own first page, without filters. */
export function returnToFirstPage(history: RouterHistory): void {
  const { entries } = memoryOf(history);
  const { location } = history;
  const tab = tabOf(history, location);
  if (isPristine(tab, location.href)) return;
  if (isFirstPageOf(tab, location.href)) {
    openTab(history, tab, { replace: true, first: true });
    return;
  }
  const index = location.state.__TSR_index;
  for (let at = index - 1; at >= 0; at -= 1) {
    const entry = entries[at];
    if (entry?.tab !== tab) break;
    if (isFirstPageOf(tab, entry.href)) {
      history.go(at - index);
      return;
    }
  }
  openTab(history, tab, { replace: true, first: true });
}

/**
 * Android's Back on a phone, once nothing is open on top of the page. False
 * when it should leave the app, undefined outside the tabs, before sign-in.
 */
export function goBackOnPhone(history: RouterHistory): boolean | undefined {
  const { location } = history;
  if (OUTSIDE.test(parse(location.href).pathname)) return undefined;
  const tab = tabOf(history, location);
  if (!isFirstPageOf(tab, location.href)) {
    const above = pageAbove(parse(location.href).pathname);
    if (canGoBackInTab(history)) history.back();
    else if (above) history.replace(above);
    else openTab(history, tab, { replace: true });
    return true;
  }
  if (tab !== "timeline") {
    openTab(history, "timeline", { replace: true });
    return true;
  }
  if (isPristine(tab, location.href)) return false;
  openTab(history, tab, { replace: true, first: true });
  return true;
}

export function useActiveTab(): Tab {
  const { history } = useRouter();
  return useRouterState({ select: (state) => tabOf(history, state.location) });
}

type PageState = {
  matches: ReadonlyArray<{ pathname: string; search: unknown }>;
};

/** The page on screen. The location is already the next one while it loads. */
function shownPage({ matches }: PageState): string {
  const page = matches.at(-1);
  if (!page) return "/";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(page.search ?? {})) {
    if (value !== undefined) params.set(key, String(value));
  }
  return `${page.pathname}?${params}`;
}

/** Whether the page on screen is the first page of its tab: it has the tab's
 *  large title, and no way back. */
export function useIsFirstPage(): boolean {
  const { history } = useRouter();
  return useRouterState({
    select: (state) => {
      const page = shownPage(state);
      return isFirstPageOf(
        fixedTab(page) ?? tabOf(history, state.location),
        page,
      );
    },
  });
}
