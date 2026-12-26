import { useLingui } from "@lingui/react/macro";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { WifiOff } from "lucide-react";
import { useMemo } from "react";
import { useBootMode } from "../../app/offline/offlineMode";
import { StatusView } from "../../components/journiv/StatusView";
import {
  browserTimeZone,
  shiftIsoDate,
  todayInTimezone,
} from "../../lib/datetime";
import { LibraryWorkspace } from "../library/LibraryWorkspace";
import { useHasSharedJournals } from "../sharing/useHasSharedJournals";
import { type InsightsTab, InsightsTabs } from "./InsightsTabs";
import type { InsightsPeriod } from "./PeriodControl";
import { SummaryStrip } from "./SummaryStrip";
import "./insights.css";

/**
 * Insights — a read-only analysis workspace (docs/features/insights.md). It reuses
 * the Library workspace shell (a generic wide span-2 canvas with a compact
 * PageBar and one scroll owner), then lays out a non-sticky summary strip and
 * the Overview / Mood / Journals tabs. `tab` and `period` live in the URL so a
 * tab switch keeps the period and any link is shareable. Every analytics
 * endpoint here is free (not Plus-gated).
 */
export function InsightsPage() {
  const { t } = useLingui();
  // The `/insights` route validator guarantees both are present and valid.
  const { tab, period } = useSearch({ strict: false }) as {
    tab: InsightsTab;
    period: InsightsPeriod;
  };
  const navigate = useNavigate({ from: "/insights" });

  const offline = useBootMode() === "offline-restricted";
  const shared = useHasSharedJournals();
  const setTab = (next: InsightsTab) =>
    navigate({ search: (prev) => ({ ...prev, tab: next }) });
  const setPeriod = (next: InsightsPeriod) =>
    navigate({ search: (prev) => ({ ...prev, period: next }) });

  const { moodStart, moodEnd } = useMemo(() => {
    const end = todayInTimezone(browserTimeZone());
    return { moodStart: shiftIsoDate(end, -(period - 1)), moodEnd: end };
  }, [period]);

  return (
    <LibraryWorkspace
      title={shared ? t`My insights` : t`Insights`}
      intro={
        shared
          ? t`How your journaling is going — writing rhythm, streaks and mood over time. Only your own entries count, not other people’s in shared journals.`
          : t`How your journaling is going — writing rhythm, streaks and mood over time.`
      }
    >
      {offline ? (
        <StatusView
          icon={<WifiOff size={20} />}
          title={t`Insights need a connection`}
          description={t`They are worked out by your Journiv server.`}
        />
      ) : (
        <div className="jv-insights">
          <SummaryStrip />
          <InsightsTabs
            tab={tab}
            period={period}
            onTabChange={setTab}
            onPeriodChange={setPeriod}
            moodStart={moodStart}
            moodEnd={moodEnd}
          />
        </div>
      )}
    </LibraryWorkspace>
  );
}
