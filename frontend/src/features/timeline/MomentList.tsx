import { Trans, useLingui } from "@lingui/react/macro";
import {
  defaultRangeExtractor,
  observeElementRect,
  type Rect,
  useVirtualizer,
  type Virtualizer,
} from "@tanstack/react-virtual";
import {
  type FocusEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { MomentResponse } from "../../api/generated/types.gen";
import { Button } from "../../components/ui/button";
import { cx } from "../../lib/cx";
import type { useJournalLookup } from "../../lib/useJournalLookup";
import { savedScrollPosition } from "../../lib/usePaneScrollRestoration";
import { groupMomentsByDay } from "./dateGroups";
import { EntryMenu } from "./EntryMenu";
import { drawnRows, type ListRow, rowsOf } from "./listLayout";
import { MomentListItem } from "./MomentListItem";
import { momentToReveal, revealed } from "./revealMoment";

/** Rows drawn beyond each edge of the screen: enough for a fast flick, and for
 *  a screen reader to find the next one. */
const OVERSCAN = 8;
/** The next page is asked for when this many rows are left below the screen. */
const LOAD_AHEAD = 15;
/** Only until a row has been drawn once. */
const ESTIMATED_HEIGHT = { day: 48, moment: 116 };

/** Heights of the rows drawn so far, so that a list opened again has its exact
 *  height, and its exact place, before any row is drawn. They hold for one
 *  width and text size. */
const heights = new Map<string, number>();
let heightsFor = "";

function keepHeightsFor(width: number): boolean {
  const layout = `${width} ${getComputedStyle(document.documentElement).fontSize}`;
  if (layout === heightsFor) return true;
  heightsFor = layout;
  heights.clear();
  return false;
}

/** With the margins, which belong to the row's place in the list. 0 when hidden. */
function heightOf(element: HTMLElement): number {
  const { height } = element.getBoundingClientRect();
  if (!height || element.dataset.kind !== "day") return height;
  const day = element.parentElement;
  return (
    height +
    Number.parseFloat(getComputedStyle(element).marginBottom || "0") +
    (day ? Number.parseFloat(getComputedStyle(day).marginTop || "0") : 0)
  );
}

/**
 * The timeline's Moments under their days, of which only those near the screen
 * are in the document (docs/features/timeline.md). A journal of a thousand
 * entries scrolls, opens and returns like one of twenty. A direct child of the
 * pane that scrolls.
 */
export function MomentList({
  moments,
  scrollKey,
  journals,
  journalId,
  selectedId,
  search,
  scopeSearch,
  settled,
  hasMore,
  isLoadingMore,
  loadMoreFailed,
  onLoadMore,
}: {
  moments: MomentResponse[];
  /** Names the list for `usePaneScrollRestoration`. */
  scrollKey: string;
  journals: ReturnType<typeof useJournalLookup>;
  journalId?: string;
  selectedId?: string;
  search: string;
  scopeSearch: Record<string, string>;
  /** Nothing newer than these is on its way. */
  settled: boolean;
  hasMore: boolean;
  isLoadingMore: boolean;
  loadMoreFailed: boolean;
  onLoadMore: () => void;
}) {
  const { t } = useLingui();
  const rows = useMemo(() => rowsOf(groupMomentsByDay(moments)), [moments]);
  const listRef = useRef<HTMLDivElement>(null);
  // The pane's one scroller. Found from the inside: a ref held by the page is
  // not set yet when this list mounts together with it.
  const scroller = useCallback(
    () => listRef.current?.parentElement as HTMLDivElement | null,
    [],
  );
  const [top, setTop] = useState(0);
  // Beside an open entry on a phone the list is there, but not on screen.
  const [onScreen, setOnScreen] = useState(true);
  const focusedKey = useRef<string | undefined>(undefined);

  // Whatever comes, goes or grows above the rows moves them.
  useLayoutEffect(() => {
    const list = listRef.current;
    const pane = scroller();
    if (!list || !pane) return;
    const measure = () => {
      if (!pane.clientHeight) return;
      setTop(
        Math.max(
          0,
          list.getBoundingClientRect().top -
            pane.getBoundingClientRect().top +
            pane.scrollTop,
        ),
      );
    };
    const sizes = new ResizeObserver(measure);
    const follow = () => {
      sizes.disconnect();
      let above = list.previousElementSibling;
      for (; above; above = above.previousElementSibling) sizes.observe(above);
      measure();
    };
    const siblings = new MutationObserver(follow);
    siblings.observe(pane, { childList: true });
    follow();
    return () => {
      sizes.disconnect();
      siblings.disconnect();
    };
  }, [scroller]);

  const observeRect = useCallback(
    (
      instance: Virtualizer<HTMLDivElement, HTMLElement>,
      report: (rect: Rect) => void,
    ) =>
      observeElementRect(instance, (rect) => {
        const shown = rect.height > 0;
        setOnScreen(shown);
        // Hidden, everything measures 0: the last known sizes still hold.
        if (!shown) return;
        if (!keepHeightsFor(rect.width)) instance.measure();
        report(rect);
      }),
    [],
  );

  const virtualizer = useVirtualizer<HTMLDivElement, HTMLElement>({
    count: rows.length,
    getScrollElement: scroller,
    getItemKey: useCallback((index: number) => rows[index].key, [rows]),
    estimateSize: (index) =>
      heights.get(rows[index].key) ?? ESTIMATED_HEIGHT[rows[index].kind],
    measureElement: (element, _entry, instance) => {
      const index = instance.indexFromElement(element);
      const key = rows[index]?.key;
      const height = heightOf(element);
      if (!height || !key) return instance.options.estimateSize(index);
      heights.set(key, height);
      return height;
    },
    overscan: OVERSCAN,
    scrollMargin: top,
    initialOffset: () => savedScrollPosition(scrollKey),
    // A first guess, for the frame before the pane has been measured.
    initialRect: { width: 0, height: window.innerHeight },
    observeElementRect: observeRect,
    rangeExtractor: (range) => {
      const drawn = defaultRangeExtractor(range);
      // Taking away the row that has the focus would drop the focus.
      const focused = focusedKey.current;
      if (!focused) return drawn;
      const index = rows.findIndex((row) => row.key === focused);
      return index < 0 || drawn.includes(index) ? drawn : [...drawn, index];
    },
  });

  const wanted = virtualizer.getVirtualItems().map((row) => row.index);
  const edges = virtualizer.measurementsCache.map((row) => row.start);
  const lastRow = virtualizer.measurementsCache.at(-1);
  if (lastRow) edges.push(lastRow.end);
  const list = drawnRows(rows, wanted, edges);

  const lastDrawn = wanted.reduce((last, index) => Math.max(last, index), 0);
  const nearEnd = lastDrawn >= rows.length - LOAD_AHEAD;
  const loadsItself =
    hasMore && nearEnd && onScreen && settled && !loadMoreFailed;
  useEffect(() => {
    if (loadsItself) onLoadMore();
  }, [loadsItself, onLoadMore]);

  useEffect(() => {
    const id = momentToReveal();
    if (!id || !onScreen) return;
    const index = rows.findIndex((row) => row.key === id);
    if (index >= 0) virtualizer.scrollToIndex(index, { align: "center" });
    if (index >= 0 || settled) revealed();
  }, [rows, onScreen, settled, virtualizer]);

  const keepFocused = (event: FocusEvent) => {
    const row = (event.target as Element).closest<HTMLElement>("[data-index]");
    focusedKey.current = row ? rows[Number(row.dataset.index)]?.key : undefined;
  };

  return (
    <>
      <div
        ref={listRef}
        className="jv-list__rows"
        onFocusCapture={keepFocused}
        onBlurCapture={() => {
          focusedKey.current = undefined;
        }}
      >
        {list.days.map((day) =>
          "kind" in day ? (
            <div key={day.key} style={{ height: day.height }} />
          ) : (
            <div
              className={cx(
                "jv-list__group",
                day.index > 0 && "jv-list__group--next",
              )}
              key={day.key}
            >
              <h2
                className="jv-list__day"
                data-index={day.index}
                data-kind="day"
                ref={virtualizer.measureElement}
              >
                {
                  (rows[day.index] as Extract<ListRow, { kind: "day" }>).day
                    .label
                }
              </h2>
              {day.children.map((child) => {
                if (child.kind === "space")
                  return (
                    <div key={child.key} style={{ height: child.height }} />
                  );
                const row = rows[child.index];
                if (row.kind !== "moment") return null;
                const { moment } = row;
                return (
                  <div
                    key={row.key}
                    data-index={child.index}
                    data-moment-id={moment.id}
                    ref={virtualizer.measureElement}
                  >
                    <MomentListItem
                      moment={moment}
                      journal={journals.get(moment.entry?.journal_id)}
                      journalId={journalId}
                      scopeSearch={scopeSearch}
                      selected={moment.id === selectedId}
                      search={search}
                    />
                  </div>
                );
              })}
            </div>
          ),
        )}
        {list.after > 0 && <div style={{ height: list.after }} />}
      </div>
      <EntryMenu
        listRef={listRef}
        moments={moments}
        journals={journals}
        journalId={journalId}
        search={search}
      />

      {hasMore && (
        <div className="jv-list__more">
          {loadMoreFailed && !isLoadingMore && (
            <p className="jv-caption" role="status">
              <Trans>Older moments couldn’t be loaded.</Trans>
            </p>
          )}
          {/* Loads by itself before it is reached. The button is for when that
              fails. */}
          <Button
            variant="secondary"
            onClick={onLoadMore}
            disabled={isLoadingMore || !settled}
          >
            {isLoadingMore ? t`Loading…` : t`Load more`}
          </Button>
        </div>
      )}
    </>
  );
}
