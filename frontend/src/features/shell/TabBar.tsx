import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useParams, useRouter } from "@tanstack/react-router";
import {
  BookOpen,
  ChartLine,
  Clock3,
  Ellipsis,
  type LucideIcon,
  Plus,
} from "lucide-react";
import { type MouseEvent, useLayoutEffect, useRef } from "react";
import { formatNumber } from "../../app/i18n/i18n";
import { useBootMode } from "../../app/offline/offlineMode";
import {
  journalLeftOn,
  openTab,
  returnToFirstPage,
  TAB_FIRST_PAGE,
  type Tab,
  useActiveTab,
  useIsFirstPage,
} from "../../app/router/tabs";
import { toast } from "../../components/ui/toast";
import { cx } from "../../lib/cx";
import { useJournalLookup } from "../../lib/useJournalLookup";
import { scrollPaneToTop } from "../../lib/usePaneScrollRestoration";
import { useInvitationCount } from "../sharing/InvitationsSection";
import { journalPermissions } from "../sharing/permissions";
import "./tabBar.css";

const ICONS: Record<Tab, LucideIcon> = {
  timeline: Clock3,
  journals: BookOpen,
  insights: ChartLine,
  more: Ellipsis,
};

/** A second tap this soon after one that scrolled up means "the first page",
 *  though the list may still be on its way to the top. */
const SECOND_TAP_MS = 1000;

/** Not a plain tap: the browser opens the link itself, in a new tab. */
const isModified = (event: MouseEvent) =>
  event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

/**
 * The phone's navigation: four tabs, and the New entry button above them
 * (DESIGN.md, "Phones"). It takes the place of the sidebar, which wider screens
 * keep. On a phone held sideways it becomes a rail, so it costs no height.
 */
export function TabBar() {
  const { t } = useLingui();
  const { history, preloadRoute } = useRouter();
  const active = useActiveTab();
  const firstPage = useIsFirstPage();
  const journals = useJournalLookup();
  const invitations = useInvitationCount();
  const count = formatNumber(invitations);
  const barRef = useRef<HTMLElement>(null);
  const scrolledAt = useRef(0);
  const withNewEntry = firstPage && active !== "more";

  // For what lies outside the shell or belongs to a page: toasts keep clear of
  // the bar, first pages show their large title (tabBar.css).
  useLayoutEffect(() => {
    const { dataset } = document.documentElement;
    dataset.tabPage = firstPage ? "first" : "inner";
    dataset.newEntry = String(withNewEntry);
    return () => {
      delete dataset.tabPage;
      delete dataset.newEntry;
    };
  }, [firstPage, withNewEntry]);
  useLayoutEffect(() => {
    const bar = barRef.current;
    const root = document.documentElement;
    if (!bar) return;
    root.dataset.tabBar = "true";
    const measure = () =>
      root.style.setProperty("--tab-bar-height", `${bar.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    return () => {
      observer.disconnect();
      delete root.dataset.tabBar;
      root.style.removeProperty("--tab-bar-height");
    };
  }, []);

  const press = (event: MouseEvent, tab: Tab) => {
    if (isModified(event)) return;
    event.preventDefault();
    if (tab !== active) {
      scrolledAt.current = 0;
      const journalId = journalLeftOn(history, tab);
      openTab(history, tab, {
        first: Boolean(
          journalId && journals.journals.length && !journals.get(journalId),
        ),
      });
      return;
    }
    const again = event.timeStamp - scrolledAt.current < SECOND_TAP_MS;
    if (!again && scrollPaneToTop()) {
      scrolledAt.current = event.timeStamp;
      return;
    }
    scrolledAt.current = 0;
    returnToFirstPage(history);
  };

  const labels: Record<Tab, string> = {
    timeline: t`Timeline`,
    journals: t`Journals`,
    insights: t`Insights`,
    more: t`More`,
  };

  return (
    <>
      {withNewEntry && <NewEntryButton />}
      <nav ref={barRef} className="jv-tab-bar" aria-label={t`Main`}>
        {(Object.keys(TAB_FIRST_PAGE) as Tab[]).map((tab) => {
          const Icon = ICONS[tab];
          const selected = tab === active;
          const invited = tab === "journals" && invitations > 0;
          return (
            <a
              key={tab}
              href={TAB_FIRST_PAGE[tab]}
              className={cx("jv-tab", selected && "is-selected")}
              // "true" on a page further in: the tab is current, the page the
              // link leads to is not.
              aria-current={
                selected ? (firstPage ? "page" : "true") : undefined
              }
              aria-label={
                invited
                  ? plural(invitations, {
                      one: `Journals, ${count} invitation`,
                      other: `Journals, ${count} invitations`,
                    })
                  : undefined
              }
              onClick={(event) => press(event, tab)}
              onTouchStart={() => {
                if (!selected)
                  void preloadRoute({ to: TAB_FIRST_PAGE[tab] }).catch(
                    () => undefined,
                  );
              }}
            >
              <span className="jv-tab__icon">
                <Icon aria-hidden="true" size={24} />
                {invited && <span className="jv-tab__dot" aria-hidden="true" />}
              </span>
              <span className="jv-tab__label">{labels[tab]}</span>
            </a>
          );
        })}
      </nav>
    </>
  );
}

/** Starts an entry, in the journal on screen when there is one to write in. */
function NewEntryButton() {
  const { t } = useLingui();
  const { history } = useRouter();
  const { journalId } = useParams({ strict: false }) as { journalId?: string };
  const journals = useJournalLookup();
  const offline = useBootMode() === "offline-restricted";
  const inJournal =
    journalId && journalPermissions(journals.get(journalId)).can_create_entry;
  const href = inJournal ? `/journals/${journalId}/new` : "/timeline/new";
  return (
    <a
      href={href}
      className="jv-new-entry"
      aria-label={t`New entry`}
      aria-disabled={offline || undefined}
      onClick={(event) => {
        if (offline) {
          event.preventDefault();
          toast.add({
            type: "info",
            description: t`New entries need a connection`,
          });
          return;
        }
        if (isModified(event)) return;
        event.preventDefault();
        history.push(href);
      }}
    >
      <Plus aria-hidden="true" size={26} />
    </a>
  );
}
