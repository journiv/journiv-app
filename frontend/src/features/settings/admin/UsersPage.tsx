import { i18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Pencil,
  Trash2,
  UserCheck,
  UserPlus,
  UsersRound,
  UserX,
} from "lucide-react";
import { useMemo, useState } from "react";
import { signOut } from "../../../api/auth/session";
import { api } from "../../../api/client/api";
import { ApiError, errorCode } from "../../../api/client/errors";
import type {
  AdminUserCreate,
  AdminUserListResponse,
  AdminUserUpdate,
  OwnedSharedJournal,
} from "../../../api/generated/types.gen";
import { queryKeys } from "../../../api/query/keys";
import { invalidateSharedContent } from "../../sharing/invalidateSharedContent";
import { adminUsersQuery, currentUserQuery } from "../../../api/query/options";
import {
  AppAdaptiveMenu,
  type AppMenuAction,
} from "../../../components/journiv/AppAdaptiveMenu";
import { StatusView } from "../../../components/journiv/StatusView";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../../components/ui/empty";
import { SearchInput } from "../../../components/ui/search-input";
import { Skeleton } from "../../../components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../../components/ui/table";
import { useSettingsDirty } from "../SettingsModal";
import { openPageAfresh } from "../../../platform/openPage";
import { SettingsSection } from "../SettingsSection";
import { DeleteUserDialog } from "./DeleteUserDialog";
import { UserForm, type UserFormValues } from "./UserForm";
import "./users.css";
import { formatLocale, formatNumber } from "../../../app/i18n/i18n";

const PAGE_SIZE = 10;

/** The journals a refused delete names, from the 409 body. */
function ownedSharedJournals(error: unknown): OwnedSharedJournal[] {
  if (errorCode(error) !== "owns_shared_journals") return [];
  const body = (error as ApiError).body as {
    detail?: { journals?: OwnedSharedJournal[] };
  };
  return body.detail?.journals ?? [];
}

/**
 * The backend returns a precise `detail` for the rules an admin can hit
 * (last administrator, duplicate email, password policy). Show it verbatim for
 * client errors; fall back to a written line for 5xx / no-response.
 */
function writeReason(error: unknown, fallback: string) {
  if (
    error instanceof ApiError &&
    typeof error.status === "number" &&
    error.status >= 400 &&
    error.status < 500 &&
    error.message
  )
    return error.message;
  return fallback;
}

function signOutAndReload() {
  void signOut().then(() => openPageAfresh("/login"));
}

type Editor =
  | { kind: "create" }
  | { kind: "edit"; user: AdminUserListResponse };

function initials(name: string, email: string) {
  const parts = (name.trim() || email.trim()).split(/\s+/).filter(Boolean);
  if (!parts.length) return "";
  return (
    parts.length > 1
      ? `${parts[0][0]}${parts[parts.length - 1][0]}`
      : parts[0].slice(0, 2)
  ).toUpperCase();
}

function accountDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(formatLocale(), {
    dateStyle: "medium",
  }).format(date);
}

function authLabel(user: AdminUserListResponse) {
  if (user.login_type === "local") return i18n._(msg`Password`);
  if (user.login_type === "oidc") return "OIDC";
  return user.login_type;
}

function providerLabel(provider: string) {
  try {
    return new URL(provider).hostname;
  } catch {
    return provider;
  }
}

function UsersSkeleton() {
  const { t } = useLingui();
  return (
    <div
      className="jv-users__skeleton"
      role="status"
      aria-label={t`Loading users`}
    >
      <Skeleton height="2.25rem" />
      {[0, 1, 2, 3].map((row) => (
        <div className="jv-users__skeleton-row" key={row}>
          <Skeleton width="2.25rem" height="2.25rem" className="rounded-full" />
          <div>
            <Skeleton width="9rem" height="0.85rem" />
            <Skeleton width="13rem" height="0.7rem" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function UsersPage() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const usersQuery = useQuery(adminUsersQuery());
  const currentUser = useQuery(currentUserQuery());
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [editor, setEditor] = useState<Editor>();
  const [formDirty, setFormDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formFailure, setFormFailure] = useState<string>();
  const [statusUserId, setStatusUserId] = useState<string>();
  const [actionFailure, setActionFailure] = useState<string>();
  const [deleteTarget, setDeleteTarget] = useState<AdminUserListResponse>();
  const [deleting, setDeleting] = useState(false);
  const [deleteFailure, setDeleteFailure] = useState<string>();
  // Journals other people write in, which go with the account. Known only
  // after the server refuses the first try.
  const [sharedJournals, setSharedJournals] = useState<OwnedSharedJournal[]>(
    [],
  );
  useSettingsDirty(formDirty);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return usersQuery.data ?? [];
    return (usersQuery.data ?? []).filter((user) =>
      [
        user.name,
        user.email,
        user.role,
        user.is_active ? "active" : "inactive",
        user.login_type,
        ...(user.linked_providers ?? []),
        // What the table shows, so a search in the interface language works.
        user.role === "admin" ? t`Administrator` : t`User`,
        user.is_active ? t`Active` : t`Inactive`,
        authLabel(user),
      ].some((value) => value.toLowerCase().includes(needle)),
    );
  }, [search, usersQuery.data, t]);

  const activeAdminCount = useMemo(
    () =>
      (usersQuery.data ?? []).filter(
        (candidate) => candidate.role === "admin" && candidate.is_active,
      ).length,
    [usersQuery.data],
  );

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const visibleUsers = filtered.slice(
    safePage * PAGE_SIZE,
    (safePage + 1) * PAGE_SIZE,
  );

  async function refreshUsers(userId?: string) {
    const jobs: Promise<unknown>[] = [
      queryClient.invalidateQueries({ queryKey: queryKeys.adminUsers }),
    ];
    if (userId === currentUser.data?.id)
      jobs.push(queryClient.invalidateQueries({ queryKey: queryKeys.me }));
    await Promise.all(jobs);
  }

  async function saveUser(values: UserFormValues) {
    if (!editor) return;
    setSaving(true);
    setFormFailure(undefined);
    try {
      if (editor.kind === "create") {
        await api.createAdminUser(values as AdminUserCreate);
        setPage(0);
        await refreshUsers();
      } else {
        await api.updateAdminUser(editor.user.id, values as AdminUserUpdate);
        await refreshUsers(editor.user.id);
      }
      setFormDirty(false);
      setEditor(undefined);
    } catch (error) {
      setFormFailure(
        writeReason(
          error,
          editor.kind === "create"
            ? t`This account couldn’t be created. The email may already be in use.`
            : t`These changes couldn’t be saved. Try again.`,
        ),
      );
    } finally {
      setSaving(false);
    }
  }

  async function setActive(user: AdminUserListResponse) {
    const nextActive = !user.is_active;
    setStatusUserId(user.id);
    setActionFailure(undefined);
    try {
      await api.updateAdminUser(user.id, { is_active: nextActive });
      if (user.id === currentUser.data?.id && !nextActive) {
        signOutAndReload();
        return;
      }
      await refreshUsers(user.id);
    } catch (error) {
      setActionFailure(
        writeReason(
          error,
          nextActive
            ? t`${user.name} couldn’t be activated. Try again.`
            : t`${user.name} couldn’t be deactivated. Try again.`,
        ),
      );
    } finally {
      setStatusUserId(undefined);
    }
  }

  function closeDelete() {
    setDeleteTarget(undefined);
    setDeleteFailure(undefined);
    setSharedJournals([]);
  }

  async function deleteUser() {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteFailure(undefined);
    try {
      await api.deleteAdminUser(deleteTarget.id, sharedJournals.length > 0);
      if (deleteTarget.id === currentUser.data?.id) {
        signOutAndReload();
        return;
      }
      await Promise.all([refreshUsers(), invalidateSharedContent(queryClient)]);
      closeDelete();
    } catch (error) {
      const owned = ownedSharedJournals(error);
      if (owned.length > 0) {
        setSharedJournals(owned);
        return;
      }
      setDeleteFailure(
        writeReason(error, t`This account couldn’t be deleted. Try again.`),
      );
    } finally {
      setDeleting(false);
    }
  }

  if (editor)
    return (
      <UserForm
        user={editor.kind === "edit" ? editor.user : undefined}
        saving={saving}
        failedMessage={formFailure}
        onDirtyChange={setFormDirty}
        onCancel={() => {
          setFormFailure(undefined);
          setEditor(undefined);
        }}
        onSubmit={saveUser}
      />
    );

  return (
    // `jv-users` is the query container for the table's column budget, and the
    // wide measure is because this is a data table rather than a form
    // (DESIGN.md, docs/features/settings.md).
    <div className="jv-settings__body jv-settings__body--wide jv-users">
      <SettingsSection
        title={t`Users`}
        titleId="users-title"
        intro={t`Create accounts and manage access to this Journiv instance.`}
        action={
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setFormFailure(undefined);
              setEditor({ kind: "create" });
            }}
          >
            <UserPlus data-icon="inline-start" />
            <Trans>Add user</Trans>
          </Button>
        }
      >
        {usersQuery.isLoading ? (
          <UsersSkeleton />
        ) : usersQuery.isError ? (
          <StatusView
            tone="danger"
            role="alert"
            title={t`We couldn’t load users`}
            description={t`Something went wrong reaching the server.`}
            action={
              <Button
                variant="secondary"
                onClick={() => void usersQuery.refetch()}
              >
                <Trans>Try again</Trans>
              </Button>
            }
          />
        ) : (
          <>
            <div className="jv-users__toolbar">
              <SearchInput
                label={t`Search users`}
                placeholder={t`Search by name, email, role or provider…`}
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setPage(0);
                }}
                onClear={() => {
                  setSearch("");
                  setPage(0);
                }}
              />
              <p className="jv-users__count jv-meta">
                {plural(filtered.length, {
                  one: "# account",
                  other: "# accounts",
                })}
              </p>
            </div>

            {actionFailure && (
              <Alert variant="destructive">
                <AlertDescription>{actionFailure}</AlertDescription>
              </Alert>
            )}

            {visibleUsers.length ? (
              <>
                <Table className="jv-users-table">
                  <TableCaption className="sr-only">
                    <Trans>
                      Accounts with their role, status and last activity; each
                      row also carries the account's email and sign-in method
                    </Trans>
                  </TableCaption>
                  <TableHeader>
                    <TableRow>
                      <TableHead>
                        <Trans>User</Trans>
                      </TableHead>
                      <TableHead className="jv-users-table__role">
                        <Trans>Role</Trans>
                      </TableHead>
                      <TableHead className="jv-users-table__status">
                        <Trans>Status</Trans>
                      </TableHead>
                      <TableHead className="jv-users-table__last">
                        <Trans>Last active</Trans>
                      </TableHead>
                      <TableHead className="jv-users-table__actions">
                        <span className="sr-only">
                          <Trans>Actions</Trans>
                        </span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleUsers.map((user) => {
                      const isCurrent = user.id === currentUser.data?.id;
                      const isLastActiveAdmin =
                        user.role === "admin" &&
                        user.is_active &&
                        activeAdminCount <= 1;
                      return (
                        <TableRow key={user.id}>
                          <TableCell className="jv-users-table__user">
                            <span className="jv-users-table__user-content">
                              <span
                                className="jv-users__avatar jv-caption"
                                aria-hidden="true"
                              >
                                {initials(user.name, user.email)}
                              </span>
                              <span className="jv-users__identity">
                                <span className="jv-users__name">
                                  {user.name}
                                  {isCurrent && (
                                    <Badge variant="ghost">
                                      <Trans>You</Trans>
                                    </Badge>
                                  )}
                                </span>
                                <span className="jv-users__email">
                                  {user.email}
                                </span>
                                {/* Authentication lives here rather than in a
                                    column of its own: the settings modal never
                                    gives this table more than about 1000px, and
                                    six columns want ~950px of that, so the
                                    column could only ever have existed in a
                                    sliver of widths (users.css). */}
                                <span className="jv-users__auth jv-caption">
                                  {authLabel(user)}
                                  {user.linked_providers?.length ? (
                                    <>
                                      {" · "}
                                      <span
                                        className="jv-users__providers"
                                        title={user.linked_providers.join(", ")}
                                      >
                                        {user.linked_providers
                                          .map(providerLabel)
                                          .join(", ")}
                                      </span>
                                    </>
                                  ) : null}
                                </span>
                                {/* The Last active column's content, shown only
                                    at the widths where that column is dropped.
                                    `display: none` keeps the duplicate out of
                                    the accessibility tree. */}
                                <span className="jv-users__last-fallback jv-caption">
                                  {user.last_login_at
                                    ? t`Last active ${accountDate(user.last_login_at)}`
                                    : t`Never signed in`}
                                </span>
                              </span>
                            </span>
                          </TableCell>
                          <TableCell className="jv-users-table__role">
                            <Badge
                              variant={
                                user.role === "admin" ? "outline" : "secondary"
                              }
                            >
                              {user.role === "admin"
                                ? t`Administrator`
                                : t`User`}
                            </Badge>
                          </TableCell>
                          <TableCell className="jv-users-table__status">
                            <Badge
                              variant={user.is_active ? "secondary" : "outline"}
                            >
                              {user.is_active ? t`Active` : t`Inactive`}
                            </Badge>
                          </TableCell>
                          <TableCell className="jv-users-table__last">
                            <span className="jv-users-table__cell-stack">
                              {user.last_login_at ? (
                                <time dateTime={user.last_login_at}>
                                  {accountDate(user.last_login_at)}
                                </time>
                              ) : (
                                <span>
                                  <Trans>Never</Trans>
                                </span>
                              )}
                              <span className="jv-users__created jv-caption">
                                <Trans>
                                  Created {accountDate(user.created_at)}
                                </Trans>
                              </span>
                            </span>
                          </TableCell>
                          <TableCell className="jv-users-table__actions">
                            <AppAdaptiveMenu
                              label={t`Actions for ${user.name}`}
                              align="end"
                              actions={[
                                {
                                  kind: "command",
                                  id: "edit",
                                  label: t`Edit`,
                                  icon: Pencil,
                                  onSelect: () => {
                                    setFormFailure(undefined);
                                    setEditor({ kind: "edit", user });
                                  },
                                },
                                // Your own account cannot be deactivated or
                                // deleted from this row.
                                ...(isCurrent
                                  ? []
                                  : ([
                                      {
                                        kind: "command",
                                        id: "active",
                                        label: user.is_active
                                          ? t`Deactivate`
                                          : t`Activate`,
                                        icon: user.is_active
                                          ? UserX
                                          : UserCheck,
                                        disabled:
                                          statusUserId === user.id ||
                                          isLastActiveAdmin,
                                        onSelect: () => void setActive(user),
                                      },
                                      {
                                        kind: "command",
                                        id: "delete",
                                        label: t`Delete`,
                                        icon: Trash2,
                                        destructive: true,
                                        separatorBefore: true,
                                        disabled: isLastActiveAdmin,
                                        onSelect: () => {
                                          setDeleteFailure(undefined);
                                          setDeleteTarget(user);
                                        },
                                      },
                                    ] satisfies AppMenuAction[])),
                              ]}
                            />
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>

                {filtered.length > PAGE_SIZE && (
                  <div className="jv-users__pagination">
                    <p className="jv-meta">
                      <Trans>
                        {formatNumber(safePage * PAGE_SIZE + 1)}–
                        {formatNumber(
                          Math.min((safePage + 1) * PAGE_SIZE, filtered.length),
                        )}{" "}
                        of {formatNumber(filtered.length)}
                      </Trans>
                    </p>
                    <div>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={safePage === 0}
                        onClick={() =>
                          setPage((current) => Math.max(0, current - 1))
                        }
                      >
                        <Trans>Previous</Trans>
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={safePage + 1 >= pageCount}
                        onClick={() => setPage((current) => current + 1)}
                      >
                        <Trans>Next</Trans>
                      </Button>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <UsersRound aria-hidden="true" />
                  </EmptyMedia>
                  <EmptyTitle>
                    {search ? t`No matching users` : t`No users`}
                  </EmptyTitle>
                  <EmptyDescription>
                    {search
                      ? t`Try another name, email, role or provider.`
                      : t`Create the first account for this instance.`}
                  </EmptyDescription>
                </EmptyHeader>
                {search && (
                  <EmptyContent>
                    <Button variant="secondary" onClick={() => setSearch("")}>
                      <Trans>Clear search</Trans>
                    </Button>
                  </EmptyContent>
                )}
              </Empty>
            )}
          </>
        )}
      </SettingsSection>

      {deleteTarget && (
        <DeleteUserDialog
          user={deleteTarget}
          currentUserId={currentUser.data?.id}
          deleting={deleting}
          failure={deleteFailure}
          sharedJournals={sharedJournals}
          onOpenChange={(open) => {
            if (!open && !deleting) closeDelete();
          }}
          onConfirm={deleteUser}
        />
      )}
    </div>
  );
}
