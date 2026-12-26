import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  Link,
  useNavigate,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import {
  CalendarRange,
  ChevronLeft,
  ChevronRight,
  Plus,
  TriangleAlert,
} from "lucide-react";
import { useRef } from "react";
import type { MomentCalendarItem } from "../../api/generated/types.gen";
import { momentCalendarQuery, momentsQuery } from "../../api/query/options";
import { useBootMode } from "../../app/offline/offlineMode";
import { PaneHeading } from "../../components/journiv/PaneHeading";
import { ListViewSwitch } from "../../components/journiv/ListViewSwitch";
import { moodColor } from "../../components/journiv/MomentMeta";
import { PageBar } from "../../components/journiv/PageBar";
import { StatusView } from "../../components/journiv/StatusView";
import { Button } from "../../components/ui/button";
import { IconButton } from "../../components/ui/icon-button";
import { Skeleton } from "../../components/ui/skeleton";
import { cx } from "../../lib/cx";
import { todayInTimezone } from "../../lib/datetime";
import { useJournalLookup } from "../../lib/useJournalLookup";
import { useMoodLookup } from "../../lib/useMoodLookup";
import { usePhone } from "../../lib/usePhone";
import { usePaneScrollRestoration } from "../../lib/usePaneScrollRestoration";
import { useWeekStartsOn } from "../../lib/useWeekStartsOn";
import { mediaBackgroundImage } from "../../lib/mediaUrl";
import { journalPermissions } from "../sharing/permissions";
import { NavigationButton } from "../shell/NavigationButton";
import { MomentListItem } from "../timeline/MomentListItem";
import {
  isEntityScope,
  type MomentScope,
  ScopeClearLink,
  scopeSearchFrom,
  useMomentScope,
} from "../timeline/momentScope";
import { PhoneListHeader } from "../timeline/PhoneListHeader";
import { CalendarDayImmichStrip } from "./CalendarDayImmichStrip";
import {
  buildMonthGrid,
  currentMonth,
  formatDayHeading,
  gridRange,
  isMonthKey,
  monthKeyOf,
  monthLabel,
  monthNames,
  monthParts,
  shiftMonth,
  weekdayLabels,
  yearOptions,
} from "./calendarGrid";
import { useSwipeMonths } from "./useSwipeMonths";
import "./calendar.css";
import { NativeSelect } from "../../components/ui/native-select";

const viewerTimezone = () =>
  Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export function CalendarPane() {
  const { t } = useLingui();
  const params = useParams({ strict: false }) as {
    journalId?: string;
    momentId?: string;
  };
  const search = useSearch({ strict: false }) as {
    q?: string;
    month?: string;
    date?: string;
  } & Parameters<typeof scopeSearchFrom>[0];
  const navigate = useNavigate();
  const journals = useJournalLookup();
  const moods = useMoodLookup();
  // The same scope as the list beside it: a journal, or a person / tag /
  // activity / mood / goal carried in the URL (docs/domain/moments.md).
  const scope = useMomentScope();
  const phone = usePhone();
  const scopeSearch = scopeSearchFrom(search);
  const timezone = viewerTimezone();
  const today = todayInTimezone(timezone);
  const month =
    search.month && isMonthKey(search.month)
      ? search.month
      : currentMonth(timezone);
  const weekStartsOn = useWeekStartsOn();
  const { start, end } = gridRange(month, weekStartsOn);
  const cells = buildMonthGrid(month, weekStartsOn);
  const { year, monthIndex } = monthParts(month);
  const years = yearOptions(year);

  const calendar = useQuery(
    momentCalendarQuery({ ...scope.filters, start, end }),
  );
  const scrollRef = usePaneScrollRestoration<HTMLDivElement>(
    "calendar",
    calendar.isLoading,
  );
  const byDay = new Map<string, MomentCalendarItem>(
    (calendar.data ?? []).map((item) => [item.logged_date_tz, item]),
  );

  const listRoute = params.journalId ? "/journals/$journalId" : "/timeline";
  const listParams = params.journalId
    ? { journalId: params.journalId }
    : undefined;
  const baseSearch = {
    q: search.q ?? "",
    ...scopeSearch,
    view: "calendar" as const,
    month,
  };

  const goToMonth = (next: string) =>
    navigate({
      to: listRoute,
      params: listParams,
      search: { ...baseSearch, month: next },
      replace: true,
    });

  const gridRef = useRef<HTMLDivElement>(null);
  useSwipeMonths(gridRef, (step) => void goToMonth(shiftMonth(month, step)));

  const previousMonth = (
    <IconButton
      label={t`Previous month`}
      variant="ghost"
      onClick={() => goToMonth(shiftMonth(month, -1))}
    >
      <ChevronLeft aria-hidden="true" size={16} />
    </IconButton>
  );

  return (
    <section className="jv-shell__list" aria-label={t`Calendar`}>
      {phone ? (
        <PhoneListHeader scope={scope} search={search} />
      ) : (
        <PageBar
          className="jv-page-bar--compact-only"
          leading={<NavigationButton />}
          title={<span className="jv-label jv-truncate">{scope.title}</span>}
        />
      )}

      <header
        className={cx("jv-list-header", phone && "jv-list-header--below")}
      >
        {!phone && (
          <>
            {isEntityScope(scope) && (
              <ScopeClearLink view="calendar" month={month} />
            )}
            <div className="jv-list-header__row">
              <PaneHeading className="jv-display jv-list-header__title">
                {isEntityScope(scope) && scope.glyph}
                <span className="jv-truncate">
                  {isEntityScope(scope) ? scope.title : t`Calendar`}
                </span>
              </PaneHeading>
              <ListViewSwitch className="jv-list-header__switch" />
            </div>
          </>
        )}
        <div className="jv-calendar__nav">
          {!phone && previousMonth}
          <div className="jv-calendar__picker">
            <label className="sr-only" htmlFor="jv-calendar-month">
              <Trans>Month</Trans>
            </label>
            <NativeSelect
              id="jv-calendar-month"
              className="jv-calendar__select"
              value={monthIndex}
              onChange={(event) =>
                goToMonth(monthKeyOf(year, Number(event.target.value)))
              }
            >
              {monthNames(phone ? "short" : "long").map((name, index) => (
                <option key={name} value={index}>
                  {name}
                </option>
              ))}
            </NativeSelect>
            <label className="sr-only" htmlFor="jv-calendar-year">
              <Trans>Year</Trans>
            </label>
            <NativeSelect
              id="jv-calendar-year"
              className="jv-calendar__select"
              value={year}
              onChange={(event) =>
                goToMonth(monthKeyOf(Number(event.target.value), monthIndex))
              }
            >
              {years.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </NativeSelect>
          </div>
          {/* No `aria-live` of its own: a dialog leaves pages with one readable
              behind it, and `status` announces all the same. */}
          <span className="sr-only" role="status">
            {monthLabel(month)}
          </span>
          {/* Together on a phone, so that large text wraps them as a pair. */}
          <span className="jv-calendar__steps">
            {phone && previousMonth}
            <IconButton
              label={t`Next month`}
              variant="ghost"
              onClick={() => goToMonth(shiftMonth(month, 1))}
            >
              <ChevronRight aria-hidden="true" size={16} />
            </IconButton>
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="jv-calendar__today"
            nativeButton={false}
            render={
              <Link
                to={listRoute}
                params={listParams}
                search={{
                  ...baseSearch,
                  month: today.slice(0, 7),
                  date: today,
                }}
                replace
              />
            }
          >
            <Trans>Today</Trans>
          </Button>
        </div>
      </header>

      <div className="jv-calendar__scroll" ref={scrollRef}>
        <div className="jv-calendar__month" ref={gridRef}>
          {calendar.isError ? (
            <StatusView
              role="alert"
              tone="danger"
              icon={<TriangleAlert size={20} />}
              title={t`The calendar could not be loaded`}
              description={t`Check your connection and try again.`}
              action={
                <Button variant="secondary" onClick={() => calendar.refetch()}>
                  <Trans>Try again</Trans>
                </Button>
              }
            />
          ) : (
            <div className="jv-calendar__grid">
              {weekdayLabels(weekStartsOn).map((label) => (
                <div key={label} className="jv-calendar__weekday">
                  {label}
                </div>
              ))}
              {calendar.isLoading
                ? cells.map((cell) => (
                    <div key={cell.iso} className="jv-calendar__cell">
                      <Skeleton height="1.1rem" width="1.1rem" />
                    </div>
                  ))
                : cells.map((cell) => {
                    const item = byDay.get(cell.iso);
                    const mood = moods.get(item?.primary_mood_id);
                    const tint = mood ? moodColor(mood.color_value) : undefined;
                    const isToday = cell.iso === today;
                    const isSelected = cell.iso === search.date;
                    if (!item) {
                      return (
                        <Link
                          key={cell.iso}
                          to={listRoute}
                          params={listParams}
                          search={{ ...baseSearch, date: cell.iso }}
                          replace
                          aria-label={t`${formatDayHeading(cell.iso)}, no moments`}
                          aria-current={isSelected ? "date" : undefined}
                          className={cx(
                            "jv-calendar__cell",
                            "jv-calendar__cell--empty",
                            !cell.inMonth && "is-outside",
                            isToday && "is-today",
                            isSelected && "is-selected",
                          )}
                        >
                          <span className="jv-calendar__day" aria-hidden="true">
                            {cell.day}
                          </span>
                        </Link>
                      );
                    }
                    return (
                      <Link
                        key={cell.iso}
                        to={listRoute}
                        params={listParams}
                        search={{ ...baseSearch, date: cell.iso }}
                        replace
                        aria-label={`${formatDayHeading(cell.iso)}, ${plural(
                          item.moment_count ?? 0,
                          { one: "# moment", other: "# moments" },
                        )}`}
                        aria-current={isSelected ? "date" : undefined}
                        className={cx(
                          "jv-calendar__cell",
                          "jv-calendar__cell--filled",
                          tint && "has-mood",
                          !cell.inMonth && "is-outside",
                          isToday && "is-today",
                          isSelected && "is-selected",
                        )}
                        style={
                          tint
                            ? ({ "--mood-accent": tint } as React.CSSProperties)
                            : undefined
                        }
                      >
                        {item.thumbnail_url && (
                          <span
                            className="jv-calendar__thumb"
                            style={{
                              backgroundImage: mediaBackgroundImage(
                                item.thumbnail_url,
                              ),
                            }}
                            aria-hidden="true"
                          />
                        )}
                        <span className="jv-calendar__day" aria-hidden="true">
                          {cell.day}
                        </span>
                        <span className="jv-calendar__count" aria-hidden="true">
                          {item.moment_count}
                        </span>
                      </Link>
                    );
                  })}
            </div>
          )}
        </div>
        {!calendar.isError && search.date && (
          <SelectedDay
            date={search.date}
            month={month}
            timezone={timezone}
            scope={scope}
            scopeSearch={scopeSearch}
            journalId={params.journalId}
            momentId={params.momentId}
            q={search.q ?? ""}
            journals={journals}
          />
        )}
      </div>
    </section>
  );
}

function SelectedDay({
  date,
  month,
  timezone,
  scope,
  scopeSearch,
  journalId,
  momentId,
  q,
  journals,
}: {
  date: string;
  month: string;
  timezone: string;
  scope: MomentScope;
  scopeSearch: Record<string, string>;
  journalId?: string;
  momentId?: string;
  q: string;
  journals: ReturnType<typeof useJournalLookup>;
}) {
  const { t } = useLingui();
  const offline = useBootMode() === "offline-restricted";
  const data = useInfiniteQuery(
    momentsQuery({ ...scope.filters, start_date: date, end_date: date }),
  );
  const moments = data.data?.pages.flatMap((page) => page.items) ?? [];
  const canWrite =
    !journalId || journalPermissions(journals.get(journalId)).can_create_entry;

  return (
    <section
      className="jv-calendar__day-panel"
      aria-label={formatDayHeading(date)}
    >
      <div className="jv-calendar__day-header">
        <h2 className="jv-section-title jv-calendar__day-heading">
          {formatDayHeading(date)}
        </h2>
        {canWrite && (
          <Button
            variant="secondary"
            size="sm"
            disabled={offline}
            title={offline ? t`New entries need a connection` : t`New entry`}
            {...(offline
              ? {}
              : {
                  nativeButton: false,
                  render: (
                    <Link
                      to={
                        journalId ? "/journals/$journalId/new" : "/timeline/new"
                      }
                      params={journalId ? { journalId } : undefined}
                      search={{ q, date }}
                    />
                  ),
                })}
          >
            <Plus aria-hidden="true" size={14} />
            <Trans>New entry</Trans>
          </Button>
        )}
      </div>
      {/* Its photos start a new entry, so not in a journal you only view. */}
      {canWrite && (
        <CalendarDayImmichStrip
          key={date}
          date={date}
          timezone={timezone}
          journalId={journalId}
          q={q}
          offline={offline}
        />
      )}
      {data.isLoading && (
        <div className="jv-calendar__day-loading" role="status">
          <Skeleton height="3.5rem" />
          <Skeleton height="3.5rem" />
        </div>
      )}
      {data.isError && (
        <StatusView
          role="alert"
          tone="danger"
          icon={<TriangleAlert size={20} />}
          title={t`That day's moments could not be loaded`}
          action={
            <Button variant="secondary" onClick={() => data.refetch()}>
              <Trans>Try again</Trans>
            </Button>
          }
        />
      )}
      {!data.isLoading && !data.isError && !moments.length && (
        <StatusView
          icon={<CalendarRange size={20} />}
          title={t`Nothing written this day`}
        />
      )}
      {moments.map((moment) => (
        <MomentListItem
          key={moment.id}
          moment={moment}
          journal={journals.get(moment.entry?.journal_id)}
          journalId={journalId}
          selected={moment.id === momentId}
          search={q}
          view="calendar"
          month={month}
          date={date}
          scopeSearch={scopeSearch}
        />
      ))}
    </section>
  );
}
