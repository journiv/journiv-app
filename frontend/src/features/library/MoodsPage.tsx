import { i18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  ChevronRight,
  ListChecks,
  Menu,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  useId,
  useRef,
  useState,
} from "react";
import { api } from "../../api/client/api";
import type {
  MoodCreate,
  MoodGroupCreate,
  MoodGroupUpdate,
  MoodGroupWithMoodsResponse,
  MoodResponse,
  MoodUpdate,
} from "../../api/generated/types.gen";
import { queryKeys } from "../../api/query/keys";
import { moodGroupsQuery, moodsQuery } from "../../api/query/options";
import { formatNumber } from "../../app/i18n/i18n";
import {
  AppAdaptiveDialog,
  useOverlayAutoFocus,
} from "../../components/journiv/AppAdaptiveDialog";
import { AppAdaptiveMenu } from "../../components/journiv/AppAdaptiveMenu";
import { AppConfirmDialog } from "../../components/journiv/AppConfirmDialog";
import { EntityGlyph } from "../../components/journiv/EntityGlyph";
import { LibraryRow } from "../../components/journiv/LibraryRow";
import { PageBar } from "../../components/journiv/PageBar";
import { StatusView } from "../../components/journiv/StatusView";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "../../components/ui/field";
import { IconButton } from "../../components/ui/icon-button";
import { Input } from "../../components/ui/input";
import { SearchInput } from "../../components/ui/search-input";
import { Skeleton } from "../../components/ui/skeleton";
import {
  argbFromHex,
  colorFromArgb,
  ENTITY_COLOR_PRESETS,
} from "../../lib/color";
import { cx } from "../../lib/cx";
import { usePaneScrollRestoration } from "../../lib/usePaneScrollRestoration";
import { moodCategoryMeta } from "../insights/moodCategories";
import { useShell } from "../shell/AppShell";
import { type GroupItemCopy, GroupsManagerDialog } from "./GroupsManagerDialog";
import { MissingMoodGroupError, setMoodGroups } from "./moodGroupMembership";
import { viewMomentsAction } from "./viewMomentsAction";
import "./library.css";
import { NativeSelect } from "../../components/ui/native-select";

type MoodFormTarget =
  | { mode: "create"; groupIds: string[] }
  | {
      mode: "edit";
      mood: MoodResponse;
      /** A group save was started and has not succeeded, so the server may
       *  have any part of it: save the groups again even if they look
       *  unchanged. */
      groupsUnsaved?: boolean;
      /** The same for the name, score and colour. */
      definitionUnsaved?: boolean;
    };

/** `session` tells one opening of the form from the next, so a save that
 *  finishes after its form was dismissed can't change or close a newer one. */
type MoodFormState = MoodFormTarget & { session: number };

/** What the mood form asks to save. Unset parts were left unchanged. */
type MoodSave = {
  definition?: MoodCreate | MoodUpdate;
  groupIds?: string[];
};

function countLabel(count: number) {
  const n = formatNumber(count);
  return plural(count, { one: `${n} mood`, other: `${n} moods` });
}

const MOOD_GROUP_COPY: GroupItemCopy = {
  count: countLabel,
  manageIntro: msg`Rename, recolour or remove a group. Deleting a group never removes its moods.`,
  empty: msg`No groups yet. Create one to organise your moods.`,
  formIntro: msg`A group is a way to file the moods in your journal together.`,
  deleteNote: msg`Moods stay in your Library and are removed only from this group.`,
};

function GroupSection({
  title,
  quiet,
  colorValue,
  icon,
  count,
  open,
  onToggle,
  menu,
  children,
}: {
  title: string;
  quiet?: boolean;
  colorValue?: number | null;
  icon?: string | null;
  count: number;
  open: boolean;
  onToggle: () => void;
  menu?: ReactNode;
  children: ReactNode;
}) {
  const hex = colorFromArgb(colorValue);
  return (
    <section
      className={cx("jv-lib-section", quiet && "jv-lib-section--quiet")}
      style={hex ? ({ "--entity-accent": hex } as CSSProperties) : undefined}
    >
      <div className="jv-lib-section__head">
        <button
          type="button"
          className="jv-lib-section__toggle"
          aria-expanded={open}
          aria-label={`${title}, ${countLabel(count)}`}
          onClick={onToggle}
        >
          {open ? (
            <ChevronDown
              className="jv-lib-section__chevron"
              aria-hidden="true"
              size={16}
            />
          ) : (
            <ChevronRight
              className="jv-lib-section__chevron"
              aria-hidden="true"
              size={16}
            />
          )}
          {!quiet && (
            <EntityGlyph colorValue={colorValue} icon={icon} size={13} />
          )}
          <span className="jv-lib-section__name jv-section-title jv-truncate">
            {title}
          </span>
          <span className="jv-lib-section__rule" aria-hidden="true" />
        </button>
        <span className="jv-lib-section__count jv-meta">
          {countLabel(count)}
        </span>
        {menu ?? <span className="jv-lib-section__slot" aria-hidden="true" />}
      </div>
      {open && children}
    </section>
  );
}

function moodMeta(mood: MoodResponse) {
  const category = moodCategoryMeta(mood.category).label;
  return i18n._(msg`${category} · ${mood.score} out of 5`);
}

function MoodListItem({
  mood,
  onEdit,
  onDelete,
}: {
  mood: MoodResponse;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { t } = useLingui();
  return (
    <LibraryRow
      leading={<EntityGlyph colorValue={mood.color_value} size={16} />}
      title={mood.name}
      meta={moodMeta(mood)}
      actions={
        <AppAdaptiveMenu
          label={t`Actions for ${mood.name}`}
          align="end"
          actions={[
            viewMomentsAction({ mood: mood.id }),
            {
              kind: "command",
              id: "edit",
              label: t`Edit mood`,
              icon: Pencil,
              onSelect: onEdit,
            },
            {
              kind: "command",
              id: "delete",
              label: t`Delete mood…`,
              icon: Trash2,
              destructive: true,
              separatorBefore: true,
              onSelect: onDelete,
            },
          ]}
        />
      }
    />
  );
}

export function MoodsPage() {
  const { t } = useLingui();
  const shell = useShell();
  const qc = useQueryClient();
  const moodsResult = useQuery(moodsQuery());
  const groupsResult = useQuery(moodGroupsQuery());
  const loading = moodsResult.isLoading || groupsResult.isLoading;
  const scrollRef = usePaneScrollRestoration<HTMLDivElement>(
    "library:Moods",
    loading,
  );
  const moods = moodsResult.data ?? [];
  const groups = groupsResult.data ?? [];

  const [search, setSearch] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [ungroupedOpen, setUngroupedOpen] = useState<boolean>();
  const [moodForm, setMoodForm] = useState<MoodFormState>();
  const moodFormSession = useRef(0);
  const [deleteMoodTarget, setDeleteMoodTarget] = useState<MoodResponse>();
  const [deleteGroupTarget, setDeleteGroupTarget] =
    useState<MoodGroupWithMoodsResponse>();
  const [manageGroupTarget, setManageGroupTarget] =
    useState<MoodGroupWithMoodsResponse>();
  const [groupsManager, setGroupsManager] = useState<{
    initialGroup?: MoodGroupWithMoodsResponse;
  }>();

  const refresh = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: queryKeys.moods }),
      qc.invalidateQueries({ queryKey: queryKeys.moodGroups }),
      // A rename or category change shifts mood Insights labels/grouping.
      qc.invalidateQueries({ queryKey: queryKeys.insights }),
    ]);
  };
  const replaceMoodForm = (session: number, next?: MoodFormState) =>
    setMoodForm((current) => (current?.session === session ? next : current));
  const saveMood = useMutation({
    mutationFn: async ({
      state,
      save,
    }: {
      state: MoodFormState;
      save: MoodSave;
    }) => {
      let mood: MoodResponse;
      if (state.mode === "create") {
        mood = await api.createMood(save.definition as MoodCreate);
      } else {
        mood = state.mood;
        if (save.definition) {
          // A failed request may still have been saved: only its response was
          // lost. Trying again must then send the fields even if they were put
          // back to how the form opened.
          replaceMoodForm(state.session, { ...state, definitionUnsaved: true });
          mood = await api.updateMood(mood.id, save.definition);
        }
      }
      if (!save.groupIds) return;
      // The definition is saved from here on. If the groups fail, trying again
      // must edit this mood, not create a second one, and must compare the
      // fields with what was just saved.
      replaceMoodForm(state.session, {
        mode: "edit",
        mood,
        groupsUnsaved: true,
        session: state.session,
      });
      await setMoodGroups(mood.id, save.groupIds);
    },
    onSuccess: async (_, { state }) => {
      replaceMoodForm(state.session, undefined);
      await refresh();
    },
    // A save can fail part-way, so show what the server actually has.
    onError: () => void refresh(),
  });
  const removeMood = useMutation({
    mutationFn: (id: string) => api.deleteMood(id),
    onSuccess: async () => {
      setDeleteMoodTarget(undefined);
      await refresh();
    },
  });
  const createGroup = useMutation({
    mutationFn: (body: MoodGroupCreate) => api.createMoodGroup(body),
    onSuccess: refresh,
  });
  const updateGroup = useMutation({
    mutationFn: ({ id, body }: { id: string; body: MoodGroupUpdate }) =>
      api.updateMoodGroup(id, body),
    onSuccess: refresh,
  });
  const updateGroupMoods = useMutation({
    mutationFn: ({
      target,
      change,
    }: {
      target: MoodGroupWithMoodsResponse;
      change: Pick<MoodGroupUpdate, "add_mood_ids" | "remove_mood_ids">;
    }) => api.updateMoodGroup(target.id, change),
    onSuccess: async (_, { target }) => {
      // Leave a dialog that was opened after this save alone.
      setManageGroupTarget((current) =>
        current === target ? undefined : current,
      );
      await refresh();
    },
    onError: () => void refresh(),
  });
  const removeGroup = useMutation({
    mutationFn: (id: string) => api.deleteMoodGroup(id),
    onSuccess: async () => {
      setDeleteGroupTarget(undefined);
      await refresh();
    },
  });

  const openMoodForm = (target: MoodFormTarget) => {
    saveMood.reset();
    moodFormSession.current += 1;
    setMoodForm({ ...target, session: moodFormSession.current });
  };
  const openManageMoods = (group: MoodGroupWithMoodsResponse) => {
    updateGroupMoods.reset();
    // A copy, so each opening is distinct even for the same group.
    setManageGroupTarget({ ...group });
  };

  const loadError = moodsResult.isError || groupsResult.isError;
  const normalizedSearch = search.trim().toLowerCase();
  const searching = normalizedSearch.length > 0;
  const matchesMood = (mood: MoodResponse) =>
    !searching ||
    mood.name.toLowerCase().includes(normalizedSearch) ||
    mood.category.toLowerCase().includes(normalizedSearch) ||
    // The label the row shows, so a search in the interface language works.
    moodCategoryMeta(mood.category)
      .label.toLowerCase()
      .includes(normalizedSearch);
  const groupView = groups.map((group) => ({
    group,
    members: [...(group.moods ?? [])].sort(comparePositionThenName),
    visible: [...(group.moods ?? [])]
      .sort(comparePositionThenName)
      .filter(matchesMood),
    nameMatches:
      searching && group.name.toLowerCase().includes(normalizedSearch),
  }));
  const groupedMoodIds = new Set(
    groups.flatMap((group) => (group.moods ?? []).map((mood) => mood.id)),
  );
  const ungrouped = moods
    .filter((mood) => !groupedMoodIds.has(mood.id))
    .sort(comparePositionThenName)
    .filter(matchesMood);
  const nothingMatches =
    searching &&
    !ungrouped.length &&
    groupView.every(
      ({ visible, nameMatches }) => !visible.length && !nameMatches,
    );

  const toggleGroup = (id: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <main className="jv-library" aria-label={t`Moods`}>
      <PageBar
        className="jv-page-bar--compact-only"
        leading={
          <IconButton label={t`Open navigation`} onClick={shell.openNavigation}>
            <Menu aria-hidden="true" size={19} />
          </IconButton>
        }
        title={
          <span className="jv-label jv-truncate">
            <Trans>Moods</Trans>
          </span>
        }
      />
      <header className="jv-library__header">
        <div className="jv-library__headings">
          <h1 className="jv-display jv-library__heading">
            <Trans>Moods</Trans>
          </h1>
          <p className="jv-library__intro jv-body">
            <Trans>Shape the mood scale you use when recording your day.</Trans>
          </p>
        </div>
        <div className="jv-library__actions">
          <Button variant="secondary" onClick={() => setGroupsManager({})}>
            <Trans>Manage groups</Trans>
          </Button>
          <Button
            variant="default"
            onClick={() => openMoodForm({ mode: "create", groupIds: [] })}
          >
            <Plus aria-hidden="true" size={16} />
            <Trans>Add mood</Trans>
          </Button>
        </div>
      </header>

      <div className="jv-library__scroll" ref={scrollRef}>
        <div className="jv-library__body">
          <SearchInput
            className="jv-search-wrap"
            label={t`Search moods`}
            placeholder={t`Search moods or groups…`}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onClear={() => setSearch("")}
          />
          {loading && <MoodsSkeleton />}
          {loadError && (
            <StatusView
              role="alert"
              tone="danger"
              icon={<TriangleAlert size={20} />}
              title={t`Moods could not be loaded`}
              description={t`Check your connection and try again.`}
              action={
                <Button
                  variant="secondary"
                  onClick={() => {
                    moodsResult.refetch();
                    groupsResult.refetch();
                  }}
                >
                  <Trans>Try again</Trans>
                </Button>
              }
            />
          )}
          {!loading && !loadError && !moods.length && !groups.length && (
            <StatusView
              icon={<Sparkles size={20} />}
              title={t`No moods yet`}
              description={t`Add a mood or create a group to begin shaping your mood scale.`}
              action={
                <Button
                  variant="default"
                  onClick={() => openMoodForm({ mode: "create", groupIds: [] })}
                >
                  <Plus aria-hidden="true" size={16} />
                  <Trans>Add mood</Trans>
                </Button>
              }
            />
          )}
          {!loading &&
            !loadError &&
            (moods.length > 0 || groups.length > 0) && (
              <div className="jv-lib-dir">
                {groupView.map(({ group, members, visible, nameMatches }) => {
                  if (searching && !nameMatches && !visible.length) return null;
                  return (
                    <GroupSection
                      key={group.id}
                      title={group.name}
                      colorValue={group.color_value}
                      icon={group.icon}
                      count={members.length}
                      open={searching || !collapsed.has(group.id)}
                      onToggle={() => toggleGroup(group.id)}
                      menu={
                        <AppAdaptiveMenu
                          label={t`Actions for group ${group.name}`}
                          align="end"
                          actions={[
                            {
                              kind: "command",
                              id: "add-mood",
                              label: t`Add mood to group`,
                              icon: Plus,
                              onSelect: () =>
                                openMoodForm({
                                  mode: "create",
                                  groupIds: [group.id],
                                }),
                            },
                            {
                              kind: "command",
                              id: "manage-moods",
                              label: t`Choose moods`,
                              icon: ListChecks,
                              onSelect: () => openManageMoods(group),
                            },
                            {
                              kind: "command",
                              id: "edit-group",
                              label: t`Edit group`,
                              icon: Pencil,
                              onSelect: () =>
                                setGroupsManager({ initialGroup: group }),
                            },
                            {
                              kind: "command",
                              id: "delete-group",
                              label: t`Delete group…`,
                              icon: Trash2,
                              destructive: true,
                              separatorBefore: true,
                              onSelect: () => setDeleteGroupTarget(group),
                            },
                          ]}
                        />
                      }
                    >
                      {visible.length ? (
                        <ul className="jv-lib-section__grid">
                          {visible.map((mood) => (
                            <MoodListItem
                              key={mood.id}
                              mood={mood}
                              onEdit={() =>
                                openMoodForm({ mode: "edit", mood })
                              }
                              onDelete={() => setDeleteMoodTarget(mood)}
                            />
                          ))}
                        </ul>
                      ) : (
                        <div className="jv-lib-section__empty">
                          {searching ? (
                            <span>
                              <Trans>No matching moods in this group.</Trans>
                            </span>
                          ) : (
                            <>
                              <span>
                                <Trans>No moods in this group yet.</Trans>
                              </span>
                              <Button
                                variant="outline"
                                onClick={() => openManageMoods(group)}
                              >
                                <ListChecks aria-hidden="true" size={15} />
                                <Trans>Choose moods</Trans>
                              </Button>
                            </>
                          )}
                        </div>
                      )}
                    </GroupSection>
                  );
                })}
                {ungrouped.length > 0 && (
                  <GroupSection
                    quiet
                    title={t`Without a group`}
                    count={ungrouped.length}
                    open={searching || (ungroupedOpen ?? groups.length === 0)}
                    onToggle={() =>
                      setUngroupedOpen((open) => !(open ?? groups.length === 0))
                    }
                  >
                    <ul className="jv-lib-section__grid">
                      {ungrouped.map((mood) => (
                        <MoodListItem
                          key={mood.id}
                          mood={mood}
                          onEdit={() => openMoodForm({ mode: "edit", mood })}
                          onDelete={() => setDeleteMoodTarget(mood)}
                        />
                      ))}
                    </ul>
                  </GroupSection>
                )}
                {nothingMatches && (
                  <div className="jv-lib-dir__nomatch">
                    <StatusView
                      title={t`No moods found`}
                      description={t`No moods or groups match “${search.trim()}”.`}
                      action={
                        <Button
                          variant="secondary"
                          onClick={() => setSearch("")}
                        >
                          <Trans>Clear search</Trans>
                        </Button>
                      }
                    />
                  </div>
                )}
              </div>
            )}
        </div>
      </div>

      {moodForm && (
        <MoodFormDialog
          key={moodForm.session}
          state={moodForm}
          groups={groups}
          submitting={saveMood.isPending}
          error={saveMood.error}
          onClose={() => setMoodForm(undefined)}
          onSubmit={async (save) => {
            await saveMood.mutateAsync({ state: moodForm, save });
          }}
        />
      )}
      {manageGroupTarget && (
        <ManageMoodsDialog
          group={manageGroupTarget}
          moods={moods}
          submitting={updateGroupMoods.isPending}
          failed={updateGroupMoods.isError}
          onClose={() => setManageGroupTarget(undefined)}
          onSubmit={async (change) => {
            await updateGroupMoods.mutateAsync({
              target: manageGroupTarget,
              change,
            });
          }}
        />
      )}
      {groupsManager && (
        <GroupsManagerDialog
          groups={groups}
          initialGroup={groupsManager.initialGroup}
          itemCopy={MOOD_GROUP_COPY}
          itemCount={(group) =>
            (group as MoodGroupWithMoodsResponse).moods?.length ?? 0
          }
          busy={
            createGroup.isPending ||
            updateGroup.isPending ||
            removeGroup.isPending
          }
          saveFailed={createGroup.isError || updateGroup.isError}
          deleteFailed={removeGroup.isError}
          onClose={() => setGroupsManager(undefined)}
          onCreate={async (body) => {
            // No position: the server then puts the group last.
            await createGroup.mutateAsync(body);
          }}
          onUpdate={async (id, body) => {
            await updateGroup.mutateAsync({ id, body });
          }}
          onDelete={async (id) => {
            await removeGroup.mutateAsync(id);
          }}
        />
      )}
      {deleteMoodTarget && (
        <AppConfirmDialog
          open
          onOpenChange={(open) => !open && setDeleteMoodTarget(undefined)}
          title={t`Delete ${deleteMoodTarget.name}?`}
          description={t`The mood is hidden from active lists. Existing moment references remain.`}
          confirmLabel={removeMood.isPending ? t`Deleting…` : t`Delete mood`}
          destructive
          pending={removeMood.isPending}
          onConfirm={() => removeMood.mutate(deleteMoodTarget.id)}
        >
          {removeMood.isError && (
            <p className="jv-library__alert" role="alert">
              <Trans>The mood could not be deleted. Try again.</Trans>
            </p>
          )}
        </AppConfirmDialog>
      )}
      {deleteGroupTarget && (
        <AppConfirmDialog
          open
          onOpenChange={(open) => !open && setDeleteGroupTarget(undefined)}
          title={t`Delete ${deleteGroupTarget.name}?`}
          description={t`Moods remain in your Library and are removed only from this group.`}
          confirmLabel={removeGroup.isPending ? t`Deleting…` : t`Delete group`}
          destructive
          pending={removeGroup.isPending}
          onConfirm={() => removeGroup.mutate(deleteGroupTarget.id)}
        >
          {removeGroup.isError && (
            <p className="jv-library__alert" role="alert">
              <Trans>The group could not be deleted. Try again.</Trans>
            </p>
          )}
        </AppConfirmDialog>
      )}
    </main>
  );
}

function comparePositionThenName(a: MoodResponse, b: MoodResponse) {
  const position = (a.position ?? 0) - (b.position ?? 0);
  return position || a.name.localeCompare(b.name);
}

function MoodsSkeleton() {
  const { t } = useLingui();
  return (
    <div className="jv-lib-dir" role="status" aria-label={t`Loading moods`}>
      {["a", "b"].map((section) => (
        <section className="jv-lib-section" key={section}>
          <div className="jv-lib-section__head">
            <span className="jv-lib-section__toggle">
              <Skeleton height="1rem" width="7rem" />
              <span className="jv-lib-section__rule" />
            </span>
            <Skeleton height="0.85rem" width="4.5rem" />
            <span className="jv-lib-section__slot" />
          </div>
          <ul className="jv-lib-section__grid">
            {["x", "y", "z"].map((cell) => (
              <li className="jv-lib-row" key={cell}>
                <Skeleton height="1rem" width="1rem" />
                <span className="jv-lib-row__text">
                  <Skeleton height="0.9rem" width="55%" />
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** Ids of the groups this mood is in, in directory order. */
function groupIdsOf(groups: MoodGroupWithMoodsResponse[], moodId: string) {
  return groups
    .filter((group) => (group.moods ?? []).some((mood) => mood.id === moodId))
    .map((group) => group.id);
}

function sameIds(a: string[], b: string[]) {
  return a.length === b.length && a.every((id) => b.includes(id));
}

function MembershipChecklist({
  legend,
  description,
  items,
  selected,
  onChange,
}: {
  legend: string;
  description?: string;
  items: { id: string; name: string }[];
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const idPrefix = useId();
  return (
    <FieldSet className="jv-library-checklist jv-library-checklist--full">
      <FieldLegend variant="label">{legend}</FieldLegend>
      {description && <FieldDescription>{description}</FieldDescription>}
      {items.map((item) => {
        const id = `${idPrefix}-${item.id}`;
        return (
          <Field key={item.id} orientation="horizontal">
            <Checkbox
              id={id}
              checked={selected.includes(item.id)}
              onCheckedChange={(checked) =>
                onChange(
                  checked === true
                    ? [...selected, item.id]
                    : selected.filter((other) => other !== item.id),
                )
              }
            />
            <FieldLabel htmlFor={id}>{item.name}</FieldLabel>
          </Field>
        );
      })}
    </FieldSet>
  );
}

function ManageMoodsDialog({
  group,
  moods,
  submitting,
  failed,
  onClose,
  onSubmit,
}: {
  group: MoodGroupWithMoodsResponse;
  moods: MoodResponse[];
  submitting: boolean;
  failed: boolean;
  onClose: () => void;
  onSubmit: (
    change: Pick<MoodGroupUpdate, "add_mood_ids" | "remove_mood_ids">,
  ) => Promise<void>;
}) {
  const { t } = useLingui();
  const formId = useId();
  const initial = (group.moods ?? []).map((mood) => mood.id);
  const [selected, setSelected] = useState(initial);
  // Only what the user changed is sent, never the whole list: the group may
  // have gained other moods since this dialog opened.
  //
  // A failed save may still have reached the server: only its response was lost.
  // So every mood an earlier try named is sent again with its latest choice.
  const [attempted, setAttempted] = useState<string[]>([]);
  const added = moods
    .map((mood) => mood.id)
    .filter(
      (id) =>
        selected.includes(id) &&
        (!initial.includes(id) || attempted.includes(id)),
    );
  const removed = [...new Set([...initial, ...attempted])].filter(
    (id) => !selected.includes(id),
  );
  return (
    <AppAdaptiveDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t`Choose moods for ${group.name}`}
      description={t`A mood can belong to more than one group.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="default"
            disabled={(!added.length && !removed.length) || submitting}
          >
            {submitting ? t`Saving…` : t`Save`}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="jv-library-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (submitting) return;
          setAttempted((ids) => [...new Set([...ids, ...added, ...removed])]);
          try {
            await onSubmit({
              ...(added.length ? { add_mood_ids: added } : {}),
              ...(removed.length ? { remove_mood_ids: removed } : {}),
            });
          } catch {
            // Mutation state owns the on-screen failure.
          }
        }}
      >
        {moods.length ? (
          <MembershipChecklist
            legend={t`Moods`}
            items={[...moods].sort(comparePositionThenName)}
            selected={selected}
            onChange={setSelected}
          />
        ) : (
          <p className="jv-caption">
            <Trans>No moods yet.</Trans>
          </p>
        )}
        {failed && (
          <p className="jv-library__alert" role="alert">
            <Trans>
              The group’s moods could not be saved. Your changes are still here.
            </Trans>
          </p>
        )}
      </form>
    </AppAdaptiveDialog>
  );
}

function MoodFormDialog({
  state,
  groups,
  submitting,
  error,
  onClose,
  onSubmit,
}: {
  state: MoodFormState;
  groups: MoodGroupWithMoodsResponse[];
  submitting: boolean;
  error: Error | null;
  onClose: () => void;
  onSubmit: (save: MoodSave) => Promise<void>;
}) {
  const { t } = useLingui();
  const mood = state.mode === "edit" ? state.mood : undefined;
  const formId = useId();
  const autoFocus = useOverlayAutoFocus();
  const nameId = useId();
  const scoreId = useId();
  const colorName = useId();
  const initialName = mood?.name ?? "";
  const initialScore = mood?.score ?? 3;
  const initialColor = colorFromArgb(mood?.color_value) ?? "";
  const [name, setName] = useState(initialName);
  const [score, setScore] = useState(initialScore);
  const [color, setColor] = useState(initialColor);
  // Fixed when the form opens: a membership that changes elsewhere while it is
  // open must not look like a choice made here.
  const [initialGroupIds] = useState(() =>
    mood ? groupIdsOf(groups, mood.id) : [],
  );
  const [chosenGroupIds, setGroupIds] = useState(
    state.mode === "create" ? state.groupIds : initialGroupIds,
  );
  // A group deleted elsewhere has no checkbox left to untick.
  const groupIds = chosenGroupIds.filter((id) =>
    groups.some((group) => group.id === id),
  );
  const trimmed = name.trim();
  const definitionDirty =
    !mood ||
    (state.mode === "edit" && state.definitionUnsaved) ||
    trimmed !== initialName ||
    score !== initialScore ||
    color !== initialColor;
  // For a new mood, no choice means the server's default placement.
  const groupsDirty =
    state.mode === "create"
      ? groupIds.length > 0
      : state.groupsUnsaved || !sameIds(chosenGroupIds, initialGroupIds);
  const dirty = definitionDirty || groupsDirty;
  const tint = (hex: string): CSSProperties =>
    ({ "--entity-accent": hex }) as CSSProperties;

  return (
    <AppAdaptiveDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={mood ? t`Edit ${mood.name}` : t`Add mood`}
      description={t`Choose the name, feeling score, colour and groups used in your journal.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="default"
            disabled={!trimmed || !dirty || submitting}
          >
            {submitting ? t`Saving…` : mood ? t`Save` : t`Add mood`}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="jv-library-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!trimmed || submitting) return;
          try {
            await onSubmit({
              definition: definitionDirty
                ? {
                    name: trimmed,
                    score,
                    color_value: color ? argbFromHex(color) : null,
                    ...(!mood ? { icon: null } : {}),
                  }
                : undefined,
              groupIds: groupsDirty ? groupIds : undefined,
            });
          } catch {
            // Mutation state owns the failure message; controlled values stay.
          }
        }}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor={nameId}>
              <Trans>Mood name</Trans>
            </FieldLabel>
            <Input
              id={nameId}
              aria-label={t`Mood name`}
              value={name}
              maxLength={100}
              autoFocus={autoFocus}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={scoreId}>
              <Trans>Feeling score</Trans>
            </FieldLabel>
            <NativeSelect
              id={scoreId}
              aria-label={t`Feeling score`}
              value={score}
              onChange={(event) => setScore(Number(event.target.value))}
            >
              <option value={5}>{t`5 — Very positive`}</option>
              <option value={4}>{t`4 — Positive`}</option>
              <option value={3}>{t`3 — Neutral`}</option>
              <option value={2}>{t`2 — Negative`}</option>
              <option value={1}>{t`1 — Very negative`}</option>
            </NativeSelect>
            <FieldDescription>
              <Trans>
                The score determines whether Journiv categorises this mood as
                positive, neutral or negative.
              </Trans>
            </FieldDescription>
          </Field>
          <FieldSet>
            <FieldLegend variant="label">
              <Trans>Colour</Trans>
            </FieldLegend>
            <div className="jv-groups-form__swatches">
              <label className="jv-groups-form__swatch jv-groups-form__swatch--none">
                <input
                  type="radio"
                  name={colorName}
                  className="sr-only"
                  checked={!color}
                  onChange={() => setColor("")}
                />
                <span className="sr-only">
                  <Trans>No colour</Trans>
                </span>
              </label>
              {ENTITY_COLOR_PRESETS.map((preset) => (
                <label
                  key={preset.hex}
                  className="jv-groups-form__swatch"
                  style={tint(preset.hex)}
                >
                  <input
                    type="radio"
                    name={colorName}
                    className="sr-only"
                    checked={color.toLowerCase() === preset.hex.toLowerCase()}
                    onChange={() => setColor(preset.hex)}
                  />
                  <span className="sr-only">{i18n._(preset.label)}</span>
                </label>
              ))}
            </div>
          </FieldSet>
          {groups.length > 0 && (
            <MembershipChecklist
              legend={t`Groups`}
              description={
                mood
                  ? t`A mood can belong to more than one group.`
                  : t`A mood can belong to more than one group. If you choose none, it goes in the starter mood group.`
              }
              items={groups}
              selected={groupIds}
              onChange={setGroupIds}
            />
          )}
        </FieldGroup>
        {error && (
          <p className="jv-library__alert" role="alert">
            {error instanceof MissingMoodGroupError
              ? t`A group you chose no longer exists. Check the groups and try again.`
              : mood
                ? t`Some changes could not be saved. They are still here, so you can try again.`
                : t`The mood could not be saved. Your changes are still here.`}
          </p>
        )}
      </form>
    </AppAdaptiveDialog>
  );
}
