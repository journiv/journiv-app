import { i18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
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
  ActivityCreate,
  ActivityGroupCreate,
  ActivityGroupUpdate,
  ActivityGroupWithActivitiesResponse,
  ActivityResponse,
  ActivityUpdate,
} from "../../api/generated/types.gen";
import { queryKeys } from "../../api/query/keys";
import { activitiesQuery, activityGroupsQuery } from "../../api/query/options";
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
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "../../components/ui/field";
import { IconButton } from "../../components/ui/icon-button";
import { Input } from "../../components/ui/input";
import { SearchInput } from "../../components/ui/search-input";
import { Skeleton } from "../../components/ui/skeleton";
import { colorFromArgb, ENTITY_COLOR_PRESETS } from "../../lib/color";
import { cx } from "../../lib/cx";
import { JOURNAL_ICONS } from "../../lib/journalIcons";
import { usePaneScrollRestoration } from "../../lib/usePaneScrollRestoration";
import { useShell } from "../shell/AppShell";
import { type GroupItemCopy, GroupsManagerDialog } from "./GroupsManagerDialog";
import { viewMomentsAction } from "./viewMomentsAction";
import "./library.css";
import { NativeSelect } from "../../components/ui/native-select";

type ActivityFormState =
  | { mode: "create"; groupId: string | null }
  | { mode: "edit"; activity: ActivityResponse };

function countLabel(count: number) {
  const n = formatNumber(count);
  return plural(count, { one: `${n} activity`, other: `${n} activities` });
}

const ACTIVITY_GROUP_COPY: GroupItemCopy = {
  count: countLabel,
  manageIntro: msg`Rename, recolour or remove a group. Deleting a group never removes its activities.`,
  empty: msg`No groups yet. Create one to organise your activities.`,
  formIntro: msg`A group is a way to file the activities in your journal together.`,
  deleteNote: msg`Activities stay in your Library and are removed only from this group.`,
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

function ActivityListItem({
  activity,
  index,
  siblingCount,
  canReorder,
  reordering,
  onMove,
  onDrop,
  onEdit,
  onDelete,
}: {
  activity: ActivityResponse;
  index: number;
  siblingCount: number;
  canReorder: boolean;
  reordering: boolean;
  onMove: (direction: -1 | 1) => void;
  onDrop: (draggedId: string) => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { t } = useLingui();
  const [dragOver, setDragOver] = useState(false);
  return (
    <LibraryRow
      className={cx(
        canReorder && !reordering && "jv-lib-row--draggable",
        dragOver && "jv-lib-row--drag-over",
      )}
      listItemProps={{
        draggable: canReorder && !reordering,
        onDragStart: (event) => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", activity.id);
          event.currentTarget.classList.add("jv-lib-row--dragging");
        },
        onDragOver: (event) => {
          if (!canReorder || reordering) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setDragOver(true);
        },
        onDragLeave: () => setDragOver(false),
        onDrop: (event) => {
          event.preventDefault();
          setDragOver(false);
          const draggedId = event.dataTransfer.getData("text/plain");
          if (draggedId && canReorder && !reordering) onDrop(draggedId);
        },
        onDragEnd: (event) => {
          event.currentTarget.classList.remove("jv-lib-row--dragging");
          setDragOver(false);
        },
      }}
      leading={
        <EntityGlyph color={activity.color} icon={activity.icon} size={16} />
      }
      title={activity.name}
      actions={
        <AppAdaptiveMenu
          label={t`Actions for ${activity.name}`}
          align="end"
          actions={[
            viewMomentsAction({ activity: activity.id }),
            {
              kind: "command",
              id: "move-up",
              label: t`Move up`,
              icon: ArrowUp,
              disabled: !canReorder || reordering || index === 0,
              onSelect: () => onMove(-1),
            },
            {
              kind: "command",
              id: "move-down",
              label: t`Move down`,
              icon: ArrowDown,
              disabled: !canReorder || reordering || index === siblingCount - 1,
              onSelect: () => onMove(1),
            },
            {
              kind: "command",
              id: "edit",
              label: t`Edit activity`,
              icon: Pencil,
              onSelect: onEdit,
            },
            {
              kind: "command",
              id: "delete",
              label: t`Delete activity…`,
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

export function ActivitiesPage() {
  const { t } = useLingui();
  const shell = useShell();
  const qc = useQueryClient();
  const activitiesResult = useQuery(activitiesQuery());
  const groupsResult = useQuery(activityGroupsQuery());
  const loading = activitiesResult.isLoading || groupsResult.isLoading;
  const scrollRef = usePaneScrollRestoration<HTMLDivElement>(
    "library:Activities",
    loading,
  );
  const activities = activitiesResult.data ?? [];
  const groups = groupsResult.data ?? [];

  const [search, setSearch] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [ungroupedOpen, setUngroupedOpen] = useState<boolean>();
  const [activityForm, setActivityForm] = useState<ActivityFormState>();
  const [deleteActivityTarget, setDeleteActivityTarget] =
    useState<ActivityResponse>();
  const [deleteGroupTarget, setDeleteGroupTarget] =
    useState<ActivityGroupWithActivitiesResponse>();
  const [groupsManager, setGroupsManager] = useState<{
    initialGroup?: ActivityGroupWithActivitiesResponse;
  }>();

  const refresh = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: queryKeys.activities }),
      qc.invalidateQueries({ queryKey: queryKeys.activityGroups }),
    ]);
  };
  const createActivity = useMutation({
    mutationFn: (body: ActivityCreate) => api.createActivity(body),
    onSuccess: async () => {
      setActivityForm(undefined);
      await refresh();
    },
  });
  const updateActivity = useMutation({
    mutationFn: ({ id, body }: { id: string; body: ActivityUpdate }) =>
      api.updateActivity(id, body),
    onSuccess: async () => {
      setActivityForm(undefined);
      await refresh();
    },
  });
  const removeActivity = useMutation({
    mutationFn: (id: string) => api.deleteActivity(id),
    onSuccess: async () => {
      setDeleteActivityTarget(undefined);
      await refresh();
    },
  });
  const reorderActivity = useMutation({
    mutationFn: (body: { updates: { id: string; position: number }[] }) =>
      api.reorderActivities(body),
    onSuccess: async () => {
      await Promise.all([
        refresh(),
        // Moments embed activity positions, so refreshing the activity list
        // alone leaves cached chips stale when a reader is revisited.
        qc.invalidateQueries({ queryKey: ["moments"] }),
        qc.invalidateQueries({ queryKey: ["moment"] }),
      ]);
    },
  });
  const reorderWithinGroup = (
    siblings: ActivityResponse[],
    draggedId: string,
    targetId: string,
    insertAfter = false,
  ) => {
    if (reorderActivity.isPending || searching) return;
    const from = siblings.findIndex((item) => item.id === draggedId);
    if (from < 0 || draggedId === targetId) return;
    const reordered = [...siblings];
    const [moved] = reordered.splice(from, 1);
    const targetIndex = reordered.findIndex((item) => item.id === targetId);
    if (targetIndex < 0) return;
    reordered.splice(targetIndex + (insertAfter ? 1 : 0), 0, moved);
    reorderActivity.mutate({
      updates: reordered.map((item, position) => ({ id: item.id, position })),
    });
  };
  const reorderByDrop = (
    siblings: ActivityResponse[],
    draggedId: string,
    targetId: string,
  ) => {
    const from = siblings.findIndex((item) => item.id === draggedId);
    const target = siblings.findIndex((item) => item.id === targetId);
    reorderWithinGroup(siblings, draggedId, targetId, from < target);
  };
  const createGroup = useMutation({
    mutationFn: (body: ActivityGroupCreate) => api.createActivityGroup(body),
    onSuccess: refresh,
  });
  const updateGroup = useMutation({
    mutationFn: ({ id, body }: { id: string; body: ActivityGroupUpdate }) =>
      api.updateActivityGroup(id, body),
    onSuccess: refresh,
  });
  const removeGroup = useMutation({
    mutationFn: (id: string) => api.deleteActivityGroup(id),
    onSuccess: async () => {
      setDeleteGroupTarget(undefined);
      await refresh();
    },
  });

  const loadError = activitiesResult.isError || groupsResult.isError;
  const normalizedSearch = search.trim().toLowerCase();
  const searching = normalizedSearch.length > 0;
  const matchesActivity = (activity: ActivityResponse) =>
    !searching || activity.name.toLowerCase().includes(normalizedSearch);

  const groupView = groups.map((group) => {
    const members = activities
      .filter((activity) => activity.group_id === group.id)
      .sort(comparePositionThenName);
    return {
      group,
      members,
      visible: members.filter(matchesActivity),
      nameMatches:
        searching && group.name.toLowerCase().includes(normalizedSearch),
    };
  });
  const ungrouped = activities
    .filter((activity) => !activity.group_id)
    .sort(comparePositionThenName)
    .filter(matchesActivity);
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
    <main className="jv-library" aria-label={t`Activities`}>
      <PageBar
        className="jv-page-bar--compact-only"
        leading={
          <IconButton label={t`Open navigation`} onClick={shell.openNavigation}>
            <Menu aria-hidden="true" size={19} />
          </IconButton>
        }
        title={
          <span className="jv-label jv-truncate">
            <Trans>Activities</Trans>
          </span>
        }
      />
      <header className="jv-library__header">
        <div className="jv-library__headings">
          <h1 className="jv-display jv-library__heading">
            <Trans>Activities</Trans>
          </h1>
          <p className="jv-library__intro jv-body">
            <Trans>Organise the activities you record in your journal.</Trans>
          </p>
        </div>
        <div className="jv-library__actions">
          <Button variant="secondary" onClick={() => setGroupsManager({})}>
            <Trans>Manage groups</Trans>
          </Button>
          <Button
            variant="default"
            onClick={() => setActivityForm({ mode: "create", groupId: null })}
          >
            <Plus aria-hidden="true" size={16} />
            <Trans>Add activity</Trans>
          </Button>
        </div>
      </header>

      <div className="jv-library__scroll" ref={scrollRef}>
        <div className="jv-library__body">
          <SearchInput
            className="jv-search-wrap"
            label={t`Search activities`}
            placeholder={t`Search activities or groups…`}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onClear={() => setSearch("")}
          />

          {loading && <ActivitiesSkeleton />}
          {loadError && (
            <StatusView
              role="alert"
              tone="danger"
              icon={<TriangleAlert size={20} />}
              title={t`Activities could not be loaded`}
              description={t`Check your connection and try again.`}
              action={
                <Button
                  variant="secondary"
                  onClick={() => {
                    activitiesResult.refetch();
                    groupsResult.refetch();
                  }}
                >
                  <Trans>Try again</Trans>
                </Button>
              }
            />
          )}
          {reorderActivity.isError && (
            <p className="jv-library__alert" role="alert">
              <Trans>The activity order could not be saved.</Trans>
            </p>
          )}
          {!loading && !loadError && !activities.length && !groups.length && (
            <StatusView
              icon={<Sparkles size={20} />}
              title={t`No activities yet`}
              description={t`Add an activity or create a group to begin organising your Library.`}
              action={
                <Button
                  variant="default"
                  onClick={() =>
                    setActivityForm({ mode: "create", groupId: null })
                  }
                >
                  <Plus aria-hidden="true" size={16} />
                  <Trans>Add activity</Trans>
                </Button>
              }
            />
          )}
          {!loading &&
            !loadError &&
            (activities.length > 0 || groups.length > 0) && (
              <div className="jv-lib-dir">
                {groupView.map(({ group, members, visible, nameMatches }) => {
                  if (searching && !nameMatches && !visible.length) return null;
                  return (
                    <GroupSection
                      key={group.id}
                      title={group.name}
                      colorValue={group.color_value}
                      icon={group.icon}
                      count={group.activities?.length ?? members.length}
                      open={searching || !collapsed.has(group.id)}
                      onToggle={() => toggleGroup(group.id)}
                      menu={
                        <AppAdaptiveMenu
                          label={t`Actions for group ${group.name}`}
                          align="end"
                          actions={[
                            {
                              kind: "command",
                              id: "add-activity",
                              label: t`Add activity to group`,
                              icon: Plus,
                              onSelect: () =>
                                setActivityForm({
                                  mode: "create",
                                  groupId: group.id,
                                }),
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
                          {visible.map((activity) => (
                            <ActivityListItem
                              key={activity.id}
                              activity={activity}
                              index={members.indexOf(activity)}
                              siblingCount={members.length}
                              canReorder={!searching}
                              reordering={reorderActivity.isPending}
                              onMove={(direction) =>
                                reorderWithinGroup(
                                  members,
                                  activity.id,
                                  members[members.indexOf(activity) + direction]
                                    ?.id ?? activity.id,
                                  direction === 1,
                                )
                              }
                              onDrop={(draggedId) =>
                                reorderByDrop(members, draggedId, activity.id)
                              }
                              onEdit={() =>
                                setActivityForm({
                                  mode: "edit",
                                  activity,
                                })
                              }
                              onDelete={() => setDeleteActivityTarget(activity)}
                            />
                          ))}
                        </ul>
                      ) : (
                        <div className="jv-lib-section__empty">
                          {searching ? (
                            <span>
                              <Trans>
                                No matching activities in this group.
                              </Trans>
                            </span>
                          ) : (
                            <>
                              <span>
                                <Trans>No activities in this group yet.</Trans>
                              </span>
                              <Button
                                variant="ghost"
                                onClick={() =>
                                  setActivityForm({
                                    mode: "create",
                                    groupId: group.id,
                                  })
                                }
                              >
                                <Plus aria-hidden="true" size={15} />
                                <Trans>Add activity</Trans>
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
                      {ungrouped.map((activity, index) => (
                        <ActivityListItem
                          key={activity.id}
                          activity={activity}
                          index={index}
                          siblingCount={ungrouped.length}
                          canReorder={!searching}
                          reordering={reorderActivity.isPending}
                          onMove={(direction) =>
                            reorderWithinGroup(
                              ungrouped,
                              activity.id,
                              ungrouped[index + direction]?.id ?? activity.id,
                              direction === 1,
                            )
                          }
                          onDrop={(draggedId) =>
                            reorderByDrop(ungrouped, draggedId, activity.id)
                          }
                          onEdit={() =>
                            setActivityForm({ mode: "edit", activity })
                          }
                          onDelete={() => setDeleteActivityTarget(activity)}
                        />
                      ))}
                    </ul>
                  </GroupSection>
                )}

                {nothingMatches && (
                  <div className="jv-lib-dir__nomatch">
                    <StatusView
                      title={t`No activities found`}
                      description={t`No activities or groups match “${search.trim()}”.`}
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

      {activityForm && (
        <ActivityFormDialog
          state={activityForm}
          groups={groups}
          submitting={createActivity.isPending || updateActivity.isPending}
          failed={createActivity.isError || updateActivity.isError}
          onClose={() => setActivityForm(undefined)}
          onSubmit={async (body) => {
            if (activityForm.mode === "create")
              await createActivity.mutateAsync(body as ActivityCreate);
            else
              await updateActivity.mutateAsync({
                id: activityForm.activity.id,
                body,
              });
          }}
        />
      )}
      {groupsManager && (
        <GroupsManagerDialog
          groups={groups}
          initialGroup={groupsManager.initialGroup}
          itemCopy={ACTIVITY_GROUP_COPY}
          itemCount={(group) =>
            (group as ActivityGroupWithActivitiesResponse).activities?.length ??
            0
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
            await createGroup.mutateAsync({ ...body, position: groups.length });
          }}
          onUpdate={async (id, body) => {
            await updateGroup.mutateAsync({ id, body });
          }}
          onDelete={async (id) => {
            await removeGroup.mutateAsync(id);
          }}
        />
      )}
      {deleteActivityTarget && (
        <AppConfirmDialog
          open
          onOpenChange={(open) => !open && setDeleteActivityTarget(undefined)}
          title={t`Delete ${deleteActivityTarget.name}?`}
          description={t`The activity is hidden from active lists. Existing moment references remain.`}
          confirmLabel={
            removeActivity.isPending ? t`Deleting…` : t`Delete activity`
          }
          destructive
          pending={removeActivity.isPending}
          onConfirm={() => removeActivity.mutate(deleteActivityTarget.id)}
        >
          {removeActivity.isError && (
            <p className="jv-library__alert" role="alert">
              <Trans>The activity could not be deleted. Try again.</Trans>
            </p>
          )}
        </AppConfirmDialog>
      )}
      {deleteGroupTarget && (
        <AppConfirmDialog
          open
          onOpenChange={(open) => !open && setDeleteGroupTarget(undefined)}
          title={t`Delete ${deleteGroupTarget.name}?`}
          description={t`Activities remain in your Library and move to Without a group.`}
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

function comparePositionThenName(a: ActivityResponse, b: ActivityResponse) {
  const position = (a.position ?? 0) - (b.position ?? 0);
  return position || a.name.localeCompare(b.name);
}

function ActivitiesSkeleton() {
  const { t } = useLingui();
  return (
    <div
      className="jv-lib-dir"
      role="status"
      aria-label={t`Loading activities`}
    >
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

function ActivityFormDialog({
  state,
  groups,
  submitting,
  failed,
  onClose,
  onSubmit,
}: {
  state: ActivityFormState;
  groups: ActivityGroupWithActivitiesResponse[];
  submitting: boolean;
  failed: boolean;
  onClose: () => void;
  onSubmit: (body: ActivityCreate | ActivityUpdate) => Promise<void>;
}) {
  const { t } = useLingui();
  const activity = state.mode === "edit" ? state.activity : undefined;
  const formId = useId();
  const autoFocus = useOverlayAutoFocus();
  const nameId = useId();
  const groupSelectId = useId();
  const colorName = useId();
  const iconName = useId();
  const initialName = activity?.name ?? "";
  const initialGroup =
    state.mode === "create"
      ? (state.groupId ?? "")
      : (state.activity.group_id ?? "");
  const initialColor = activity?.color ?? "";
  const initialIcon = activity?.icon ?? "";
  const [name, setName] = useState(initialName);
  const [selectedGroup, setSelectedGroup] = useState(initialGroup);
  const [color, setColor] = useState(initialColor);
  const [icon, setIcon] = useState(initialIcon);
  const trimmed = name.trim();
  const dirty = activity
    ? trimmed !== initialName ||
      selectedGroup !== initialGroup ||
      color !== initialColor ||
      icon !== initialIcon
    : Boolean(trimmed);
  const tint = (hex: string): CSSProperties =>
    ({ "--entity-accent": hex }) as CSSProperties;

  return (
    <AppAdaptiveDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={activity ? t`Edit ${activity.name}` : t`Add activity`}
      description={t`Choose how this activity appears when you record a moment.`}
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
            {submitting ? t`Saving…` : activity ? t`Save` : t`Add activity`}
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
              name: trimmed,
              group_id: selectedGroup || null,
              color: color || null,
              icon: icon || null,
            });
          } catch {
            // The mutation state renders the human failure message and the
            // controlled fields intentionally remain untouched.
          }
        }}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor={nameId}>
              <Trans>Activity name</Trans>
            </FieldLabel>
            <Input
              id={nameId}
              aria-label={t`Activity name`}
              value={name}
              autoFocus={autoFocus}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={groupSelectId}>
              <Trans>Group</Trans>
            </FieldLabel>
            <NativeSelect
              id={groupSelectId}
              value={selectedGroup}
              onChange={(event) => setSelectedGroup(event.target.value)}
            >
              <option value="">{t`Without a group`}</option>
              {groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name}
                </option>
              ))}
            </NativeSelect>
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
              The activity could not be saved. Your changes are still here.
            </Trans>
          </p>
        )}
      </form>
    </AppAdaptiveDialog>
  );
}
