import {
  infiniteQueryOptions,
  keepPreviousData,
  queryOptions,
} from "@tanstack/react-query";
import { api } from "../client/api";
import { retryTransient } from "../client/errors";
import {
  normalizeCalendarFilters,
  normalizeMediaFilters,
  normalizeMomentFilters,
  queryKeys,
  sameMomentScope,
  type AtlasFilters,
  type CalendarFilters,
  type MediaFilters,
  type MomentFilters,
} from "./keys";
import { isUploadBusy } from "../../lib/uploadStatus";

export const currentUserQuery = () =>
  queryOptions({
    queryKey: queryKeys.me,
    queryFn: () => api.me(),
    staleTime: 60_000,
    retry: false,
  });

export const userSettingsQuery = () =>
  queryOptions({
    queryKey: queryKeys.userSettings,
    queryFn: () => api.userSettings(),
    staleTime: 60_000,
    retry: false,
  });
export const instanceConfigQuery = () =>
  queryOptions({
    queryKey: queryKeys.instanceConfig,
    queryFn: () => api.instanceConfig(),
    staleTime: 3_600_000,
    retry: false,
  });
export const adminUsersQuery = () =>
  queryOptions({
    queryKey: queryKeys.adminUsers,
    queryFn: () => api.adminUsers(),
    staleTime: 30_000,
    retry: false,
  });

export const journalsQuery = () =>
  queryOptions({
    queryKey: queryKeys.journals,
    queryFn: () => api.journals(),
    staleTime: 60_000,
  });
/** Invitations change when someone else acts, so they refetch on focus and
 *  every few minutes; the shell badge reads the same query. */
export const invitationsQuery = () =>
  queryOptions({
    queryKey: queryKeys.invitations,
    queryFn: () => api.invitations(),
    staleTime: 30_000,
    refetchInterval: 300_000,
    retry: retryTransient,
  });
export const journalMembersQuery = (journalId: string) =>
  queryOptions({
    queryKey: queryKeys.journalMembers(journalId),
    queryFn: () => api.journalMembers(journalId),
    staleTime: 15_000,
    retry: retryTransient,
  });
export const journalActivityQuery = (journalId: string) =>
  infiniteQueryOptions({
    queryKey: queryKeys.journalActivity(journalId),
    queryFn: ({ pageParam }) =>
      api.journalActivity(journalId, pageParam || undefined),
    initialPageParam: "",
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    staleTime: 15_000,
    retry: retryTransient,
  });
export const journalDeletionImpactQuery = (journalId: string) =>
  queryOptions({
    queryKey: queryKeys.journalDeletionImpact(journalId),
    queryFn: () => api.journalDeletionImpact(journalId),
    staleTime: 0,
    retry: retryTransient,
  });
export const accountDeletionImpactQuery = () =>
  queryOptions({
    queryKey: queryKeys.accountDeletionImpact,
    queryFn: () => api.accountDeletionImpact(),
    staleTime: 0,
    retry: retryTransient,
  });
/** Server search needs at least two characters; shorter terms are disabled. */
export const peopleSearchQuery = (q: string) =>
  queryOptions({
    queryKey: queryKeys.peopleSearch(q.trim()),
    queryFn: () => api.searchPeople(q.trim()),
    enabled: q.trim().length >= 2,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    retry: retryTransient,
  });

export const moodsQuery = () =>
  queryOptions({
    queryKey: queryKeys.moods,
    queryFn: () => api.moods(),
    staleTime: 300_000,
  });
export const moodGroupsQuery = () =>
  queryOptions({
    queryKey: queryKeys.moodGroups,
    queryFn: () => api.moodGroups(),
    staleTime: 300_000,
  });
export const peopleQuery = () =>
  queryOptions({
    queryKey: queryKeys.people,
    queryFn: () => api.people(),
    staleTime: 300_000,
  });
export const personGroupsQuery = () =>
  queryOptions({
    queryKey: queryKeys.personGroups,
    queryFn: () => api.personGroups(),
    staleTime: 300_000,
  });
export const tagsQuery = () =>
  queryOptions({ queryKey: queryKeys.tags, queryFn: () => api.tags() });
export const activitiesQuery = () =>
  queryOptions({
    queryKey: queryKeys.activities,
    queryFn: () => api.activities(),
    staleTime: 300_000,
  });
export const activityGroupsQuery = () =>
  queryOptions({
    queryKey: queryKeys.activityGroups,
    queryFn: () => api.activityGroups(),
    staleTime: 300_000,
  });
export const goalsQuery = () =>
  queryOptions({
    queryKey: queryKeys.goals,
    queryFn: () => api.goals(),
    staleTime: 300_000,
  });
export const goalCategoriesQuery = () =>
  queryOptions({
    queryKey: queryKeys.goalCategories,
    queryFn: () => api.goalCategories(),
    staleTime: 300_000,
  });
/** One goal's completion history, newest period first. Fetched on demand when
 *  the history dialog opens; short stale window so a revisit reflects a recent
 *  toggle. */
export const goalLogsQuery = (goalId: string) =>
  queryOptions({
    queryKey: queryKeys.goalLogs(goalId),
    queryFn: () => api.goalLogs(goalId),
    staleTime: 60_000,
  });
export const versionInfoQuery = () =>
  queryOptions({
    queryKey: queryKeys.versionInfo,
    queryFn: () => api.versionInfo(),
    staleTime: 60_000,
    // Retry only genuine blips; a 403 (not an admin) is an answer, not a spinner.
    retry: retryTransient,
  });
export const versionCheckEnabledQuery = () =>
  queryOptions({
    queryKey: queryKeys.versionCheckEnabled,
    queryFn: () => api.versionCheckEnabled(),
    staleTime: 60_000,
    retry: retryTransient,
  });
export const licenseInfoQuery = () =>
  queryOptions({
    queryKey: queryKeys.licenseInfo,
    queryFn: () => api.licenseInfo(),
    staleTime: 60_000,
    // A 404 is the expected "no license registered" state and a 403/501 is a
    // capability answer — none should delay the registration form. A 5xx or a
    // dropped connection still gets the standard couple of retries.
    retry: retryTransient,
  });
export const integrationStatusQuery = () =>
  queryOptions({
    queryKey: queryKeys.integrationStatus("immich"),
    queryFn: () => api.integrationStatus(),
    retry: false,
  });
/**
 * The connected Immich library, one page at a time for the editor picker.
 * `retry: false` because a 400 (not connected) or 401 (stale key) is an answer
 * the picker renders a reconnect state from, not a transient failure to spin
 * on. `staleTime` sits well under the 24h thumbnail-URL TTL so reopening the
 * picker in a session reuses pages rather than refetching; `gcTime` keeps the
 * loaded pages and scroll position across a close/reopen.
 */
export type ImmichAssetDateRange = {
  taken_after?: string;
  taken_before?: string;
};

export const immichAssetsInfiniteQuery = (
  pageSize = 100,
  range?: ImmichAssetDateRange,
) => {
  const takenAfter = range?.taken_after;
  const takenBefore = range?.taken_before;
  const hasRange = Boolean(takenAfter || takenBefore);
  return infiniteQueryOptions({
    queryKey: hasRange
      ? ([
          ...queryKeys.immichAssets,
          pageSize,
          {
            ...(takenAfter ? { taken_after: takenAfter } : {}),
            ...(takenBefore ? { taken_before: takenBefore } : {}),
          },
        ] as const)
      : ([...queryKeys.immichAssets, pageSize] as const),
    queryFn: ({ pageParam }) =>
      api.immichAssets({
        page: pageParam,
        limit: pageSize,
        ...(takenAfter ? { taken_after: takenAfter } : {}),
        ...(takenBefore ? { taken_before: takenBefore } : {}),
      }),
    initialPageParam: 1,
    getNextPageParam: (lastPage) =>
      lastPage.has_more ? lastPage.page + 1 : undefined,
    staleTime: 5 * 60_000,
    gcTime: 30 * 60_000,
    retry: false,
  });
};
/**
 * The connected Immich instance's detected people, page by page, for the
 * Library → People import dialog. Keyed by the trimmed `search` term so typing
 * starts a fresh query rather than mutating the current one. `retry: false` for
 * the same reason as the asset query — a 400/401 is a reconnect answer, not a
 * blip.
 */
export const immichPeopleInfiniteQuery = (search: string, pageSize = 100) =>
  infiniteQueryOptions({
    queryKey: [...queryKeys.immichPeople(search.trim()), pageSize] as const,
    queryFn: ({ pageParam }) =>
      api.immichPeople({
        page: pageParam,
        limit: pageSize,
        ...(search.trim() ? { search: search.trim() } : {}),
      }),
    initialPageParam: 1,
    getNextPageParam: (lastPage) =>
      lastPage.has_more ? lastPage.page + 1 : undefined,
    staleTime: 60_000,
    retry: false,
  });
export const exportJobQuery = (id: string) =>
  queryOptions({
    queryKey: queryKeys.exportJob(id),
    queryFn: () => api.exportStatus(id),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === "pending" || status === "running" ? 1000 : false;
    },
  });
export const importJobQuery = (id: string) =>
  queryOptions({
    queryKey: queryKeys.importJob(id),
    queryFn: () => api.importStatus(id),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === "pending" || status === "running" ? 1000 : false;
    },
  });
/** Recent export jobs for the Settings → Export history. Polls every few
 *  seconds only while a listed job is still `pending`/`running`, so an
 *  export started here (or in another tab) keeps advancing without the
 *  per-job query, and settles to idle once nothing is active. */
export const exportJobsQuery = () =>
  infiniteQueryOptions({
    queryKey: queryKeys.exportJobs,
    queryFn: ({ pageParam }) => api.listExports({ ...(pageParam ?? {}) }),
    initialPageParam: undefined as
      | { cursor_created_at?: string; cursor_id?: string }
      | undefined,
    getNextPageParam: (page) =>
      page.next_cursor_created_at && page.next_cursor_id
        ? {
            cursor_created_at: page.next_cursor_created_at,
            cursor_id: page.next_cursor_id,
          }
        : undefined,
    staleTime: 15_000,
    refetchInterval: (query) =>
      query.state.data?.pages.some((page) =>
        page.items.some(
          (job) => job.status === "pending" || job.status === "running",
        ),
      )
        ? 3000
        : false,
  });
/** Recent import jobs for the Settings → Import history. Same polling rule as
 *  {@link exportJobsQuery}. */
export const importJobsQuery = () =>
  infiniteQueryOptions({
    queryKey: queryKeys.importJobs,
    queryFn: ({ pageParam }) => api.listImports({ ...(pageParam ?? {}) }),
    initialPageParam: undefined as
      | { cursor_created_at?: string; cursor_id?: string }
      | undefined,
    getNextPageParam: (page) =>
      page.next_cursor_created_at && page.next_cursor_id
        ? {
            cursor_created_at: page.next_cursor_created_at,
            cursor_id: page.next_cursor_id,
          }
        : undefined,
    staleTime: 15_000,
    refetchInterval: (query) =>
      query.state.data?.pages.some((page) =>
        page.items.some(
          (job) => job.status === "pending" || job.status === "running",
        ),
      )
        ? 3000
        : false,
  });
/** A fresh signed download URL for a completed export. Enable only once the job
 *  reports `completed`; the signature is short-lived, so it is not cached. */
export const exportDownloadQuery = (id: string) =>
  queryOptions({
    queryKey: queryKeys.exportDownload(id),
    queryFn: () => api.signExportUrl(id),
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
/** The caller's Markdown Sync target(s) — at most one. `retry: false`: a 404
 *  means the feature is unavailable on this instance, not a transient error. */
export const syncTargetsQuery = () =>
  queryOptions({
    queryKey: queryKeys.syncTargets,
    queryFn: () => api.syncTargets(),
    retry: false,
  });
/** A target's live status. Polls only while a run is actually in flight, the
 *  same rule as {@link exportJobQuery} — settled runs need no polling. */
export const syncStatusQuery = (targetId: string) =>
  queryOptions({
    queryKey: queryKeys.syncStatus(targetId),
    queryFn: () => api.syncStatus(targetId),
    refetchInterval: (query) => {
      const status = query.state.data?.current_run?.status;
      // Slowly while idle too, so a scheduled run shows up on an open page.
      return status === "pending" || status === "running" ? 1500 : 30_000;
    },
  });
/** Recent runs for the Activity section's history table. Same polling rule as
 *  {@link exportJobsQuery}: only while a listed run is still active. */
export const syncRunsQuery = (targetId: string) =>
  queryOptions({
    queryKey: queryKeys.syncRuns(targetId),
    queryFn: () => api.syncRuns(targetId),
    refetchInterval: (query) =>
      query.state.data?.items.some(
        (run) => run.status === "pending" || run.status === "running",
      )
        ? 3000
        : false,
  });
export const tagSearchQuery = (q: string) =>
  queryOptions({
    queryKey: queryKeys.tagSearch(q),
    queryFn: () => api.searchTags(q),
    staleTime: 60_000,
  });
/**
 * Aggregate tag analytics (Journiv Plus, Supporter+). `retry: false` because a
 * 403/503 is a capability answer, not a transient failure — the caller renders
 * a locked state from it, never a spinner loop.
 */
export const tagAnalyticsQuery = () =>
  queryOptions({
    queryKey: queryKeys.tagAnalytics,
    queryFn: () => api.tagAnalytics(),
    staleTime: 300_000,
    retry: false,
  });
/** One tag's analytics over `days` (Journiv Plus, Supporter+). */
export const tagDetailAnalyticsQuery = (tagId: string, days: number) =>
  queryOptions({
    queryKey: queryKeys.tagDetailAnalytics(tagId, days),
    queryFn: () => api.tagDetailAnalytics(tagId, days),
    staleTime: 300_000,
    retry: false,
  });
/** The tag detail pane's moments preview. Signed thumbnail URLs expire, so it
 *  is cached briefly, matching `momentMediaQuery`. */
export const tagMomentsQuery = (tagId: string) =>
  queryOptions({
    queryKey: queryKeys.tagMoments(tagId),
    queryFn: () => api.tagMoments(tagId),
    staleTime: 60_000,
  });

/**
 * Insights analytics (Insights feature). All six are free (not Plus-gated).
 * A short `staleTime` keeps a revisit after writing an entry roughly current
 * even before the mutation-side `queryKeys.insights` invalidation lands;
 * `retry: 1` because a transient failure here is a pane-level StatusView, not a
 * spinner loop.
 */
export const writingStreakQuery = () =>
  queryOptions({
    queryKey: queryKeys.writingStreak,
    queryFn: () => api.writingStreak(),
    staleTime: 60_000,
    retry: 1,
  });
export const writingPatternsQuery = (days: number) =>
  queryOptions({
    queryKey: queryKeys.writingPatterns(days),
    queryFn: () => api.writingPatterns(days),
    staleTime: 60_000,
    retry: 1,
  });
export const productivityQuery = () =>
  queryOptions({
    queryKey: queryKeys.productivity,
    queryFn: () => api.productivityMetrics(),
    staleTime: 60_000,
    retry: 1,
  });
export const journalAnalyticsQuery = () =>
  queryOptions({
    queryKey: queryKeys.journalAnalytics,
    queryFn: () => api.journalAnalytics(),
    staleTime: 60_000,
    retry: 1,
  });
export const moodStatisticsQuery = (start: string, end: string) =>
  queryOptions({
    queryKey: queryKeys.moodStatistics(start, end),
    queryFn: () => api.moodStatistics(start, end),
    staleTime: 60_000,
    retry: 1,
  });
export const moodStreakQuery = () =>
  queryOptions({
    queryKey: queryKeys.moodStreak,
    queryFn: () => api.moodStreak(),
    staleTime: 60_000,
    retry: 1,
  });
/**
 * Accepted media formats. Server configuration, so it is cached hard — the
 * picker must reflect the backend's limits, never its own guess.
 */
export const mediaFormatsQuery = () =>
  queryOptions({
    queryKey: queryKeys.mediaFormats,
    queryFn: () => api.mediaFormats(),
    staleTime: 3_600_000,
  });
export const DRAFTS_PAGE_SIZE = 50;
/**
 * Draft entries (docs/features/drafts.md). The endpoint reports no total, so a
 * full page is what says there may be another. Always refetched on arrival:
 * drafts come and go in the editor, and on other devices.
 */
export const draftsQuery = () =>
  infiniteQueryOptions({
    queryKey: queryKeys.drafts,
    queryFn: ({ pageParam }) =>
      api.drafts({ limit: DRAFTS_PAGE_SIZE, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (page, pages) =>
      page.length === DRAFTS_PAGE_SIZE
        ? pages.length * DRAFTS_PAGE_SIZE
        : undefined,
    staleTime: 0,
  });
export const momentQuery = (id: string) =>
  queryOptions({
    queryKey: queryKeys.moment(id),
    queryFn: () => api.moment(id),
  });

/**
 * Journaling prompts (Prompts feature, docs/features/prompts.md). Free — not
 * Plus-gated. The library uses the API's offset-page continuation; every
 * browse filter is part of both the request and cache key. The daily prompt
 * is per-day and per-user, so a short stale window is enough and a save that
 * answers it invalidates `queryKeys.prompts`. `retry: 1` — a transient failure
 * here is a pane-level StatusView, never a spinner loop.
 */
export const PROMPT_LIBRARY_PAGE_SIZE = 24;
export const promptLibraryQuery = (filters: {
  category?: string;
  difficulty_level?: number;
  q?: string;
  min_minutes?: number;
  max_minutes?: number;
}) =>
  infiniteQueryOptions({
    queryKey: queryKeys.promptLibrary(filters),
    queryFn: ({ pageParam }) =>
      api.prompts({
        ...filters,
        limit: PROMPT_LIBRARY_PAGE_SIZE,
        offset: pageParam,
      }),
    initialPageParam: 0,
    getNextPageParam: (page) => page.next_offset ?? undefined,
    // Keep the filter controls mounted while the next server-filtered page is
    // loading; otherwise each keystroke would replace the search input with a
    // skeleton before the writer can finish their query.
    placeholderData: keepPreviousData,
    staleTime: 300_000,
    retry: 1,
  });
export const dailyPromptQuery = () =>
  queryOptions({
    queryKey: queryKeys.dailyPrompt,
    queryFn: () => api.dailyPrompt(),
    staleTime: 60_000,
    retry: 1,
  });
/** Per-writer prompt completion analytics. Mounted only by the prompt Insights
 * tab, so opening Discover never makes an analytics request. */
export const promptAnalyticsQuery = () =>
  queryOptions({
    queryKey: queryKeys.promptAnalytics,
    queryFn: () => api.promptAnalytics(),
    staleTime: 60_000,
    retry: 1,
  });
export const promptQuery = (id: string) =>
  queryOptions({
    queryKey: queryKeys.prompt(id),
    queryFn: () => api.prompt(id),
    staleTime: 300_000,
    retry: 1,
  });
/**
 * Full media for one Moment. The Moment response carries thumbnails only, so
 * this is a second, deliberately separate query: it must never block the entry
 * text from rendering.
 */
export const momentMediaQuery = (id: string) =>
  queryOptions({
    queryKey: queryKeys.momentMedia(id),
    queryFn: () => api.momentMedia(id),
    // Upload returns before thumbnail/metadata processing finishes. Keep a
    // reader that is already showing Processing frames live until every item
    // reaches a terminal state; otherwise its viewer collection stays stale.
    refetchInterval: (query) =>
      query.state.data?.some((item) => isUploadBusy(item.upload_status))
        ? 1500
        : false,
    // Signed URLs expire. Keeping this short means an ordinary revisit
    // re-signs rather than rendering a dead URL.
    staleTime: 60_000,
  });
export const entryQuery = (id: string) =>
  queryOptions({ queryKey: queryKeys.entry(id), queryFn: () => api.entry(id) });
/**
 * What this person wrote on this day in earlier years. `today` names the day the
 * server goes by, which is the one in the timezone of their settings.
 */
export const onThisDayQuery = (today: string) =>
  queryOptions({
    queryKey: queryKeys.onThisDay(today),
    queryFn: async () => {
      const { items } = await api.memories({
        filter: "last_years",
        limit: 20,
      });
      // It is kept for reading offline, where signed links have long expired.
      return {
        items: items
          .filter((moment) => moment.entry)
          .map((moment) => ({ ...moment, media: [] })),
      };
    },
    staleTime: 10 * 60_000,
    retry: retryTransient,
  });
export const momentsQuery = (filters: MomentFilters) => {
  // `queryKeys.moments` normalises internally, so hand it the raw filters —
  // normalising twice would drop the entity-scope keys (`person_id` →
  // `person_ids`, which a second pass no longer recognises) and collapse every
  // scope onto the same cache key.
  const normalized = normalizeMomentFilters(filters);
  return infiniteQueryOptions({
    queryKey: queryKeys.moments(filters),
    queryFn: ({ pageParam }) =>
      api.moments({
        ...normalized,
        include_media: "thumbnails",
        include_drafts: false,
        include_empty: false,
        ...(pageParam ?? {}),
      }),
    initialPageParam: undefined as
      | { cursor_logged_at_utc?: string; cursor_id?: string }
      | undefined,
    getNextPageParam: (page) =>
      page.next_cursor_logged_at_utc && page.next_cursor_id
        ? {
            cursor_logged_at_utc: page.next_cursor_logged_at_utc,
            cursor_id: page.next_cursor_id,
          }
        : undefined,
    // Keep the previous page visible while a search narrows within the same
    // scope; a scope-subject change (All moments -> a person, journal A ->
    // journal B) must show the skeleton instead, because the retained rows'
    // titles and row link targets would otherwise belong to the old scope
    // (DESIGN.md "Navigation loading" — "Retained content must stay
    // truthful"). The function form (not the bare `keepPreviousData`
    // sentinel) is what makes that conditional.
    placeholderData: (previousData, previousQuery) =>
      sameMomentScope(previousQuery?.queryKey[1], normalized)
        ? previousData
        : undefined,
  });
};
/**
 * Per-day summary for the calendar grid. Signed thumbnail URLs expire, so this
 * is cached briefly — an ordinary revisit re-signs rather than rendering a dead
 * URL, matching `momentMediaQuery`.
 */
export const momentCalendarQuery = (filters: CalendarFilters) =>
  queryOptions({
    queryKey: queryKeys.momentCalendar(filters),
    queryFn: () => api.momentCalendar(normalizeCalendarFilters(filters)),
    staleTime: 60_000,
  });
/** Flat, paginated media across every moment — the Media grid. */
export const mediaLibraryQuery = (filters: MediaFilters) =>
  infiniteQueryOptions({
    queryKey: queryKeys.mediaLibrary(filters),
    queryFn: ({ pageParam }) =>
      api.mediaLibrary({
        ...normalizeMediaFilters(filters),
        ...(pageParam ?? {}),
      }),
    initialPageParam: undefined as
      | { cursor_logged_at_utc?: string; cursor_id?: string }
      | undefined,
    getNextPageParam: (page) =>
      page.next_cursor_logged_at_utc && page.next_cursor_id
        ? {
            cursor_logged_at_utc: page.next_cursor_logged_at_utc,
            cursor_id: page.next_cursor_id,
          }
        : undefined,
    staleTime: 60_000,
  });

/**
 * Atlas (Map) — every located Moment for the active filter set, in one payload.
 * The map holds the whole set in memory and clusters it locally (MapLibre /
 * Supercluster); panning and zooming never refetch. Only a filter change (or an
 * editor save that invalidates `["moments"]`) triggers a new request. A 403 is
 * "no paid licence" — the caller renders the locked state, so `retryTransient`
 * (which does not retry 4xx) is correct. `docs/features/atlas.md`.
 */
export const atlasPointsQuery = (filters: AtlasFilters) =>
  queryOptions({
    queryKey: queryKeys.atlasPoints(filters),
    queryFn: () => api.atlasMap(filters),
    staleTime: 60_000,
    retry: retryTransient,
  });

/** Atlas → Places: named places and unnamed proximity buckets for the filter
 *  set. Same gating and retry semantics as `atlasPointsQuery`. */
export const atlasPlacesQuery = (filters: AtlasFilters) =>
  queryOptions({
    queryKey: queryKeys.atlasPlaces(filters),
    queryFn: () => api.atlasPlaces(filters),
    staleTime: 60_000,
    retry: retryTransient,
  });

/**
 * Atlas → one place opened up: the aggregate header plus a keyset-paginated,
 * newest-first list of its Moments. The `journal`/date filters MUST be the same
 * ones the Places list was built with — the server re-resolves the opaque key
 * against that filtered set. A 404 (`ValueError` server-side) means the key no
 * longer resolves; the caller shows a "place not found" state.
 */
export const atlasPlaceDetailInfiniteQuery = (
  placeKey: string,
  filters: AtlasFilters,
) =>
  infiniteQueryOptions({
    queryKey: queryKeys.atlasPlaceDetail(placeKey, filters),
    queryFn: ({ pageParam }) =>
      api.atlasPlaceDetail(placeKey, {
        ...(filters.journal_id ? { journal_id: filters.journal_id } : {}),
        ...(filters.start_date ? { start_date: filters.start_date } : {}),
        ...(filters.end_date ? { end_date: filters.end_date } : {}),
        ...(pageParam ?? {}),
      }),
    initialPageParam: undefined as
      | { cursor_logged_at_utc?: string; cursor_id?: string }
      | undefined,
    getNextPageParam: (page) =>
      page.next_cursor_logged_at_utc && page.next_cursor_id
        ? {
            cursor_logged_at_utc: page.next_cursor_logged_at_utc,
            cursor_id: page.next_cursor_id,
          }
        : undefined,
    staleTime: 60_000,
    retry: retryTransient,
  });
