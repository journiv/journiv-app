import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ChevronDown, History, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import { sessionStore } from "../../api/auth/session";
import type { MomentResponse } from "../../api/generated/types.gen";
import { onThisDayQuery, userSettingsQuery } from "../../api/query/options";
import { formatLocale } from "../../app/i18n/i18n";
import { IconButton } from "../../components/ui/icon-button";
import { cx } from "../../lib/cx";
import { todayInTimezone } from "../../lib/datetime";
import { momentLeadText, momentTitle, truncate } from "../../lib/moment";
import { hideOn, isHiddenOn } from "./onThisDayHidden";
import { useQuietArrival } from "./useQuietArrival";
import "./onThisDay.css";

/** The day whose entries were unfolded, so that they still are when the
 *  timeline is opened again. */
let unfoldedOn = "";

const yearOf = (moment: MomentResponse) => moment.logged_date_tz.slice(0, 4);
const nameOf = (moment: MomentResponse) =>
  momentTitle(moment) ?? truncate(momentLeadText(moment) ?? "", 120);

/**
 * One quiet row above the timeline for what was written on this date in earlier
 * years (docs/features/timeline.md). Draws nothing when there is nothing. Goes
 * into the pane together with the list, so that it knows which came first.
 */
export function OnThisDay({
  listSettled,
  selectedId,
}: {
  /** The timeline has loaded. This always comes after it. */
  listSettled: boolean;
  selectedId?: string;
}) {
  const { t } = useLingui();
  const ref = useRef<HTMLDivElement>(null);
  const entriesId = useId();
  const userId = sessionStore.getUserId() ?? "";
  const settings = useQuery({ ...userSettingsQuery(), enabled: listSettled });
  const today = todayInTimezone(settings.data?.time_zone || "UTC");
  const [hiddenDay, setHiddenDay] = useState("");
  const hidden = hiddenDay === today || isHiddenOn(userId, today);
  const { data } = useQuery({
    ...onThisDayQuery(today),
    enabled: listSettled && settings.isSuccess && !hidden,
  });
  const [unfolded, setUnfolded] = useState(unfoldedOn === today);

  // Deleting the writing can leave the rest of a Moment behind.
  const entries = data?.items.filter((moment) => moment.entry) ?? [];
  const arrival = useQuietArrival(
    ref,
    entries.length > 0 && settings.isSuccess && !hidden,
  );

  const hide = () => {
    hideOn(userId, today);
    setHiddenDay(today);
    // The button is about to go, and the focus with it.
    ref.current?.parentElement
      ?.querySelector<HTMLElement>(".jv-moment")
      ?.focus({ preventScroll: true });
  };

  const linkTo = (moment: MomentResponse) => ({
    to: "/timeline/$momentId" as const,
    params: { momentId: moment.id },
    search: { q: "" },
    "aria-current": moment.id === selectedId ? ("page" as const) : undefined,
  });
  const years = [...new Set(entries.map(yearOf))];
  const text = (detail: string) => (
    <>
      <History className="jv-memories__icon" aria-hidden="true" size={18} />
      <span className="jv-memories__text">
        <span className="jv-memories__title">{t`On this day`}</span>
        <span className="jv-meta jv-truncate">{detail}</span>
      </span>
    </>
  );

  return (
    <div
      ref={ref}
      className={cx("jv-memories", arrival === "opening" && "is-opening")}
    >
      {arrival !== "waiting" && (
        <section className="jv-memories__box" aria-label={t`On this day`}>
          <div className="jv-memories__head">
            {entries.length === 1 ? (
              <Link className="jv-memories__main" {...linkTo(entries[0])}>
                {text(`${yearOf(entries[0])}: ${nameOf(entries[0])}`)}
              </Link>
            ) : (
              <button
                type="button"
                className="jv-memories__main"
                aria-expanded={unfolded}
                aria-controls={entriesId}
                onClick={() => {
                  unfoldedOn = unfolded ? "" : today;
                  setUnfolded(!unfolded);
                }}
              >
                {text(new Intl.ListFormat(formatLocale()).format(years))}
                <ChevronDown
                  className="jv-memories__chevron"
                  aria-hidden="true"
                  size={16}
                />
              </button>
            )}
            <IconButton
              size="sm"
              className="jv-memories__hide"
              label={t`Hide for today`}
              onClick={hide}
            >
              <X aria-hidden="true" size={16} />
            </IconButton>
          </div>
          {entries.length > 1 && (
            <ul
              className="jv-memories__entries"
              id={entriesId}
              hidden={!unfolded}
            >
              {entries.map((moment) => (
                <li key={moment.id}>
                  <Link className="jv-memories__entry" {...linkTo(moment)}>
                    <span className="jv-meta">{yearOf(moment)}</span>
                    <span className="jv-clamp-2">{nameOf(moment)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
