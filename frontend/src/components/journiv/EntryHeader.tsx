import type { ReactNode } from "react";
import type {
  JournalResponse,
  MomentResponse,
} from "../../api/generated/types.gen";
import { formatDayLong, formatTimeOfDay } from "../../lib/datetime";
import { MomentMeta } from "./MomentMeta";
import { JournalBadge } from "./JournalBadge";

/**
 * The document header shared by the reader and the editor.
 *
 * Both surfaces MUST use this component so that reading and writing cannot
 * drift apart typographically. If the entry has no title, the date becomes the
 * page heading — a title is never invented.
 *
 * `title` is a slot: the reader passes an <h1>, the editor passes its title
 * field. When it is omitted this component renders the date as the <h1>.
 *
 * `dateHeading` is the level of that date heading, for a header inside a page
 * that has its own <h1>.
 *
 * `dateControl` is likewise a slot: the editor passes an interactive control
 * that edits the Moment's `logged_at_utc` (docs/features/editor.md); the reader passes
 * nothing and the date/time renders as plain text.
 */
export function EntryHeader({
  loggedAtUtc,
  loggedTimezone,
  moment,
  journal,
  showJournal = true,
  title,
  dateHeading: DateHeading = "h1",
  dateControl,
  kindLabel,
  byline,
  children,
}: {
  loggedAtUtc: string;
  loggedTimezone: string;
  /** Optional: a new entry has no Moment yet, so metadata is simply absent. */
  moment?: MomentResponse;
  journal?: JournalResponse;
  /**
   * Whether the journal belongs in the header metadata. The reader has no other
   * place for it and leaves this `true`; the editor sets it `false` when its
   * PageBar already shows the journal selector, so it is not named twice.
   */
  showJournal?: boolean;
  title?: ReactNode;
  dateHeading?: "h1" | "h2";
  /** Editor-only: replaces the static date/time line with an editable control. */
  dateControl?: ReactNode;
  kindLabel?: string | null;
  /** Who wrote and last edited it, in a shared journal. */
  byline?: ReactNode;
  children?: ReactNode;
}) {
  const day = formatDayLong(loggedAtUtc, loggedTimezone);
  const time = formatTimeOfDay(loggedAtUtc, loggedTimezone);

  return (
    <header className="jv-entry-header">
      {title ? (
        <>
          {dateControl ?? (
            <p className="jv-entry-header__date jv-meta">
              {day} · {time}
            </p>
          )}
          {title}
        </>
      ) : (
        <>
          <DateHeading className="jv-entry-title jv-entry-title--date">
            {day}
          </DateHeading>
          {dateControl ?? (
            <p className="jv-entry-header__date jv-meta">
              {time}
              {kindLabel ? ` · ${kindLabel}` : ""}
            </p>
          )}
        </>
      )}
      {byline}
      {moment ? (
        <MomentMeta
          moment={moment}
          journal={showJournal ? journal : undefined}
          surface="reader"
          className="jv-entry-header__meta"
        />
      ) : (
        showJournal &&
        journal && (
          <div className="jv-meta jv-meta-row jv-entry-header__meta">
            <span className="jv-meta-cell">
              <JournalBadge journal={journal} />
            </span>
          </div>
        )
      )}
      {children}
    </header>
  );
}
