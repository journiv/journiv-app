import { i18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  ChevronRight,
  History,
  Menu,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { type CSSProperties, type ReactNode, useId, useState } from "react";
import { api } from "../../api/client/api";
import type {
  ActivityResponse,
  GoalCategoryCreate,
  GoalCategoryResponse,
  GoalCategoryUpdate,
  GoalCreate,
  GoalFrequency,
  GoalType,
  GoalUpdate,
  GoalWithProgressResponse,
} from "../../api/generated/types.gen";
import { queryKeys } from "../../api/query/keys";
import {
  activitiesQuery,
  goalCategoriesQuery,
  goalsQuery,
} from "../../api/query/options";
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
  FieldContent,
  FieldDescription,
  FieldError,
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
import { JOURNAL_ICONS } from "../../lib/journalIcons";
import { usePaneScrollRestoration } from "../../lib/usePaneScrollRestoration";
import { useShell } from "../shell/AppShell";
import { GoalHistoryDialog } from "./GoalHistoryDialog";
import { type GroupItemCopy, GroupsManagerDialog } from "./GroupsManagerDialog";
import { viewMomentsAction } from "./viewMomentsAction";
import "./library.css";
import { NativeSelect } from "../../components/ui/native-select";

type GoalFormState =
  | { mode: "create"; categoryId: string | null }
  | { mode: "edit"; goal: GoalWithProgressResponse };

function countLabel(count: number) {
  const n = formatNumber(count);
  return plural(count, { one: `${n} goal`, other: `${n} goals` });
}

const GOAL_GROUP_COPY: GroupItemCopy = {
  count: countLabel,
  manageIntro: msg`Rename, recolour or remove a group. Deleting a group never removes its goals.`,
  empty: msg`No groups yet. Create one to organise your goals.`,
  formIntro: msg`A group is a way to file the goals in your journal together.`,
  deleteNote: msg`Goals stay in your Library and are removed only from this group.`,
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

function goalMeta(goal: GoalWithProgressResponse, activity?: ActivityResponse) {
  const cadence = frequencyLabel(goal.frequency_type ?? "daily");
  const direction =
    goal.goal_type === "avoid" ? i18n._(msg`Avoid`) : i18n._(msg`Achieve`);
  const done = formatNumber(goal.current_period_completed ?? 0);
  const target = formatNumber(goal.target_count ?? 1);
  const progress = i18n._(msg`${done}/${target} this period`);
  return [
    cadence,
    direction,
    progress,
    activity?.name,
    goal.is_paused && i18n._(msg`Paused`),
  ]
    .filter(Boolean)
    .join(" · ");
}

function GoalListItem({
  goal,
  activity,
  onHistory,
  onEdit,
  onDelete,
}: {
  goal: GoalWithProgressResponse;
  activity?: ActivityResponse;
  onHistory: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { t } = useLingui();
  return (
    <LibraryRow
      leading={
        <EntityGlyph colorValue={goal.color_value} icon={goal.icon} size={16} />
      }
      title={goal.title}
      meta={goalMeta(goal, activity)}
      actions={
        <AppAdaptiveMenu
          label={t`Actions for ${goal.title}`}
          align="end"
          actions={[
            viewMomentsAction({ goal: goal.id }),
            {
              kind: "command",
              id: "history",
              label: t`View history`,
              icon: History,
              onSelect: onHistory,
            },
            {
              kind: "command",
              id: "edit",
              label: t`Edit goal`,
              icon: Pencil,
              onSelect: onEdit,
            },
            {
              kind: "command",
              id: "delete",
              label: t`Delete goal…`,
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

export function GoalsPage() {
  const { t } = useLingui();
  const shell = useShell();
  const qc = useQueryClient();
  const goalsResult = useQuery(goalsQuery());
  const categoriesResult = useQuery(goalCategoriesQuery());
  const activitiesResult = useQuery(activitiesQuery());
  const loading =
    goalsResult.isLoading ||
    categoriesResult.isLoading ||
    activitiesResult.isLoading;
  const scrollRef = usePaneScrollRestoration<HTMLDivElement>(
    "library:Goals",
    loading,
  );
  const goals = goalsResult.data ?? [];
  const categories = categoriesResult.data ?? [];
  const activities = activitiesResult.data ?? [];

  const [search, setSearch] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [ungroupedOpen, setUngroupedOpen] = useState<boolean>();
  const [goalForm, setGoalForm] = useState<GoalFormState>();
  const [historyTarget, setHistoryTarget] =
    useState<GoalWithProgressResponse>();
  const [deleteGoalTarget, setDeleteGoalTarget] =
    useState<GoalWithProgressResponse>();
  const [deleteCategoryTarget, setDeleteCategoryTarget] =
    useState<GoalCategoryResponse>();
  const [groupsManager, setGroupsManager] = useState<{
    initialGroup?: GoalCategoryResponse;
  }>();

  const refresh = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: queryKeys.goals }),
      qc.invalidateQueries({ queryKey: queryKeys.goalCategories }),
    ]);
  };
  const createGoal = useMutation({
    mutationFn: (body: GoalCreate) => api.createGoal(body),
    onSuccess: async () => {
      setGoalForm(undefined);
      await refresh();
    },
  });
  const updateGoal = useMutation({
    mutationFn: ({ id, body }: { id: string; body: GoalUpdate }) =>
      api.updateGoal(id, body),
    onSuccess: async () => {
      setGoalForm(undefined);
      await refresh();
    },
  });
  const removeGoal = useMutation({
    mutationFn: (id: string) => api.deleteGoal(id),
    onSuccess: async () => {
      setDeleteGoalTarget(undefined);
      await refresh();
    },
  });
  const createCategory = useMutation({
    mutationFn: (body: GoalCategoryCreate) => api.createGoalCategory(body),
    onSuccess: refresh,
  });
  const updateCategory = useMutation({
    mutationFn: ({ id, body }: { id: string; body: GoalCategoryUpdate }) =>
      api.updateGoalCategory(id, body),
    onSuccess: refresh,
  });
  const removeCategory = useMutation({
    mutationFn: (id: string) => api.deleteGoalCategory(id),
    onSuccess: async () => {
      setDeleteCategoryTarget(undefined);
      await refresh();
    },
  });

  const loadError =
    goalsResult.isError || categoriesResult.isError || activitiesResult.isError;
  const normalizedSearch = search.trim().toLowerCase();
  const searching = normalizedSearch.length > 0;
  const matchesGoal = (goal: GoalWithProgressResponse) =>
    !searching || goal.title.toLowerCase().includes(normalizedSearch);
  const categoryView = categories.map((category) => {
    const members = goals
      .filter((goal) => goal.category_id === category.id)
      .sort(comparePositionThenTitle);
    return {
      category,
      members,
      visible: members.filter(matchesGoal),
      nameMatches:
        searching && category.name.toLowerCase().includes(normalizedSearch),
    };
  });
  const ungrouped = goals
    .filter((goal) => !goal.category_id)
    .sort(comparePositionThenTitle)
    .filter(matchesGoal);
  const nothingMatches =
    searching &&
    !ungrouped.length &&
    categoryView.every(
      ({ visible, nameMatches }) => !visible.length && !nameMatches,
    );
  const activityById = new Map(
    activities.map((activity) => [activity.id, activity]),
  );

  const toggleCategory = (id: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <main className="jv-library" aria-label={t`Goals`}>
      <PageBar
        className="jv-page-bar--compact-only"
        leading={
          <IconButton label={t`Open navigation`} onClick={shell.openNavigation}>
            <Menu aria-hidden="true" size={19} />
          </IconButton>
        }
        title={
          <span className="jv-label jv-truncate">
            <Trans>Goals</Trans>
          </span>
        }
      />
      <header className="jv-library__header">
        <div className="jv-library__headings">
          <h1 className="jv-display jv-library__heading">
            <Trans>Goals</Trans>
          </h1>
          <p className="jv-library__intro jv-body">
            <Trans>Track the habits and targets that matter to you.</Trans>
          </p>
        </div>
        <div className="jv-library__actions">
          <Button variant="secondary" onClick={() => setGroupsManager({})}>
            <Trans>Manage groups</Trans>
          </Button>
          <Button
            variant="default"
            onClick={() => setGoalForm({ mode: "create", categoryId: null })}
          >
            <Plus aria-hidden="true" size={16} />
            <Trans>Add goal</Trans>
          </Button>
        </div>
      </header>

      <div className="jv-library__scroll" ref={scrollRef}>
        <div className="jv-library__body">
          <SearchInput
            className="jv-search-wrap"
            label={t`Search goals`}
            placeholder={t`Search goals or groups…`}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onClear={() => setSearch("")}
          />

          {loading && <GoalsSkeleton />}
          {loadError && (
            <StatusView
              role="alert"
              tone="danger"
              icon={<TriangleAlert size={20} />}
              title={t`Goals could not be loaded`}
              description={t`Check your connection and try again.`}
              action={
                <Button
                  variant="secondary"
                  onClick={() => {
                    goalsResult.refetch();
                    categoriesResult.refetch();
                    activitiesResult.refetch();
                  }}
                >
                  <Trans>Try again</Trans>
                </Button>
              }
            />
          )}
          {!loading && !loadError && !goals.length && !categories.length && (
            <StatusView
              icon={<Sparkles size={20} />}
              title={t`No goals yet`}
              description={t`Add a goal or create a group to begin tracking what matters.`}
              action={
                <Button
                  variant="default"
                  onClick={() =>
                    setGoalForm({ mode: "create", categoryId: null })
                  }
                >
                  <Plus aria-hidden="true" size={16} />
                  <Trans>Add goal</Trans>
                </Button>
              }
            />
          )}
          {!loading &&
            !loadError &&
            (goals.length > 0 || categories.length > 0) && (
              <div className="jv-lib-dir">
                {categoryView.map(
                  ({ category, members, visible, nameMatches }) => {
                    if (searching && !nameMatches && !visible.length)
                      return null;
                    return (
                      <GroupSection
                        key={category.id}
                        title={category.name}
                        colorValue={category.color_value}
                        icon={category.icon}
                        count={members.length}
                        open={searching || !collapsed.has(category.id)}
                        onToggle={() => toggleCategory(category.id)}
                        menu={
                          <AppAdaptiveMenu
                            label={t`Actions for group ${category.name}`}
                            align="end"
                            actions={[
                              {
                                kind: "command",
                                id: "add-goal",
                                label: t`Add goal to group`,
                                icon: Plus,
                                onSelect: () =>
                                  setGoalForm({
                                    mode: "create",
                                    categoryId: category.id,
                                  }),
                              },
                              {
                                kind: "command",
                                id: "edit-group",
                                label: t`Edit group`,
                                icon: Pencil,
                                onSelect: () =>
                                  setGroupsManager({ initialGroup: category }),
                              },
                              {
                                kind: "command",
                                id: "delete-group",
                                label: t`Delete group…`,
                                icon: Trash2,
                                destructive: true,
                                separatorBefore: true,
                                onSelect: () =>
                                  setDeleteCategoryTarget(category),
                              },
                            ]}
                          />
                        }
                      >
                        {visible.length ? (
                          <ul className="jv-lib-section__grid jv-lib-section__grid--goals">
                            {visible.map((goal) => (
                              <GoalListItem
                                key={goal.id}
                                goal={goal}
                                activity={
                                  goal.activity_id
                                    ? activityById.get(goal.activity_id)
                                    : undefined
                                }
                                onHistory={() => setHistoryTarget(goal)}
                                onEdit={() =>
                                  setGoalForm({ mode: "edit", goal })
                                }
                                onDelete={() => setDeleteGoalTarget(goal)}
                              />
                            ))}
                          </ul>
                        ) : (
                          <div className="jv-lib-section__empty">
                            {searching ? (
                              <span>
                                <Trans>No matching goals in this group.</Trans>
                              </span>
                            ) : (
                              <>
                                <span>
                                  <Trans>No goals in this group yet.</Trans>
                                </span>
                                <Button
                                  variant="ghost"
                                  onClick={() =>
                                    setGoalForm({
                                      mode: "create",
                                      categoryId: category.id,
                                    })
                                  }
                                >
                                  <Plus aria-hidden="true" size={15} />
                                  <Trans>Add goal</Trans>
                                </Button>
                              </>
                            )}
                          </div>
                        )}
                      </GroupSection>
                    );
                  },
                )}

                {ungrouped.length > 0 && (
                  <GroupSection
                    quiet
                    title={t`Without a group`}
                    count={ungrouped.length}
                    open={
                      searching || (ungroupedOpen ?? categories.length === 0)
                    }
                    onToggle={() =>
                      setUngroupedOpen(
                        (open) => !(open ?? categories.length === 0),
                      )
                    }
                  >
                    <ul className="jv-lib-section__grid jv-lib-section__grid--goals">
                      {ungrouped.map((goal) => (
                        <GoalListItem
                          key={goal.id}
                          goal={goal}
                          activity={
                            goal.activity_id
                              ? activityById.get(goal.activity_id)
                              : undefined
                          }
                          onHistory={() => setHistoryTarget(goal)}
                          onEdit={() => setGoalForm({ mode: "edit", goal })}
                          onDelete={() => setDeleteGoalTarget(goal)}
                        />
                      ))}
                    </ul>
                  </GroupSection>
                )}

                {nothingMatches && (
                  <div className="jv-lib-dir__nomatch">
                    <StatusView
                      title={t`No goals found`}
                      description={t`No goals or groups match “${search.trim()}”.`}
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

      {goalForm && (
        <GoalFormDialog
          state={goalForm}
          categories={categories}
          activities={activities}
          submitting={createGoal.isPending || updateGoal.isPending}
          failed={createGoal.isError || updateGoal.isError}
          onClose={() => setGoalForm(undefined)}
          onSubmit={async (body) => {
            if (goalForm.mode === "create")
              await createGoal.mutateAsync({
                ...(body as GoalCreate),
                position:
                  goals.reduce(
                    (highest, goal) => Math.max(highest, goal.position ?? 0),
                    0,
                  ) + 10,
              });
            else
              await updateGoal.mutateAsync({
                id: goalForm.goal.id,
                body,
              });
          }}
        />
      )}
      {historyTarget && (
        <GoalHistoryDialog
          goal={historyTarget}
          onClose={() => setHistoryTarget(undefined)}
        />
      )}
      {groupsManager && (
        <GroupsManagerDialog
          groups={categories}
          initialGroup={groupsManager.initialGroup}
          itemCopy={GOAL_GROUP_COPY}
          itemCount={(group) =>
            goals.filter((goal) => goal.category_id === group.id).length
          }
          busy={
            createCategory.isPending ||
            updateCategory.isPending ||
            removeCategory.isPending
          }
          saveFailed={createCategory.isError || updateCategory.isError}
          deleteFailed={removeCategory.isError}
          onClose={() => setGroupsManager(undefined)}
          onCreate={async (body) => {
            await createCategory.mutateAsync({
              ...body,
              position: categories.length,
            });
          }}
          onUpdate={async (id, body) => {
            await updateCategory.mutateAsync({ id, body });
          }}
          onDelete={async (id) => {
            await removeCategory.mutateAsync(id);
          }}
        />
      )}
      {deleteGoalTarget && (
        <AppConfirmDialog
          open
          onOpenChange={(open) => !open && setDeleteGoalTarget(undefined)}
          title={t`Delete ${deleteGoalTarget.title}?`}
          description={t`This permanently removes the goal and its completion history. This cannot be undone.`}
          confirmLabel={removeGoal.isPending ? t`Deleting…` : t`Delete goal`}
          destructive
          pending={removeGoal.isPending}
          onConfirm={() => removeGoal.mutate(deleteGoalTarget.id)}
        >
          {removeGoal.isError && (
            <p className="jv-library__alert" role="alert">
              <Trans>The goal could not be deleted. Try again.</Trans>
            </p>
          )}
        </AppConfirmDialog>
      )}
      {deleteCategoryTarget && (
        <AppConfirmDialog
          open
          onOpenChange={(open) => !open && setDeleteCategoryTarget(undefined)}
          title={t`Delete ${deleteCategoryTarget.name}?`}
          description={t`Goals remain in your Library and move to Without a group.`}
          confirmLabel={
            removeCategory.isPending ? t`Deleting…` : t`Delete group`
          }
          destructive
          pending={removeCategory.isPending}
          onConfirm={() => removeCategory.mutate(deleteCategoryTarget.id)}
        >
          {removeCategory.isError && (
            <p className="jv-library__alert" role="alert">
              <Trans>The group could not be deleted. Try again.</Trans>
            </p>
          )}
        </AppConfirmDialog>
      )}
    </main>
  );
}

function comparePositionThenTitle(
  a: GoalWithProgressResponse,
  b: GoalWithProgressResponse,
) {
  const position = (a.position ?? 0) - (b.position ?? 0);
  return position || a.title.localeCompare(b.title);
}

function frequencyLabel(value: GoalFrequency) {
  if (value === "daily") return i18n._(msg`Daily`);
  if (value === "weekly") return i18n._(msg`Weekly`);
  if (value === "monthly") return i18n._(msg`Monthly`);
  return value;
}

function GoalsSkeleton() {
  const { t } = useLingui();
  return (
    <div className="jv-lib-dir" role="status" aria-label={t`Loading goals`}>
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
                  <Skeleton height="0.75rem" width="80%" />
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function GoalFormDialog({
  state,
  categories,
  activities,
  submitting,
  failed,
  onClose,
  onSubmit,
}: {
  state: GoalFormState;
  categories: GoalCategoryResponse[];
  activities: ActivityResponse[];
  submitting: boolean;
  failed: boolean;
  onClose: () => void;
  onSubmit: (body: GoalCreate | GoalUpdate) => Promise<void>;
}) {
  const { t } = useLingui();
  const goal = state.mode === "edit" ? state.goal : undefined;
  const formId = useId();
  const autoFocus = useOverlayAutoFocus();
  const titleId = useId();
  const categorySelectId = useId();
  const activitySelectId = useId();
  const typeId = useId();
  const frequencyId = useId();
  const targetId = useId();
  const reminderId = useId();
  const pausedId = useId();
  const colorName = useId();
  const iconName = useId();
  const initial = {
    title: goal?.title ?? "",
    category:
      state.mode === "create"
        ? (state.categoryId ?? "")
        : (state.goal.category_id ?? ""),
    activity: goal?.activity_id ?? "",
    type: goal?.goal_type ?? ("achieve" as GoalType),
    frequency: goal?.frequency_type ?? ("daily" as GoalFrequency),
    target: String(goal?.target_count ?? 1),
    reminder: goal?.reminder_time ?? "",
    paused: goal?.is_paused ?? false,
    color: colorFromArgb(goal?.color_value) ?? "",
    icon: goal?.icon ?? "",
  };
  const [title, setTitle] = useState(initial.title);
  const [selectedCategory, setSelectedCategory] = useState(initial.category);
  const [selectedActivity, setSelectedActivity] = useState(initial.activity);
  const [goalType, setGoalType] = useState<GoalType>(initial.type);
  const [frequency, setFrequency] = useState<GoalFrequency>(initial.frequency);
  const [target, setTarget] = useState(initial.target);
  const [reminder, setReminder] = useState(initial.reminder);
  const [paused, setPaused] = useState(initial.paused);
  const [color, setColor] = useState(initial.color);
  const [icon, setIcon] = useState(initial.icon);
  const trimmed = title.trim();
  const targetCount = Number(target);
  const validTarget = Number.isInteger(targetCount) && targetCount >= 1;
  const dirty = goal
    ? trimmed !== initial.title ||
      selectedCategory !== initial.category ||
      selectedActivity !== initial.activity ||
      goalType !== initial.type ||
      frequency !== initial.frequency ||
      target !== initial.target ||
      reminder !== initial.reminder ||
      paused !== initial.paused ||
      color !== initial.color ||
      icon !== initial.icon
    : Boolean(trimmed);
  const tint = (hex: string): CSSProperties =>
    ({ "--entity-accent": hex }) as CSSProperties;

  return (
    <AppAdaptiveDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={goal ? t`Edit ${goal.title}` : t`Add goal`}
      description={t`Define what to track and how this goal appears in your Library.`}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="default"
            disabled={!trimmed || !validTarget || !dirty || submitting}
          >
            {submitting ? t`Saving…` : goal ? t`Save` : t`Add goal`}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="jv-library-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!trimmed || !validTarget || submitting) return;
          try {
            await onSubmit({
              title: trimmed,
              category_id: selectedCategory || null,
              activity_id: selectedActivity || null,
              goal_type: goalType,
              frequency_type: frequency,
              target_count: targetCount,
              reminder_time: reminder || null,
              is_paused: paused,
              color_value: color ? argbFromHex(color) : null,
              icon: icon || null,
            });
          } catch {
            // Mutation state owns the human failure message and all controlled
            // values intentionally remain in place for another attempt.
          }
        }}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor={titleId}>
              <Trans>Goal title</Trans>
            </FieldLabel>
            <Input
              id={titleId}
              aria-label={t`Goal title`}
              value={title}
              maxLength={200}
              autoFocus={autoFocus}
              onChange={(event) => setTitle(event.target.value)}
            />
          </Field>
          <div className="jv-library-form__columns">
            <Field>
              <FieldLabel htmlFor={categorySelectId}>
                <Trans>Group</Trans>
              </FieldLabel>
              <NativeSelect
                id={categorySelectId}
                value={selectedCategory}
                onChange={(event) => setSelectedCategory(event.target.value)}
              >
                <option value="">{t`Without a group`}</option>
                {categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor={activitySelectId}>
                <Trans>Linked activity</Trans>
              </FieldLabel>
              <NativeSelect
                id={activitySelectId}
                value={selectedActivity}
                onChange={(event) => setSelectedActivity(event.target.value)}
              >
                <option value="">{t`Manual progress`}</option>
                {activities.map((activity) => (
                  <option key={activity.id} value={activity.id}>
                    {activity.name}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor={typeId}>
                <Trans>Direction</Trans>
              </FieldLabel>
              <NativeSelect
                id={typeId}
                value={goalType}
                onChange={(event) =>
                  setGoalType(event.target.value as GoalType)
                }
              >
                <option value="achieve">{t`Achieve`}</option>
                <option value="avoid">{t`Avoid`}</option>
              </NativeSelect>
            </Field>
            <Field>
              <FieldLabel htmlFor={frequencyId}>
                <Trans>Frequency</Trans>
              </FieldLabel>
              <NativeSelect
                id={frequencyId}
                value={frequency}
                onChange={(event) =>
                  setFrequency(event.target.value as GoalFrequency)
                }
              >
                <option value="daily">{t`Daily`}</option>
                <option value="weekly">{t`Weekly`}</option>
                <option value="monthly">{t`Monthly`}</option>
              </NativeSelect>
            </Field>
            <Field data-invalid={!validTarget}>
              <FieldLabel htmlFor={targetId}>
                <Trans>Target count</Trans>
              </FieldLabel>
              <Input
                id={targetId}
                aria-label={t`Target count`}
                type="number"
                min={1}
                step={1}
                value={target}
                aria-invalid={!validTarget}
                onChange={(event) => setTarget(event.target.value)}
              />
              {!validTarget && (
                <FieldError role="alert">
                  <Trans>Enter a whole number of at least 1.</Trans>
                </FieldError>
              )}
            </Field>
            <Field>
              <FieldLabel htmlFor={reminderId}>
                <Trans>Reminder time</Trans>
              </FieldLabel>
              <Input
                id={reminderId}
                aria-label={t`Reminder time`}
                type="time"
                value={reminder}
                onChange={(event) => setReminder(event.target.value)}
              />
            </Field>
          </div>
          <Field orientation="horizontal">
            <Checkbox
              id={pausedId}
              checked={paused}
              onCheckedChange={(checked) => setPaused(checked === true)}
            />
            <FieldContent>
              <FieldLabel htmlFor={pausedId}>
                <Trans>Pause this goal</Trans>
              </FieldLabel>
              <FieldDescription>
                <Trans>
                  Keep it in your Library without tracking progress.
                </Trans>
              </FieldDescription>
            </FieldContent>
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
          <FieldSet>
            <FieldLegend variant="label">
              <Trans>Icon</Trans>
            </FieldLegend>
            <div className="jv-groups-form__icons">
              <label className="jv-groups-form__icon jv-groups-form__icon--none">
                <input
                  type="radio"
                  name={iconName}
                  className="sr-only"
                  checked={!icon}
                  onChange={() => setIcon("")}
                />
                <Trans>None</Trans>
              </label>
              {JOURNAL_ICONS.map(({ key, label, Icon }) => (
                <label
                  key={key}
                  className="jv-groups-form__icon"
                  style={color ? tint(color) : undefined}
                >
                  <input
                    type="radio"
                    name={iconName}
                    className="sr-only"
                    checked={icon === key}
                    onChange={() => setIcon(key)}
                  />
                  <span className="sr-only">{i18n._(label)}</span>
                  <Icon size={17} aria-hidden="true" />
                </label>
              ))}
            </div>
          </FieldSet>
        </FieldGroup>
        {failed && (
          <p className="jv-library__alert" role="alert">
            <Trans>
              The goal could not be saved. Your changes are still here.
            </Trans>
          </p>
        )}
      </form>
    </AppAdaptiveDialog>
  );
}
