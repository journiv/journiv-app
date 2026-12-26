import { i18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import {
  Archive as ArchiveIcon,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  Clock3,
  Palette,
  Pencil,
  Star,
  Trash2,
  Users,
} from "lucide-react";
import type { JournalResponse } from "../../api/generated/types.gen";
import { formatNumber } from "../../app/i18n/i18n";
import {
  AppAdaptiveMenu,
  type AppMenuAction,
} from "../../components/journiv/AppAdaptiveMenu";
import { JournalDot } from "../../components/journiv/JournalBadge";
import { IconButton } from "../../components/ui/icon-button";
import { formatDateMedium, formatDateShort } from "../../lib/datetime";
import {
  isMemberJournal,
  journalPermissions,
  journalRole,
  personName,
} from "../sharing/permissions";
import { ROLE_LABEL } from "../sharing/roleCopy";

/** Who else is in a shared journal: "Shared with 3 people", or for a member
 *  "Ana’s journal · Writer". Null for an unshared journal. */
function sharingLine(journal: JournalResponse): string | null {
  if (isMemberJournal(journal)) {
    const owner = personName(journal.owner);
    const role = i18n._(ROLE_LABEL[journalRole(journal)]);
    return i18n._(msg`${owner}’s journal · ${role}`);
  }
  if (!journal.is_shared) return null;
  const count = journal.member_count ?? 0;
  const people = formatNumber(count);
  return plural(count, {
    one: `Shared with ${people} person`,
    other: `Shared with ${people} people`,
  });
}

function entriesText(journal: JournalResponse): string {
  if (journal.entry_count <= 0) return i18n._(msg`No entries yet`);
  // Formatted like dates (formatNumber), not with Lingui's `#`.
  const entries = formatNumber(journal.entry_count);
  return plural(journal.entry_count, {
    one: `${entries} entry`,
    other: `${entries} entries`,
  });
}

function countsLine(journal: JournalResponse): string {
  if (journal.entry_count <= 0) return entriesText(journal);
  const words = formatNumber(journal.total_words);
  return [
    entriesText(journal),
    plural(journal.total_words, {
      one: `${words} word`,
      other: `${words} words`,
    }),
  ].join(" · ");
}

/** All a phone has room for. Who else is in a journal matters more than when it
 *  was last written in; the rest is in the journal itself. */
function phoneLine(journal: JournalResponse): string {
  const shared = sharingLine(journal);
  if (shared) return `${shared} · ${entriesText(journal)}`;
  if (!journal.last_entry_at) return entriesText(journal);
  const date = formatDateShort(journal.last_entry_at);
  return `${entriesText(journal)} · ${i18n._(msg`Latest ${date}`)}`;
}

export function JournalRow({
  journal,
  search,
  readOnly = false,
  canMoveUp,
  canMoveDown,
  onRename,
  onEditAppearance,
  onDelete,
  onToggleFavorite,
  onSetArchived,
  onMove,
  onShare,
  onSetIncludeInTimeline,
}: {
  journal: JournalResponse;
  search: string;
  /** Nothing about the journal can be changed now. */
  readOnly?: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onRename: (journal: JournalResponse) => void;
  onEditAppearance: (journal: JournalResponse) => void;
  onDelete: (journal: JournalResponse) => void;
  onToggleFavorite: (journal: JournalResponse) => void;
  onSetArchived: (id: string, archived: boolean) => void;
  onMove: (id: string, direction: "up" | "down") => void;
  onShare: (journal: JournalResponse) => void;
  onSetIncludeInTimeline: (id: string, include: boolean) => void;
}) {
  const { t } = useLingui();
  const archived = journal.is_archived;
  const perms = journalPermissions(journal);
  const member = isMemberJournal(journal);
  const shared = sharingLine(journal);
  const includeInTimeline = journal.include_in_timeline ?? true;
  const menuActions: AppMenuAction[] = [
    {
      kind: "command",
      id: "share",
      label: perms.can_invite ? t`Share…` : t`People…`,
      icon: Users,
      onSelect: () => onShare(journal),
    },
    ...(perms.can_manage_journal
      ? ([
          {
            kind: "command",
            id: "rename",
            label: t`Rename`,
            icon: Pencil,
            onSelect: () => onRename(journal),
          },
          {
            kind: "command",
            id: "appearance",
            label: t`Edit appearance`,
            icon: Palette,
            onSelect: () => onEditAppearance(journal),
          },
        ] satisfies AppMenuAction[])
      : []),
    // A member chooses whether someone else's journal fills their timeline.
    ...(member
      ? ([
          {
            kind: "command",
            id: "timeline",
            label: includeInTimeline
              ? t`Hide from my timeline`
              : t`Show in my timeline`,
            icon: Clock3,
            onSelect: () =>
              onSetIncludeInTimeline(journal.id, !includeInTimeline),
          },
        ] satisfies AppMenuAction[])
      : []),
    // Ordering and archiving are meaningless for an already-archived journal.
    ...(archived
      ? []
      : ([
          {
            kind: "command",
            id: "move-up",
            label: t`Move up`,
            icon: ArrowUp,
            disabled: !canMoveUp,
            onSelect: () => onMove(journal.id, "up"),
          },
          {
            kind: "command",
            id: "move-down",
            label: t`Move down`,
            icon: ArrowDown,
            disabled: !canMoveDown,
            onSelect: () => onMove(journal.id, "down"),
          },
          {
            kind: "command",
            id: "archive",
            label: t`Archive`,
            icon: ArchiveIcon,
            onSelect: () => onSetArchived(journal.id, true),
          },
        ] satisfies AppMenuAction[])),
    ...(perms.can_delete_journal
      ? ([
          {
            kind: "command",
            id: "delete",
            label: t`Delete…`,
            icon: Trash2,
            destructive: true,
            separatorBefore: true,
            onSelect: () => onDelete(journal),
          },
        ] satisfies AppMenuAction[])
      : []),
  ];

  return (
    <li className="jv-jrow">
      <Link
        to="/journals/$journalId"
        params={{ journalId: journal.id }}
        search={{ q: search }}
        className="jv-jrow__link"
      >
        <JournalDot journal={journal} size={16} className="jv-jrow__glyph" />
        <span className="jv-jrow__text">
          <span className="jv-jrow__title jv-truncate">{journal.title}</span>
          {journal.description && (
            <span className="jv-jrow__desc jv-truncate">
              {journal.description}
            </span>
          )}
          <span className="jv-jrow__phone jv-meta">
            {shared && <Users aria-hidden="true" size={12} />}
            <span className="jv-truncate">{phoneLine(journal)}</span>
          </span>
          <span className="jv-jrow__stats jv-meta">
            {shared && (
              <span className="jv-jrow__shared jv-truncate">
                <Users aria-hidden="true" size={12} />
                {shared}
              </span>
            )}
            <span className="jv-truncate">{countsLine(journal)}</span>
            {journal.last_entry_at && (
              <span className="jv-jrow__last jv-truncate">
                <Trans>
                  Last entry {formatDateMedium(journal.last_entry_at)}
                </Trans>
              </span>
            )}
          </span>
        </span>
      </Link>

      {!readOnly && (
        <div className="jv-jrow__actions">
          {archived ? (
            <IconButton
              label={t`Unarchive ${journal.title}`}
              onClick={() => onSetArchived(journal.id, false)}
            >
              <ArchiveRestore aria-hidden="true" size={16} />
            </IconButton>
          ) : (
            <IconButton
              label={
                journal.is_favorite
                  ? t`Remove ${journal.title} from favorites`
                  : t`Add ${journal.title} to favorites`
              }
              aria-pressed={journal.is_favorite}
              className={journal.is_favorite ? "is-active" : undefined}
              onClick={() => onToggleFavorite(journal)}
            >
              <Star
                aria-hidden="true"
                size={16}
                fill={journal.is_favorite ? "currentColor" : "none"}
              />
            </IconButton>
          )}

          <AppAdaptiveMenu
            label={t`Actions for ${journal.title}`}
            align="end"
            actions={menuActions}
          />
        </div>
      )}
    </li>
  );
}
