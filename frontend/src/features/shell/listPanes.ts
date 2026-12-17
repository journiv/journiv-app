/**
 * The Calendar and Media list panes load as their own chunks. They live under
 * the `/timeline` route as a `view` search param, so the router's
 * hover/focus preload (`defaultPreload: "intent"`) never fetches them: the
 * sidebar calls `preloadListPane` itself, so clicking does not wait for the
 * chunk behind a placeholder.
 */
export const loadCalendarPane = () => import("../calendar/CalendarPane");
export const loadMediaPane = () => import("../media/MediaPane");

export function preloadListPane(view: "calendar" | "media"): void {
  const load = view === "calendar" ? loadCalendarPane : loadMediaPane;
  // A failed preload is retried by the click itself; nothing to report here.
  load().catch(() => undefined);
}
