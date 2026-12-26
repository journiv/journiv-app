export type MomentFilters = {
  journal_id?: string;
  /** Entity scope — at most one is set at a time (docs/features/library.md "View
   *  moments"). Each resolves to the matching `GET /moments` filter: a single
   *  id passed as the backend's repeatable list param, or `goal_id` directly. */
  person_id?: string;
  tag_id?: string;
  activity_id?: string;
  mood_id?: string;
  goal_id?: string;
  search?: string;
  /** ISO `YYYY-MM-DD`. Used by the calendar's selected-day panel. */
  start_date?: string;
  end_date?: string;
  /** Only moments whose entry is starred as a favorite. */
  favorites_only?: boolean;
};

/** The journal / entity scope of a moment view. `GET /moments`,
 *  `GET /moments/calendar` and `GET /media` take the same scope params, so the
 *  list, calendar and media views of one scope always show the same moments. */
export type ScopeFilters = Pick<
  MomentFilters,
  "journal_id" | "person_id" | "tag_id" | "activity_id" | "mood_id" | "goal_id"
>;

function normalizeScopeFilters(filters: ScopeFilters) {
  return {
    ...(filters.journal_id ? { journal_id: filters.journal_id } : {}),
    ...(filters.person_id ? { person_ids: [filters.person_id] } : {}),
    ...(filters.tag_id ? { tag_ids: [filters.tag_id] } : {}),
    ...(filters.activity_id ? { activity_ids: [filters.activity_id] } : {}),
    ...(filters.mood_id ? { mood_ids: [filters.mood_id] } : {}),
    ...(filters.goal_id ? { goal_id: filters.goal_id } : {}),
  };
}

export function normalizeMomentFilters(filters: MomentFilters) {
  return {
    ...normalizeScopeFilters(filters),
    ...(filters.search?.trim() ? { search: filters.search.trim() } : {}),
    ...(filters.start_date ? { start_date: filters.start_date } : {}),
    ...(filters.end_date ? { end_date: filters.end_date } : {}),
    ...(filters.favorites_only ? { favorites_only: true } : {}),
  };
}

type NormalizedMomentFilters = ReturnType<typeof normalizeMomentFilters>;

/** Whether two normalized `momentsQuery` filter sets describe the same
 *  scope — used to decide whether `momentsQuery`'s `placeholderData` may keep
 *  showing the previous page while a new one loads, or must fall back to the
 *  skeleton because the subject itself changed (DESIGN.md "Navigation
 *  loading").
 *
 *  Scope identity is *everything except* `search`: two filter sets that agree
 *  on the rest describe one subject being refined by a search term, while any
 *  other difference is a genuine subject change. Deliberately expressed by
 *  removing `search` rather than by listing the scope fields — a hand-kept
 *  list silently treats a filter added later as "same scope", which is the
 *  one way this helper can be wrong. Both sides come from
 *  `normalizeMomentFilters`, whose spread order is fixed, so the remaining
 *  keys serialize in the same order for the same subject. */
export function sameMomentScope(
  a: NormalizedMomentFilters | undefined,
  b: NormalizedMomentFilters | undefined,
): boolean {
  if (!a || !b) return false;
  const { search: _aSearch, ...aScope } = a;
  const { search: _bSearch, ...bScope } = b;
  return JSON.stringify(aScope) === JSON.stringify(bScope);
}

export type CalendarFilters = ScopeFilters & {
  start: string;
  end: string;
};
export type MediaFilters = ScopeFilters & {
  media_type?: "image" | "video" | "audio";
};

/** Atlas (Map / Places) — a Journiv Plus surface. The same journal + date
 *  filters scope the map points, the places aggregation and every place-detail
 *  page (docs/features/atlas.md). */
export type AtlasFilters = {
  journal_id?: string;
  /** ISO `YYYY-MM-DD`. */
  start_date?: string;
  end_date?: string;
};

export function normalizeAtlasFilters(filters: AtlasFilters) {
  return {
    ...(filters.journal_id ? { journal_id: filters.journal_id } : {}),
    ...(filters.start_date ? { start_date: filters.start_date } : {}),
    ...(filters.end_date ? { end_date: filters.end_date } : {}),
  };
}

export function normalizeCalendarFilters(filters: CalendarFilters) {
  return {
    ...normalizeScopeFilters(filters),
    start_date: filters.start,
    end_date: filters.end,
  };
}

export function normalizeMediaFilters(filters: MediaFilters) {
  return {
    ...normalizeScopeFilters(filters),
    ...(filters.media_type ? { media_type: filters.media_type } : {}),
  };
}

export const queryKeys = {
  me: ["current-user"] as const,
  /** Preferences behind `/users/me/settings` — timezone, and the future
   *  Appearance / Journaling controls. Settings → Profile owns the timezone
   *  slice today; later pages read the same key. */
  userSettings: ["user-settings"] as const,
  /** Instance capability flags (`oidc_enabled`, `oidc_only`, …). Server
   *  configuration, cached hard. */
  instanceConfig: ["instance-config"] as const,
  adminUsers: ["admin", "users"] as const,
  journals: ["journals"] as const,
  /** Invitations and ownership offers addressed to me (docs/features/sharing.md). */
  invitations: ["invitations"] as const,
  /** Sharing state of one journal. Nested under `["journal-sharing", id]` so
   *  every sharing change drops members and activity together. */
  journalSharing: (id: string) => ["journal-sharing", id] as const,
  journalMembers: (id: string) => ["journal-sharing", id, "members"] as const,
  /** Journiv Plus activity log. */
  journalActivity: (id: string) => ["journal-sharing", id, "activity"] as const,
  journalDeletionImpact: (id: string) =>
    ["journal-sharing", id, "deletion-impact"] as const,
  accountDeletionImpact: ["account-deletion-impact"] as const,
  /** People search for the "Add people" picker, keyed by the trimmed term. */
  peopleSearch: (q: string) => ["people-search", q] as const,
  moods: ["moods"] as const,
  moodGroups: ["mood-groups"] as const,
  people: ["people"] as const,
  personGroups: ["people-groups"] as const,
  tags: ["tags"] as const,
  activities: ["activities"] as const,
  activityGroups: ["activity-groups"] as const,
  goals: ["goals"] as const,
  goalCategories: ["goal-categories"] as const,
  /** Per-goal completion history. Nested under `["goals", id]` so invalidating
   *  goals by prefix also drops a goal's logs — a completion toggle changes
   *  both. Do not flatten to a sibling key. */
  goalLogs: (id: string) => ["goals", id, "logs"] as const,
  versionInfo: ["instance", "version"] as const,
  versionCheckEnabled: ["instance", "version", "enabled"] as const,
  licenseInfo: ["instance", "license"] as const,
  integrationStatus: (provider: string) =>
    ["integrations", provider, "status"] as const,
  /** The connected Immich library, browsed page by page in the editor picker.
   *  Not nested under `integrationStatus` — disconnect/reconnect invalidates
   *  both explicitly. */
  immichAssets: ["integrations", "immich", "assets"] as const,
  /** One Immich → Moment import job, polled until it settles. */
  immichImportJob: (id: string) =>
    ["integrations", "immich", "import-job", id] as const,
  /** A page-search of the connected Immich instance's detected people, keyed by
   *  the (trimmed) search term so each term is its own infinite query. */
  immichPeople: (search: string) =>
    ["integrations", "immich", "people", search] as const,
  /** People Immich's face index suggests for one moment. Nested under
   *  `["moment", id]` so a moment invalidation drops it too — same rule as
   *  `momentMedia`. Do not flatten to a sibling key. */
  immichPeopleSuggestions: (momentId: string) =>
    ["moment", momentId, "immich-people-suggestions"] as const,
  exportJob: (id: string) => ["export", id] as const,
  exportDownload: (id: string) => ["export", id, "signed"] as const,
  /** Recent export jobs — the "Recent exports" history table. Sibling of the
   *  per-job key so a create/delete invalidates the list without touching a
   *  single job that is still polling. */
  exportJobs: ["export", "list"] as const,
  importJob: (id: string) => ["import", id] as const,
  /** Recent import jobs — the "Recent imports" history table. */
  importJobs: ["import", "list"] as const,
  /** The caller's Markdown Sync target — at most one per user. */
  syncTargets: ["sync-targets"] as const,
  /** A target's live status: itself, its current run (if any), and its last
   *  run. Nested under the target id so a config change invalidates it. */
  syncStatus: (targetId: string) =>
    ["sync-targets", targetId, "status"] as const,
  /** A target's recent runs — the Activity section's history table. */
  syncRuns: (targetId: string) => ["sync-targets", targetId, "runs"] as const,
  tagSearch: (q: string) => ["tags", "search", q] as const,
  /** Aggregate tag analytics (Journiv Plus). */
  tagAnalytics: ["tags", "analytics"] as const,
  /** One tag's analytics over `days` (Journiv Plus). Nested under the tag so a
   *  rename/merge that invalidates `["tags"]` also drops it. */
  tagDetailAnalytics: (id: string, days: number) =>
    ["tags", id, "analytics", days] as const,
  /** Moments carrying one tag — the tag detail pane's preview list. */
  tagMoments: (id: string) => ["tags", id, "moments"] as const,
  /** Insights analytics. One prefix so an entry/mood mutation can drop the
   *  whole surface in a single `invalidateQueries`. */
  insights: ["insights"] as const,
  writingStreak: ["insights", "writing-streak"] as const,
  writingPatterns: (days: number) =>
    ["insights", "writing-patterns", days] as const,
  productivity: ["insights", "productivity"] as const,
  journalAnalytics: ["insights", "journals"] as const,
  moodStatistics: (start: string, end: string) =>
    ["insights", "mood", "statistics", start, end] as const,
  moodStreak: ["insights", "mood", "streak"] as const,
  mediaFormats: ["media-formats"] as const,
  /** Journaling prompts. One prefix so a future create/edit mutation (or the
   *  editor attaching a `prompt_id`) can drop the whole surface at once. */
  prompts: ["prompts"] as const,
  /** Offset pages for the system-prompt browser, scoped by all API filters. */
  promptLibrary: (filters: {
    category?: string;
    difficulty_level?: number;
    q?: string;
    min_minutes?: number;
    max_minutes?: number;
  }) => ["prompts", "library", filters] as const,
  /** Per-writer prompt completion analytics, mounted only on the Insights tab. */
  promptAnalytics: ["prompts", "analytics"] as const,
  /** Today's rotating prompt for the signed-in user (204 → none left today). */
  dailyPrompt: ["prompts", "daily"] as const,
  /** One prompt by id — the editor reads it to show the "written from" banner. */
  prompt: (id: string) => ["prompts", "item", id] as const,
  moments: (filters: MomentFilters) =>
    ["moments", normalizeMomentFilters(filters)] as const,
  /** What was written on `date` (`YYYY-MM-DD`) in earlier years. Nested under
   *  `["moments"]` so whatever changes an entry refreshes it too. */
  onThisDay: (date: string) => ["moments", "on-this-day", date] as const,
  allOnThisDay: ["moments", "on-this-day"] as const,
  /** Atlas map points and places. Nested under `["moments"]` so the editor's
   *  post-save `invalidateQueries(["moments"])` also refreshes a newly located
   *  Moment on the map. `allAtlas` drops just the Atlas surface. */
  atlasPoints: (filters: AtlasFilters) =>
    ["moments", "atlas", "points", normalizeAtlasFilters(filters)] as const,
  atlasPlaces: (filters: AtlasFilters) =>
    ["moments", "atlas", "places", normalizeAtlasFilters(filters)] as const,
  atlasPlaceDetail: (placeKey: string, filters: AtlasFilters) =>
    [
      "moments",
      "atlas",
      "place-detail",
      placeKey,
      normalizeAtlasFilters(filters),
    ] as const,
  allAtlas: ["moments", "atlas"] as const,
  momentCalendar: (filters: CalendarFilters) =>
    ["moment-calendar", normalizeCalendarFilters(filters)] as const,
  mediaLibrary: (filters: MediaFilters) =>
    ["media-library", normalizeMediaFilters(filters)] as const,
  moment: (id: string) => ["moment", id] as const,
  /**
   * Deliberately nested under `moment(id)`. Invalidating the Moment — which the
   * editor already does after a save — also invalidates its media by prefix
   * match, so media cannot go stale behind a fresh Moment. Do not flatten this
   * to a sibling key such as ["moment-media", id].
   */
  momentMedia: (id: string) => ["moment", id, "media"] as const,
  entry: (id: string) => ["entry", id] as const,
  /** Unfinished entries on the server (docs/features/drafts.md). */
  drafts: ["drafts"] as const,
  /** Unfinished writing in this browser's IndexedDB. Scoped by user so one
   *  account's writing is never served to another from the cache. */
  localDrafts: (userId: string) => ["local-drafts", userId] as const,
  localRecordings: (userId: string) => ["local-recordings", userId] as const,
  allMoments: ["moments"] as const,
  allMomentCalendars: ["moment-calendar"] as const,
  allMediaLibraries: ["media-library"] as const,
};
