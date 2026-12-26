import { useLingui } from "@lingui/react/macro";
import { useSearch } from "@tanstack/react-router";
import { lazy, type ReactNode, Suspense } from "react";
import { ListPaneFallback } from "../../components/journiv/RouteFallback";
import { TimelinePage } from "../timeline/TimelinePage";
import { loadCalendarPane, loadMediaPane } from "./listPanes";

const CalendarPane = lazy(async () => ({
  default: (await loadCalendarPane()).CalendarPane,
}));
const MediaPane = lazy(async () => ({
  default: (await loadMediaPane()).MediaPane,
}));

/**
 * The middle "list" pane plus the detail pane beside it.
 *
 * The list pane has three modes, chosen by the `view` search param (validated in
 * the router): the chronological Timeline (default), a month Calendar, or a
 * Media grid. All three are the same moments seen differently, and the detail
 * pane on the right is untouched — opening a moment from any mode keeps that
 * mode mounted.
 */
export function Workspace({ children }: { children: ReactNode }) {
  const { t } = useLingui();
  const { view } = useSearch({ strict: false }) as {
    view?: "calendar" | "media";
  };
  return (
    <main className="jv-shell__panes">
      {view === "calendar" ? (
        <Suspense fallback={<ListPaneFallback label={t`Loading calendar…`} />}>
          <CalendarPane />
        </Suspense>
      ) : view === "media" ? (
        <Suspense fallback={<ListPaneFallback label={t`Loading media…`} />}>
          <MediaPane />
        </Suspense>
      ) : (
        <TimelinePage />
      )}
      <section className="jv-shell__page" aria-label={t`Moment detail`}>
        {children}
      </section>
    </main>
  );
}
