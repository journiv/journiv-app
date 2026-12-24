import { plural } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { ImageOff, Users } from "lucide-react";
import type {
  JournalResponse,
  UserSummary,
} from "../../api/generated/types.gen";
import { formatNumber } from "../../app/i18n/i18n";
import { isSharedJournal, personName } from "./permissions";
import "./sharing.css";

/**
 * The editor's reminder that other people read this journal, and, when you are
 * editing someone else's entry, what you can change (sharing plan §5.11,
 * item 5). Renders nothing for a journal nobody else sees.
 */
export function SharedJournalNotice({
  journal,
  editingAuthor,
}: {
  journal?: JournalResponse;
  /** Set when the entry is someone else's: you change only its title and text. */
  editingAuthor?: UserSummary | null;
}) {
  if (!journal || !isSharedJournal(journal)) return null;
  const count = journal.member_count ?? 0;
  const people = formatNumber(count);
  return (
    <div className="jv-shared-notice jv-meta" role="note">
      <p>
        <Users aria-hidden="true" size={14} />
        <span>
          {plural(count, {
            one: `Shared with ${people} person. They can read this entry.`,
            other: `Shared with ${people} people. They can read this entry.`,
          })}
        </span>
      </p>
      {editingAuthor !== undefined && (
        <p>
          <ImageOff aria-hidden="true" size={14} />
          <span>
            <Trans>
              You are editing {personName(editingAuthor)}’s entry. You can
              change its title and text; only the author can add or remove
              photos, recordings and details.
            </Trans>
          </span>
        </p>
      )}
    </div>
  );
}
