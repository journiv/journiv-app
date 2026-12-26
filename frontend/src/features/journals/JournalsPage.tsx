import { Trans, useLingui } from "@lingui/react/macro";
import { useSearch } from "@tanstack/react-router";
import { NotebookText, Plus, TriangleAlert } from "lucide-react";
import { useState } from "react";
import type { JournalResponse } from "../../api/generated/types.gen";
import { useBootMode } from "../../app/offline/offlineMode";
import { PageBar } from "../../components/journiv/PageBar";
import { StatusView } from "../../components/journiv/StatusView";
import { Button } from "../../components/ui/button";
import { Skeleton } from "../../components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "../../components/ui/toggle-group";
import { groupJournals, reorderWithinGroup } from "../../lib/journalOrder";
import { useJournalLookup } from "../../lib/useJournalLookup";
import { usePaneScrollRestoration } from "../../lib/usePaneScrollRestoration";
import { InvitationsSection } from "../sharing/InvitationsSection";
import { isMemberJournal } from "../sharing/permissions";
import { SharingDialog } from "../sharing/SharingDialog";
import { NavigationButton } from "../shell/NavigationButton";
import { DeleteJournalDialog } from "./DeleteJournalDialog";
import { JournalFormDialog, type JournalFormValues } from "./JournalFormDialog";
import { JournalRow } from "./JournalRow";
import { useJournalMutations } from "./useJournalMutations";
import "./journals.css";

export function JournalsPage() {
  const { t } = useLingui();
  const { q = "" } = useSearch({ strict: false }) as { q?: string };
  // The journals themselves are on this device; changing one needs the server.
  const offline = useBootMode() === "offline-restricted";
  const { journals, isLoading, isError, refetch } = useJournalLookup();
  const {
    create,
    update,
    toggleFavorite,
    setArchived,
    reorder,
    setIncludeInTimeline,
    remove,
  } = useJournalMutations();
  const scrollRef = usePaneScrollRestoration<HTMLDivElement>(
    "journals",
    isLoading,
  );

  const [formOpen, setFormOpen] = useState(false);
  const [formJournal, setFormJournal] = useState<JournalResponse | undefined>();
  const [deleteTarget, setDeleteTarget] = useState<JournalResponse | null>(
    null,
  );

  const [sharingId, setSharingId] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "shared">("all");
  // Re-read from the cache so the dialog follows role and co-editing changes.
  const sharingJournal = journals.find((j) => j.id === sharingId);
  const hasMemberJournals = journals.some(isMemberJournal);
  const showShared = filter === "shared" && hasMemberJournals;
  const { active, archived } = groupJournals(
    showShared ? journals.filter(isMemberJournal) : journals,
  );
  const favs = active.filter((j) => j.is_favorite);
  const rest = active.filter((j) => !j.is_favorite);

  function openCreate() {
    create.reset();
    update.reset();
    setFormJournal(undefined);
    setFormOpen(true);
  }
  function openEdit(journal: JournalResponse) {
    create.reset();
    update.reset();
    setFormJournal(journal);
    setFormOpen(true);
  }
  async function submitForm(values: JournalFormValues) {
    if (formJournal) {
      await update.mutateAsync({ id: formJournal.id, body: values });
    } else {
      await create.mutateAsync(values);
    }
    setFormOpen(false);
  }
  function openDelete(journal: JournalResponse) {
    remove.reset();
    setDeleteTarget(journal);
  }
  async function confirmDelete() {
    if (!deleteTarget) return;
    await remove.mutateAsync(deleteTarget.id);
    setDeleteTarget(null);
  }
  function move(id: string, direction: "up" | "down") {
    const updates = reorderWithinGroup(journals, id, direction);
    if (updates) reorder.mutate({ updates });
  }

  function renderRow(journal: JournalResponse, peers: JournalResponse[]) {
    return (
      <JournalRow
        key={journal.id}
        journal={journal}
        search={q}
        readOnly={offline}
        // The filter hides journals a move would pass, so no moving there.
        canMoveUp={!showShared && peers[0]?.id !== journal.id}
        canMoveDown={!showShared && peers[peers.length - 1]?.id !== journal.id}
        onRename={openEdit}
        onEditAppearance={openEdit}
        onDelete={openDelete}
        onToggleFavorite={(j) => toggleFavorite.mutate(j)}
        onSetArchived={(id, archived) => setArchived.mutate({ id, archived })}
        onMove={move}
        onShare={(j) => setSharingId(j.id)}
        onSetIncludeInTimeline={(id, include) =>
          setIncludeInTimeline.mutate({ id, include })
        }
      />
    );
  }

  return (
    <section className="jv-shell__list" aria-label={t`Journals`}>
      <PageBar
        className="jv-page-bar--compact-only"
        leading={<NavigationButton />}
        title={
          <span className="jv-label jv-truncate">
            <Trans>Journals</Trans>
          </span>
        }
      />

      <header className="jv-journals__header">
        <h1 className="jv-display jv-journals__heading">
          <Trans>Journals</Trans>
        </h1>
        {!offline && (
          <Button variant="secondary" onClick={openCreate}>
            <Plus aria-hidden="true" size={16} />
            <Trans>New journal</Trans>
          </Button>
        )}
      </header>

      <div className="jv-journals__scroll" ref={scrollRef}>
        {!offline && <InvitationsSection />}

        {hasMemberJournals && !isLoading && !isError && (
          <div className="jv-journals__filter">
            <ToggleGroup
              spacing={0}
              variant="outline"
              size="sm"
              aria-label={t`Show journals`}
              value={[filter]}
              onValueChange={([next]) => {
                if (next) setFilter(next as "all" | "shared");
              }}
            >
              <ToggleGroupItem value="all">
                <Trans>All</Trans>
              </ToggleGroupItem>
              <ToggleGroupItem value="shared">
                <Trans>Shared with me</Trans>
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
        )}
        {isLoading && (
          <ul
            className="jv-jlist"
            role="status"
            aria-label={t`Loading journals`}
          >
            {["a", "b", "c", "d"].map((k) => (
              <li className="jv-jrow jv-jrow--skeleton" key={k}>
                <Skeleton height="1rem" width="1rem" />
                <span className="jv-jrow__text">
                  <Skeleton height="0.95rem" width="42%" />
                  <Skeleton height="0.8rem" width="70%" />
                  <Skeleton height="0.8rem" width="55%" />
                </span>
              </li>
            ))}
          </ul>
        )}

        {isError && (
          <StatusView
            role="alert"
            tone="danger"
            icon={<TriangleAlert size={20} />}
            title={t`Journals could not be loaded`}
            description={t`Check your connection and try again.`}
            action={
              <Button variant="secondary" onClick={() => refetch()}>
                <Trans>Try again</Trans>
              </Button>
            }
          />
        )}

        {!isLoading && !isError && !journals.length && (
          <StatusView
            icon={<NotebookText size={20} />}
            title={t`No journals yet`}
            description={t`Create a journal to group the moments you write.`}
            action={
              <Button variant="secondary" onClick={openCreate}>
                <Plus aria-hidden="true" size={16} />
                <Trans>New journal</Trans>
              </Button>
            }
          />
        )}

        {!isLoading && !isError && active.length > 0 && (
          <ul className="jv-jlist">
            {favs.map((j) => renderRow(j, favs))}
            {rest.map((j) => renderRow(j, rest))}
          </ul>
        )}

        {!isLoading && !isError && archived.length > 0 && (
          <details className="jv-journals__archived">
            <summary className="jv-journals__archived-summary">
              <Trans>Archived ({archived.length})</Trans>
            </summary>
            <ul className="jv-jlist">
              {archived.map((j) => renderRow(j, []))}
            </ul>
          </details>
        )}
      </div>

      <JournalFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        journal={formJournal}
        onSubmit={submitForm}
        submitting={create.isPending || update.isPending}
        failed={create.isError || update.isError}
      />
      {sharingJournal && (
        <SharingDialog
          open
          journal={sharingJournal}
          onOpenChange={(open) => !open && setSharingId(null)}
        />
      )}
      {deleteTarget && (
        <DeleteJournalDialog
          open
          onOpenChange={(open) => !open && setDeleteTarget(null)}
          journal={deleteTarget}
          onConfirm={confirmDelete}
          onArchiveInstead={() => {
            setArchived.mutate({ id: deleteTarget.id, archived: true });
            setDeleteTarget(null);
          }}
          deleting={remove.isPending}
          failed={remove.isError}
        />
      )}
    </section>
  );
}
