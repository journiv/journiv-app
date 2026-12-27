import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  Hash,
  Plus,
  Sparkles,
  Tags as TagsIcon,
  TriangleAlert,
} from "lucide-react";
import { useId, useMemo, useState } from "react";
import { api } from "../../api/client/api";
import { ApiError } from "../../api/client/errors";
import type { TagResponse } from "../../api/generated/types.gen";
import { queryKeys } from "../../api/query/keys";
import { tagAnalyticsQuery, tagsQuery } from "../../api/query/options";
import { formatLocale, formatNumber } from "../../app/i18n/i18n";
import {
  AppAdaptiveDialog,
  useOverlayAutoFocus,
} from "../../components/journiv/AppAdaptiveDialog";
import { AppAdaptiveMenu } from "../../components/journiv/AppAdaptiveMenu";
import { AppConfirmDialog } from "../../components/journiv/AppConfirmDialog";
import { LibraryRow } from "../../components/journiv/LibraryRow";
import { StatusView } from "../../components/journiv/StatusView";
import { Button } from "../../components/ui/button";
import { Field, FieldGroup, FieldLabel } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { RadioGroup, RadioGroupItem } from "../../components/ui/radio-group";
import { SearchInput } from "../../components/ui/search-input";
import { Skeleton } from "../../components/ui/skeleton";
import { formatDateMedium } from "../../lib/datetime";
import { usePlusCapability } from "../plus/usePlusCapability";
import { LibraryWorkspace } from "./LibraryWorkspace";
import { DistributionBars, Sparkline, StatTiles } from "./tagCharts";
import { viewMomentsAction } from "./viewMomentsAction";
import "./library.css";
import "./tags.css";
import { NativeSelect } from "../../components/ui/native-select";

type SortKey = "usage" | "name" | "recent";

const SORTS: { key: SortKey; label: MessageDescriptor }[] = [
  { key: "usage", label: msg`Most used` },
  { key: "name", label: msg`A–Z` },
  { key: "recent", label: msg`Recently added` },
];

/** "#name". Kept out of plural message text, where ICU reads "#" as the count. */
function hashtag(name: string) {
  return `#${name}`;
}

function sortTags(tags: TagResponse[], key: SortKey): TagResponse[] {
  const copy = [...tags];
  if (key === "name") return copy.sort((a, b) => a.name.localeCompare(b.name));
  if (key === "recent")
    return copy.sort((a, b) => b.created_at.localeCompare(a.created_at));
  return copy.sort(
    (a, b) => b.usage_count - a.usage_count || a.name.localeCompare(b.name),
  );
}

function momentCount(count: number) {
  const n = formatNumber(count);
  return plural(count, { one: `${n} moment`, other: `${n} moments` });
}

/** A 403/503 from a Plus endpoint is a capability answer, never a screen error. */
function isPlusLocked(error: unknown): boolean {
  return (
    error instanceof ApiError && (error.status === 403 || error.status === 503)
  );
}

export function TagsPage() {
  const { t } = useLingui();
  const qc = useQueryClient();
  const plus = usePlusCapability();

  const tagsResult = useQuery(tagsQuery());
  const tags = useMemo(() => tagsResult.data ?? [], [tagsResult.data]);

  const analyticsResult = useQuery({
    ...tagAnalyticsQuery(),
    enabled: plus.isSupporter,
  });

  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<SortKey>("usage");
  const [creating, setCreating] = useState(false);
  const [mergeSource, setMergeSource] = useState<TagResponse>();
  const [deleteTarget, setDeleteTarget] = useState<TagResponse>();
  const [cleanupOpen, setCleanupOpen] = useState(false);

  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: queryKeys.tags }),
      qc.invalidateQueries({ queryKey: queryKeys.tagAnalytics }),
    ]);

  const createTag = useMutation({
    mutationFn: (name: string) => api.createTag({ name }),
    onSuccess: async () => {
      setCreating(false);
      await refresh();
    },
  });
  const mergeTags = useMutation({
    mutationFn: ({ source, target }: { source: string; target: string }) =>
      api.mergeTags(source, target),
    onSuccess: async () => {
      setMergeSource(undefined);
      await refresh();
    },
  });
  const removeTag = useMutation({
    mutationFn: (id: string) => api.deleteTag(id),
    onSuccess: async () => {
      setDeleteTarget(undefined);
      await refresh();
    },
  });
  const cleanup = useMutation({
    mutationFn: () => api.deleteUnusedTags(),
    onSuccess: async () => {
      setCleanupOpen(false);
      await refresh();
    },
  });

  const normalized = search.trim().toLowerCase();
  const visible = useMemo(() => {
    const filtered = normalized
      ? tags.filter((t) => t.name.includes(normalized))
      : tags;
    return sortTags(filtered, sort);
  }, [tags, normalized, sort]);

  const usedCount = tags.filter((t) => t.usage_count > 0).length;
  const unusedCount = tags.length - usedCount;
  const avgUses = tags.length
    ? tags.reduce((sum, t) => sum + t.usage_count, 0) / tags.length
    : 0;

  const loading = tagsResult.isLoading;
  const loadError = tagsResult.isError;
  const nothing = !loading && !loadError && tags.length === 0;

  return (
    <LibraryWorkspace
      title={t`Tags`}
      isLoading={loading}
      actions={
        <>
          {unusedCount > 0 && (
            <Button variant="ghost" onClick={() => setCleanupOpen(true)}>
              <Trans>Clean up {unusedCount} unused</Trans>
            </Button>
          )}
          <Button variant="secondary" onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" size={16} />
            <Trans>New tag</Trans>
          </Button>
        </>
      }
    >
      {!loading && !loadError && tags.length > 0 && (
        <TagInsights
          total={tags.length}
          used={usedCount}
          unused={unusedCount}
          avg={avgUses}
          plus={plus}
          analytics={
            analyticsResult.data && !analyticsResult.isError
              ? analyticsResult.data
              : undefined
          }
          analyticsLocked={
            analyticsResult.isError && isPlusLocked(analyticsResult.error)
          }
        />
      )}

      <div className="jv-tags__controls">
        <SearchInput
          className="jv-tags__search"
          label={t`Search tags`}
          placeholder={t`Search tags…`}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          onClear={() => setSearch("")}
        />
        <label className="jv-tags__sort" htmlFor="tags-sort">
          <span className="sr-only">
            <Trans>Sort tags</Trans>
          </span>
          <NativeSelect
            id="tags-sort"
            value={sort}
            onChange={(event) => setSort(event.target.value as SortKey)}
          >
            {SORTS.map((option) => (
              <option key={option.key} value={option.key}>
                {t(option.label)}
              </option>
            ))}
          </NativeSelect>
        </label>
      </div>

      {loading && <TagsSkeleton />}

      {loadError && (
        <StatusView
          role="alert"
          tone="danger"
          icon={<TriangleAlert size={20} />}
          title={t`Tags could not be loaded`}
          description={t`Check your connection and try again.`}
          action={
            <Button variant="secondary" onClick={() => tagsResult.refetch()}>
              <Trans>Try again</Trans>
            </Button>
          }
        />
      )}

      {nothing && (
        <StatusView
          icon={<TagsIcon size={20} />}
          title={t`No tags yet`}
          description={t`Tags are created as you add them to moments. You can also start one here.`}
          action={
            <Button variant="default" onClick={() => setCreating(true)}>
              <Plus aria-hidden="true" size={16} />
              <Trans>New tag</Trans>
            </Button>
          }
        />
      )}

      {!loading && !loadError && tags.length > 0 && visible.length === 0 && (
        <StatusView
          title={t`No tags found`}
          description={t`No tag matches “${search.trim()}”.`}
          action={
            <Button variant="secondary" onClick={() => setSearch("")}>
              <Trans>Clear search</Trans>
            </Button>
          }
        />
      )}

      {visible.length > 0 && (
        <ul className="jv-lib-section__grid">
          {visible.map((tag) => (
            <LibraryRow
              key={tag.id}
              rowLink={
                <Link
                  to="/library/tags/$tagId"
                  params={{ tagId: tag.id }}
                  search={{ q: "" }}
                />
              }
              leading={<Hash aria-hidden="true" size={15} />}
              title={tag.name}
              meta={t`${momentCount(tag.usage_count)} · added ${formatDateMedium(
                tag.created_at,
              )}`}
              actions={
                <AppAdaptiveMenu
                  label={t`Actions for ${tag.name}`}
                  align="end"
                  actions={[
                    viewMomentsAction({ tag: tag.id }),
                    {
                      kind: "command",
                      id: "merge",
                      label: t`Merge into…`,
                      onSelect: () => setMergeSource(tag),
                    },
                    {
                      kind: "command",
                      id: "delete",
                      label: t`Delete tag…`,
                      destructive: true,
                      separatorBefore: true,
                      onSelect: () => setDeleteTarget(tag),
                    },
                  ]}
                />
              }
            />
          ))}
        </ul>
      )}

      {creating && (
        <TagNameDialog
          title={t`New tag`}
          submitLabel={t`Add tag`}
          submitting={createTag.isPending}
          failed={createTag.isError}
          onClose={() => setCreating(false)}
          onSubmit={(name) => createTag.mutateAsync(name)}
        />
      )}

      {mergeSource && (
        <MergeTagDialog
          source={mergeSource}
          candidates={tags.filter((t) => t.id !== mergeSource.id)}
          submitting={mergeTags.isPending}
          failed={mergeTags.isError}
          error={mergeTags.error}
          onClose={() => setMergeSource(undefined)}
          onSubmit={(targetId) =>
            mergeTags.mutateAsync({ source: mergeSource.id, target: targetId })
          }
        />
      )}

      {deleteTarget && (
        <AppConfirmDialog
          open
          onOpenChange={(open) => !open && setDeleteTarget(undefined)}
          title={t`Delete #${deleteTarget.name}?`}
          description={
            deleteTarget.usage_count > 0
              ? plural(deleteTarget.usage_count, {
                  one: `This removes ${hashtag(deleteTarget.name)} from ${formatNumber(deleteTarget.usage_count)} moment. It can’t be undone.`,
                  other: `This removes ${hashtag(deleteTarget.name)} from ${formatNumber(deleteTarget.usage_count)} moments. It can’t be undone.`,
                })
              : t`This tag is on no moments. It can’t be undone.`
          }
          confirmLabel={removeTag.isPending ? t`Deleting…` : t`Delete tag`}
          destructive
          pending={removeTag.isPending}
          onConfirm={() => removeTag.mutate(deleteTarget.id)}
        >
          {removeTag.isError && (
            <p className="jv-library__alert" role="alert">
              <Trans>The tag could not be deleted. Try again.</Trans>
            </p>
          )}
        </AppConfirmDialog>
      )}

      {cleanupOpen && (
        <AppConfirmDialog
          open
          onOpenChange={(open) => !open && setCleanupOpen(false)}
          title={t`Clean up unused tags?`}
          description={plural(unusedCount, {
            one: `This permanently deletes ${formatNumber(unusedCount)} tag that is on no moments.`,
            other: `This permanently deletes ${formatNumber(unusedCount)} tags that are on no moments.`,
          })}
          confirmLabel={
            cleanup.isPending
              ? t`Deleting…`
              : t`Delete ${formatNumber(unusedCount)}`
          }
          destructive
          pending={cleanup.isPending}
          onConfirm={() => cleanup.mutate()}
        >
          {cleanup.isError && (
            <p className="jv-library__alert" role="alert">
              <Trans>The tags could not be cleaned up. Try again.</Trans>
            </p>
          )}
        </AppConfirmDialog>
      )}
    </LibraryWorkspace>
  );
}

function TagInsights({
  total,
  used,
  unused,
  avg,
  plus,
  analytics,
  analyticsLocked,
}: {
  total: number;
  used: number;
  unused: number;
  avg: number;
  plus: ReturnType<typeof usePlusCapability>;
  analytics?: {
    tag_distribution: Record<string, number>;
    usage_over_time: Record<string, number>;
  };
  analyticsLocked: boolean;
}) {
  const { t } = useLingui();
  const months = analytics ? Object.keys(analytics.usage_over_time).sort() : [];
  const series = months.map((m) => analytics?.usage_over_time[m] ?? 0);

  return (
    <section className="jv-tag-insights" aria-label={t`Tag insights`}>
      <StatTiles
        items={[
          { label: t`Total`, value: formatNumber(total) },
          { label: t`In use`, value: formatNumber(used) },
          { label: t`Unused`, value: formatNumber(unused) },
          {
            label: t`Avg / tag`,
            value: new Intl.NumberFormat(formatLocale(), {
              minimumFractionDigits: 1,
              maximumFractionDigits: 1,
            }).format(avg),
          },
        ]}
      />

      {plus.isSupporter && analytics && (
        <div className="jv-tag-insights__plus">
          {series.length > 1 && (
            <Sparkline
              points={series}
              labels={months}
              ariaLabel={t`Tag usage over time`}
            />
          )}
          <DistributionBars
            ariaLabel={t`Tag usage distribution`}
            data={Object.entries(analytics.tag_distribution).map(
              ([label, value]) => ({ label, value }),
            )}
          />
        </div>
      )}

      {plus.isSupporter && analyticsLocked && (
        <p className="jv-tag-insights__note jv-caption">
          <Trans>Detailed tag analytics is currently unavailable.</Trans>
        </p>
      )}

      {!plus.isSupporter && plus.available && plus.canOffer && (
        <p className="jv-tag-insights__note jv-caption">
          <Sparkles aria-hidden="true" size={13} />{" "}
          <Trans>
            Usage trends and distribution are part of{" "}
            <a href={plus.upgradeUrl} target="_blank" rel="noreferrer">
              Journiv Plus
            </a>
            .
          </Trans>
        </p>
      )}
    </section>
  );
}

function TagsSkeleton() {
  const { t } = useLingui();
  return (
    <ul
      className="jv-lib-section__grid"
      role="status"
      aria-label={t`Loading tags`}
    >
      {["a", "b", "c", "d", "e", "f"].map((k) => (
        <li className="jv-lib-row" key={k}>
          <Skeleton height="0.95rem" width="1rem" />
          <span className="jv-lib-row__text">
            <Skeleton height="0.9rem" width="55%" />
            <Skeleton height="0.75rem" width="40%" />
          </span>
        </li>
      ))}
    </ul>
  );
}

function TagNameDialog({
  title,
  submitLabel,
  initial = "",
  submitting,
  failed,
  onClose,
  onSubmit,
}: {
  title: string;
  submitLabel: string;
  initial?: string;
  submitting: boolean;
  failed: boolean;
  onClose: () => void;
  onSubmit: (name: string) => Promise<unknown>;
}) {
  const { t } = useLingui();
  const inputId = useId();
  const formId = useId();
  const autoFocus = useOverlayAutoFocus();
  const [name, setName] = useState(initial);
  const trimmed = name.trim().toLowerCase();
  const dirty = trimmed.length > 0 && trimmed !== initial;

  return (
    <AppAdaptiveDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={title}
      description={t`Tag names are lowercase and unique.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="default"
            disabled={!dirty || submitting}
          >
            {submitting ? t`Saving…` : submitLabel}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="jv-library-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!dirty || submitting) return;
          try {
            await onSubmit(trimmed);
          } catch {
            // Mutation state owns the message; the typed value stays.
          }
        }}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor={inputId}>
              <Trans>Tag name</Trans>
            </FieldLabel>
            <Input
              id={inputId}
              value={name}
              maxLength={100}
              autoFocus={autoFocus}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
        </FieldGroup>
        {failed && (
          <p className="jv-library__alert" role="alert">
            <Trans>The tag could not be saved. Your text is still here.</Trans>
          </p>
        )}
      </form>
    </AppAdaptiveDialog>
  );
}

function MergeTagDialog({
  source,
  candidates,
  submitting,
  failed,
  error,
  onClose,
  onSubmit,
}: {
  source: TagResponse;
  candidates: TagResponse[];
  submitting: boolean;
  failed: boolean;
  error: unknown;
  onClose: () => void;
  onSubmit: (targetId: string) => Promise<unknown>;
}) {
  const { t } = useLingui();
  const [filter, setFilter] = useState("");
  const [target, setTarget] = useState<string>();
  const normalized = filter.trim().toLowerCase();
  const shown = normalized
    ? candidates.filter((t) => t.name.includes(normalized))
    : candidates;
  const targetTag = candidates.find((t) => t.id === target);
  const message =
    failed && error instanceof ApiError && error.status === 400
      ? t`These tags can’t be merged — they may differ only by case.`
      : failed
        ? t`The tags could not be merged. Try again.`
        : undefined;

  return (
    <AppAdaptiveDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t`Merge #${source.name} into…`}
      description={
        targetTag
          ? plural(source.usage_count, {
              one: `${hashtag(source.name)} and its ${formatNumber(source.usage_count)} moment move into ${hashtag(targetTag.name)}. ${hashtag(source.name)} is deleted.`,
              other: `${hashtag(source.name)} and its ${formatNumber(source.usage_count)} moments move into ${hashtag(targetTag.name)}. ${hashtag(source.name)} is deleted.`,
            })
          : t`Pick the tag to keep. Every moment on this tag moves to it.`
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            variant="default"
            disabled={!target || submitting}
            onClick={async () => {
              if (!target) return;
              try {
                await onSubmit(target);
              } catch {
                // Mutation state owns the message; the selection stays.
              }
            }}
          >
            {submitting ? t`Merging…` : t`Merge tags`}
          </Button>
        </>
      }
    >
      <div className="jv-tag-merge">
        <SearchInput
          label={t`Filter tags`}
          placeholder={t`Filter tags…`}
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          onClear={() => setFilter("")}
        />
        {shown.length === 0 ? (
          <p className="jv-tag-merge__empty jv-caption">
            <Trans>No other tags match.</Trans>
          </p>
        ) : (
          // An exclusive choice over a real list: the registry `RadioGroup`,
          // not a bare native radio (docs/architecture/frontend.md, composition table).
          <RadioGroup
            className="jv-tag-merge__list"
            name="merge-target"
            value={target ?? ""}
            onValueChange={(next) => setTarget(String(next))}
          >
            {shown.map((tag) => (
              <FieldLabel
                key={tag.id}
                htmlFor={`merge-${tag.id}`}
                className="jv-tag-merge__option"
              >
                <RadioGroupItem id={`merge-${tag.id}`} value={tag.id} />
                <span className="jv-tag-merge__name jv-truncate">
                  #{tag.name}
                </span>
                <span className="jv-caption">
                  {momentCount(tag.usage_count)}
                </span>
              </FieldLabel>
            ))}
          </RadioGroup>
        )}
        {message && (
          <p className="jv-library__alert" role="alert">
            {message}
          </p>
        )}
      </div>
    </AppAdaptiveDialog>
  );
}

export { MergeTagDialog, TagNameDialog };
