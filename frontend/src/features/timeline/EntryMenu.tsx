import { useLingui } from "@lingui/react/macro";
import { NotebookPen, Pencil } from "lucide-react";
import { type RefObject, useMemo, useRef, useState } from "react";
import type { MomentResponse } from "../../api/generated/types.gen";
import {
  AppAdaptiveMenu,
  type AppMenuAction,
} from "../../components/journiv/AppAdaptiveMenu";
import { momentLeadText, momentTitle, truncate } from "../../lib/moment";
import type { useJournalLookup } from "../../lib/useJournalLookup";
import { entryPermissions, useEntryActions } from "../reader/useEntryActions";
import { type RowPoint, useRowMenuGesture } from "./useRowMenuGesture";

/**
 * The menu of a timeline row: what the open entry offers, without opening it
 * (docs/features/timeline.md). Opened by resting a finger on the row, by right
 * click or by the keyboard's menu key.
 */
export function EntryMenu({
  listRef,
  moments,
  journals,
  journalId,
  search,
}: {
  /** Holds the rows, each inside a `data-moment-id`. */
  listRef: RefObject<HTMLElement | null>;
  moments: MomentResponse[];
  journals: ReturnType<typeof useJournalLookup>;
  journalId?: string;
  search: string;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  // Kept after closing: the menu shows it until it has gone.
  const [target, setTarget] = useState<{ id: string; at: RowPoint }>();
  const rowRef = useRef<HTMLElement | null>(null);
  const { offline, favoriteAction, menuActions, deleteDialog } =
    useEntryActions();

  const actionsFor = (moment: MomentResponse): AppMenuAction[] => {
    const { canFavorite, canEdit, canDelete } = entryPermissions(
      moment,
      journals.get(moment.entry?.journal_id),
    );
    const params = { momentId: moment.id };
    return [
      ...(canFavorite
        ? [
            {
              kind: "command" as const,
              id: "favorite",
              ...favoriteAction(moment, Boolean(moment.entry?.is_favorite)),
            },
          ]
        : []),
      ...(canEdit
        ? [
            {
              kind: "link" as const,
              id: "edit",
              ...(moment.entry
                ? {
                    label: offline ? t`Edit (needs a connection)` : t`Edit`,
                    icon: Pencil,
                  }
                : {
                    label: offline ? t`Write (needs a connection)` : t`Write`,
                    icon: NotebookPen,
                  }),
              disabled: offline,
              link: journalId
                ? {
                    to: "/journals/$journalId/$momentId/edit" as const,
                    params: { ...params, journalId },
                    search: { q: search },
                  }
                : {
                    to: "/timeline/$momentId/edit" as const,
                    params,
                    search: { q: search },
                  },
            },
          ]
        : []),
      ...menuActions(moment, { canDelete }),
    ];
  };

  const find = (id?: string) => moments.find((moment) => moment.id === id);
  const mark = (row: HTMLElement | null) => {
    rowRef.current?.removeAttribute("data-menu-open");
    row?.setAttribute("data-menu-open", "");
    if (row) rowRef.current = row;
  };

  useRowMenuGesture(listRef, ".jv-moment", (row, at) => {
    const id = row.closest<HTMLElement>("[data-moment-id]")?.dataset.momentId;
    const moment = find(id);
    if (!id || !moment || !actionsFor(moment).length) return false;
    mark(row);
    setTarget({ id, at });
    setOpen(true);
    return true;
  });

  // The entry can go while its menu is still closing.
  const last = useRef<MomentResponse | undefined>(undefined);
  const moment = find(target?.id) ?? last.current;
  last.current = moment;
  const anchor = useMemo(
    () =>
      target && {
        getBoundingClientRect: () =>
          DOMRect.fromRect({ x: target.at.x, y: target.at.y }),
      },
    [target],
  );

  return (
    <>
      {moment && (
        <AppAdaptiveMenu
          label={t`Moment actions`}
          heading={
            momentTitle(moment) ?? truncate(momentLeadText(moment) ?? "", 80)
          }
          actions={actionsFor(moment)}
          trigger={null}
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) mark(null);
          }}
          anchor={anchor}
          align="start"
          finalFocus={rowRef}
        />
      )}
      {deleteDialog}
    </>
  );
}
