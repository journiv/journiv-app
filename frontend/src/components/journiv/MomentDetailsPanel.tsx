import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LocateFixed, RotateCw, X } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useMemo, useState } from "react";
import { api } from "../../api/client/api";
import type {
  ActivityResponse,
  LocationResult,
  MomentMoodActivityInput,
  MomentResponse,
} from "../../api/generated/types.gen";
import { queryKeys } from "../../api/query/keys";
import {
  activitiesQuery,
  activityGroupsQuery,
  moodsQuery,
  peopleQuery,
  tagSearchQuery,
  userSettingsQuery,
} from "../../api/query/options";
import {
  coordinateLabel,
  geolocationErrorMessage,
  getCurrentPosition,
} from "../../lib/geolocation";
import {
  formatMomentWeather,
  formatWeatherSummary,
  normalizeTemperatureUnit,
  type TemperatureUnit,
} from "../../lib/weather";
import { lightTap } from "../../platform/haptics";
import { Button } from "../ui/button";
import { IconButton } from "../ui/icon-button";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toast";
import { EntityGlyph } from "./EntityGlyph";
import { locationLabel, moodColor } from "./MomentMeta";
import { StatusView } from "./StatusView";
import "./momentDetails.css";

/**
 * Editing for the metadata the reader shows via `MomentMeta` and `MomentChips`:
 * mood, activities, location, weather, people and tags.
 *
 * Two consumers (docs/architecture/frontend.md — a Journiv product component is
 * one shared by at least two features):
 *
 * - the editor toolbar's Insert group, as a single "Details" popover
 *   (`MomentDetailsPopover`, docs/features/editor.md);
 * - the Quick Log sheet, with mood surfaced on its own at the top and the rest
 *   inside an "Add details" disclosure (docs/features/quicklog.md).
 *
 * Every write needs a server `moment_id`. A brand-new capture has none until the
 * first real intent, so `ensureMomentId` creates the row on demand — the same
 * lazy-identity path media attachment uses. `onSaved(id)` lets the caller
 * refetch the moment so its header and chips update immediately.
 */
export type MomentDetailsSection =
  | "mood"
  | "activities"
  | "location"
  | "weather"
  | "people"
  | "tags";

const ALL_SECTIONS: readonly MomentDetailsSection[] = [
  "mood",
  "activities",
  "location",
  "weather",
  "people",
  "tags",
];

/** Context handed to the optional people-suggestions slot. */
export type PeopleSuggestionsContext = {
  momentId: string | undefined;
  selectedIds: Set<string>;
  busy: boolean;
  onAdd: (personId: string) => void;
  onAddAll: (personIds: string[]) => void;
};

export type MomentDetailsPanelProps = {
  /** Current values. Undefined until a moment exists. */
  moment: MomentResponse | undefined;
  /** Resolves the moment id, creating one if needed. Null when blocked. */
  ensureMomentId: () => Promise<string | null>;
  /** Called with the saved moment id so the caller can refetch it. */
  onSaved: (momentId: string) => void;
  /** Timestamp/zone of the moment, for time-accurate weather lookup. */
  loggedAtUtc: string;
  loggedTimezone: string;
  disabled?: boolean;
  /**
   * Which field groups to render, in this order. Defaults to all six. Quick
   * Log renders `["mood"]` at the top of the sheet and the remaining five in
   * its disclosure.
   */
  sections?: readonly MomentDetailsSection[];
  /**
   * Optional extra content above the people list — the editor passes its
   * "Suggested from Immich" strip here. Kept as a slot so this shared component
   * has no dependency on the editor's Immich feature code.
   */
  renderPeopleSuggestions?: (context: PeopleSuggestionsContext) => ReactNode;
  /** True when the moment holds Immich-origin media — retained for the editor's
   *  popover wrapper, which forwards it into `renderPeopleSuggestions`. */
  hasImmichMedia?: boolean;
};

export { formatWeatherSummary };

/** The `location_json` the backend stores — documented keys only, no coords derived. */
export function locationJson(result: LocationResult): Record<string, unknown> {
  return {
    name: result.name,
    locality: result.locality ?? null,
    admin_area: result.admin_area ?? null,
    country: result.country ?? null,
    latitude: result.latitude,
    longitude: result.longitude,
    timezone: result.timezone ?? null,
  };
}

type RunWithMoment = <T>(fn: (momentId: string) => Promise<T>) => Promise<T>;

/**
 * Fetches weather for a coordinate at the moment's own time and stores a
 * summary. Shared by the manual "Fetch" button and the "Use current location"
 * flow. Returns the service's message when weather lookup is switched off
 * server-side.
 */
async function fetchAndStoreWeather(
  runWithMoment: RunWithMoment,
  coords: { latitude: number; longitude: number },
  loggedAtUtc: string,
  loggedTimezone: string,
  temperatureUnit: TemperatureUnit,
): Promise<{ disabledMessage?: string; weatherError?: string }> {
  const response = await api.fetchWeather({
    latitude: coords.latitude,
    longitude: coords.longitude,
    entry_datetime_utc: loggedAtUtc,
    entry_timezone: loggedTimezone,
  });
  if (!("weather" in response)) return { disabledMessage: response.message };
  const summary = formatWeatherSummary(response.weather, temperatureUnit);
  await runWithMoment((id) =>
    api.updateMoment(id, {
      weather_summary: summary,
      weather_json: response.weather as unknown as Record<string, unknown>,
    }),
  );
  return {};
}

const NO_MOMENT = "no-moment";

function sectionError(
  isError: boolean,
  error: unknown,
  message: string,
): string | null {
  if (!isError) return null;
  // The page-level "Choose a Journal first" notice already covers this case.
  if (error instanceof Error && error.message === NO_MOMENT) return null;
  return message;
}

export function MomentDetailsPanel({
  moment,
  ensureMomentId,
  onSaved,
  loggedAtUtc,
  loggedTimezone,
  disabled = false,
  sections = ALL_SECTIONS,
  renderPeopleSuggestions,
}: MomentDetailsPanelProps) {
  const runWithMoment: RunWithMoment = useCallback(
    async (fn) => {
      const id = moment?.id ?? (await ensureMomentId());
      if (!id) throw new Error(NO_MOMENT);
      const result = await fn(id);
      onSaved(id);
      return result;
    },
    [moment?.id, ensureMomentId, onSaved],
  );

  return (
    <div className="jv-details">
      {sections.map((section) => {
        switch (section) {
          case "mood":
            return (
              <MoodSection
                key="mood"
                moment={moment}
                disabled={disabled}
                runWithMoment={runWithMoment}
              />
            );
          case "activities":
            return (
              <ActivitiesSection
                key="activities"
                moment={moment}
                disabled={disabled}
                runWithMoment={runWithMoment}
              />
            );
          case "location":
            return (
              <LocationSection
                key="location"
                moment={moment}
                disabled={disabled}
                loggedAtUtc={loggedAtUtc}
                loggedTimezone={loggedTimezone}
                runWithMoment={runWithMoment}
              />
            );
          case "weather":
            return (
              <WeatherSection
                key="weather"
                moment={moment}
                disabled={disabled}
                loggedAtUtc={loggedAtUtc}
                loggedTimezone={loggedTimezone}
                runWithMoment={runWithMoment}
              />
            );
          case "people":
            return (
              <PeopleSection
                key="people"
                moment={moment}
                disabled={disabled}
                runWithMoment={runWithMoment}
                renderSuggestions={renderPeopleSuggestions}
              />
            );
          case "tags":
            return (
              <TagsSection
                key="tags"
                moment={moment}
                disabled={disabled}
                runWithMoment={runWithMoment}
              />
            );
          default:
            return null;
        }
      })}
    </div>
  );
}

type SectionProps = {
  moment: MomentResponse | undefined;
  disabled: boolean;
  runWithMoment: RunWithMoment;
};

/* ---- mood ------------------------------------------------------------- */

function MoodSection({ moment, disabled, runWithMoment }: SectionProps) {
  const { t } = useLingui();
  const moods = useQuery(moodsQuery());
  const mutation = useMutation({
    mutationFn: (moodId: string | null) =>
      runWithMoment((id) => api.updateMoment(id, { primary_mood_id: moodId })),
    onMutate: lightTap,
  });
  const current = moment?.primary_mood_id ?? null;
  const busy = disabled || mutation.isPending;
  const error = sectionError(
    mutation.isError,
    mutation.error,
    t`Mood couldn't be saved. Try again.`,
  );

  return (
    <section className="jv-details__section">
      <p className="jv-label">
        <Trans>Mood</Trans>
      </p>
      {moods.isLoading && <Skeleton height="1.75rem" />}
      {moods.isError && (
        <StatusView
          role="alert"
          tone="danger"
          title={t`Moods didn't load`}
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => moods.refetch()}
            >
              <Trans>Try again</Trans>
            </Button>
          }
        />
      )}
      {moods.data?.length === 0 && (
        <StatusView
          title={t`No moods yet`}
          description={t`Moods are managed in the mobile app's settings.`}
        />
      )}
      {moods.data && moods.data.length > 0 && (
        <div className="jv-details__options">
          <button
            type="button"
            className="jv-details__option"
            aria-pressed={current === null}
            disabled={busy}
            onClick={() => mutation.mutate(null)}
          >
            <Trans>None</Trans>
          </button>
          {moods.data.map((mood) => (
            <button
              key={mood.id}
              type="button"
              className="jv-details__option"
              aria-pressed={current === mood.id}
              disabled={busy}
              onClick={() => mutation.mutate(mood.id)}
            >
              <span
                className="jv-mood-dot"
                aria-hidden="true"
                style={
                  {
                    "--mood-accent": moodColor(mood.color_value),
                  } as React.CSSProperties
                }
              />
              {mood.name}
            </button>
          ))}
        </div>
      )}
      {error && (
        <p className="jv-details__error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/* ---- activities --------------------------------------------------------- */

/**
 * Attaching an activity is what completes a Goal built on it: the backend
 * resolves goal logs for the moment's date as a side effect of this write
 * (`_resolve_goal_logs`, `GoalService.recalculate_for_activities`) and returns
 * the result in `completed_goals`. Goals stay fully owned by Library — this
 * section never writes a goal directly — but a save that newly completes one
 * is worth celebrating here, since that is where the writer's attention is.
 * The comparison is taken against the moment as it stood before this specific
 * write (captured synchronously in `mutationFn`, not read back later), so an
 * already-earned completion from a previous save is never re-announced.
 */
function ActivitiesSection({ moment, disabled, runWithMoment }: SectionProps) {
  const { t } = useLingui();
  const [filter, setFilter] = useState("");
  const queryClient = useQueryClient();
  const activities = useQuery(activitiesQuery());
  const activityGroups = useQuery(activityGroupsQuery());

  // `mood_activity` is a full-replace set that can also hold Daylio-import
  // mood pairings this UI never creates; toggling one activity must leave
  // every other row (including any mood_id it carries) exactly as it was.
  const currentLinks = moment?.mood_activity ?? [];
  const selected = useMemo(
    () =>
      new Set(
        currentLinks
          .map((link) => link.activity?.id)
          .filter((id): id is string => Boolean(id)),
      ),
    [currentLinks],
  );

  const mutation = useMutation({
    mutationFn: async (nextLinks: MomentMoodActivityInput[]) => {
      const previousGoalIds = new Set(
        (moment?.completed_goals ?? []).map((goal) => goal.goal_id),
      );
      const updated = await runWithMoment((id) =>
        api.updateMoment(id, { mood_activity: nextLinks }),
      );
      // `onSaved`'s refetch is fire-and-forget and may not resolve before this
      // mutation settles and re-enables the toggle buttons. Write the response
      // into the cache the `moment` prop reads from right away, so a fast
      // second toggle sees this write's `mood_activity`/`primary_mood_id`
      // instead of a stale closure.
      queryClient.setQueryData(queryKeys.moment(updated.id), updated);
      const newlyCompleted = (updated.completed_goals ?? []).filter(
        (goal) => !previousGoalIds.has(goal.goal_id),
      );
      return { newlyCompleted };
    },
    onSuccess: ({ newlyCompleted }) => {
      if (!newlyCompleted.length) return;
      toast.add({
        type: "success",
        description:
          newlyCompleted.length === 1
            ? t`Goal completed — ${newlyCompleted[0].title}`
            : t`${newlyCompleted.length} goals completed: ${newlyCompleted
                .map((goal) => goal.title)
                .join(", ")}`,
      });
    },
  });

  const busy = disabled || mutation.isPending;
  const error = sectionError(
    mutation.isError,
    mutation.error,
    t`Activities couldn't be saved. Try again.`,
  );

  const toggle = (activityId: string, checked: boolean) => {
    const primaryMoodId = moment?.primary_mood_id;
    // A mood-only row (no activity_id — a Daylio-import artifact, or a past
    // fold-in of the primary mood below) only ever represents "this moment's
    // mood"; once the moment's mood has moved on, keeping the old one around
    // is stale, not history worth preserving, so it's dropped rather than
    // carried forward. Rows that carry an activity always stay, whatever
    // mood_id they happen to pair with.
    const preserved = currentLinks
      .filter((link) => link.activity?.id !== activityId)
      .filter((link) => link.activity || link.mood?.id === primaryMoodId)
      .map((link) => ({
        mood_id: link.mood?.id ?? null,
        activity_id: link.activity?.id ?? null,
      }));
    const next: MomentMoodActivityInput[] = checked
      ? [...preserved, { activity_id: activityId }]
      : preserved;
    // The backend requires the moment's primary mood (set independently by
    // the Mood section above, never through this array) to appear among
    // these items whenever mood_activity is written at all — otherwise it
    // rejects the write. Fold it in as its own activity-less row rather than
    // attaching it to whichever activity happens to be toggled, so an
    // unrelated activity edit can never look like it changed the mood pairing.
    const hasPrimaryMood = next.some((item) => item.mood_id === primaryMoodId);
    mutation.mutate(
      primaryMoodId && !hasPrimaryMood
        ? [...next, { mood_id: primaryMoodId }]
        : next,
    );
  };

  const term = filter.trim().toLowerCase();
  const matches = (activity: ActivityResponse) =>
    !term || activity.name.toLowerCase().includes(term);
  const available = activities.data ?? [];
  const groupedActivities = (activityGroups.data ?? []).map((group) => ({
    id: group.id,
    name: group.name,
    activities: available
      .filter((activity) => activity.group_id === group.id && matches(activity))
      .sort(compareActivityPosition),
  }));
  const knownGroupIds = new Set(groupedActivities.map((group) => group.id));
  const unlistedActivities = available
    .filter(
      (activity) =>
        activity.group_id &&
        !knownGroupIds.has(activity.group_id) &&
        matches(activity),
    )
    .sort(
      (a, b) =>
        (a.group_id ?? "").localeCompare(b.group_id ?? "") ||
        compareActivityPosition(a, b),
    );
  const ungroupedActivities = available
    .filter((activity) => !activity.group_id && matches(activity))
    .sort(compareActivityPosition);
  const shownCount =
    groupedActivities.reduce(
      (count, group) => count + group.activities.length,
      0,
    ) +
    unlistedActivities.length +
    ungroupedActivities.length;

  return (
    <section className="jv-details__section">
      <p className="jv-label">
        <Trans>Activities</Trans>
      </p>
      {activities.isLoading && <Skeleton height="1.75rem" />}
      {activities.isError && (
        <StatusView
          role="alert"
          tone="danger"
          title={t`Activities didn't load`}
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => activities.refetch()}
            >
              <Trans>Try again</Trans>
            </Button>
          }
        />
      )}
      {activities.data?.length === 0 && (
        <StatusView
          title={t`No activities yet`}
          description={t`Add activities in Library to track them here.`}
        />
      )}
      {(activities.data?.length ?? 0) > 0 && (
        <>
          {activities.data && activities.data.length > 6 && (
            <Input
              aria-label={t`Filter activities`}
              placeholder={t`Filter activities`}
              value={filter}
              disabled={busy}
              onChange={(event) => setFilter(event.target.value)}
            />
          )}
          <div className="jv-details__options jv-details__options--activities">
            {groupedActivities.map(
              (group) =>
                group.activities.length > 0 && (
                  <fieldset
                    className="jv-details__activity-group"
                    key={group.id}
                  >
                    <legend className="jv-caption">{group.name}</legend>
                    {group.activities.map((activity) => (
                      <ActivityOption
                        key={activity.id}
                        activity={activity}
                        selected={selected.has(activity.id)}
                        disabled={busy}
                        onToggle={toggle}
                      />
                    ))}
                  </fieldset>
                ),
            )}
            {activityGroups.isPending && !activities.isLoading && (
              <div role="status" aria-label={t`Loading activity groups`}>
                <Skeleton height="1.75rem" />
              </div>
            )}
            {activityGroups.isError && (
              <StatusView
                role="alert"
                tone="danger"
                title={t`Activity groups didn't load`}
                action={
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => activityGroups.refetch()}
                  >
                    <Trans>Try again</Trans>
                  </Button>
                }
              />
            )}
            {unlistedActivities.length > 0 &&
              (activityGroups.data !== undefined || activityGroups.isError) && (
                <fieldset className="jv-details__activity-group">
                  <legend className="jv-caption">
                    {activityGroups.isError
                      ? t`Grouped activities`
                      : t`Other activities`}
                  </legend>
                  {unlistedActivities.map((activity) => (
                    <ActivityOption
                      key={activity.id}
                      activity={activity}
                      selected={selected.has(activity.id)}
                      disabled={busy}
                      onToggle={toggle}
                    />
                  ))}
                </fieldset>
              )}
            {ungroupedActivities.length > 0 && (
              <fieldset className="jv-details__activity-group">
                <legend className="jv-caption">
                  <Trans>Without a group</Trans>
                </legend>
                {ungroupedActivities.map((activity) => (
                  <ActivityOption
                    key={activity.id}
                    activity={activity}
                    selected={selected.has(activity.id)}
                    disabled={busy}
                    onToggle={toggle}
                  />
                ))}
              </fieldset>
            )}
            {shownCount === 0 && (
              <p className="jv-caption">
                <Trans>No activities matched “{filter.trim()}”.</Trans>
              </p>
            )}
          </div>
        </>
      )}
      {error && (
        <p className="jv-details__error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function compareActivityPosition(a: ActivityResponse, b: ActivityResponse) {
  return (a.position ?? 0) - (b.position ?? 0) || a.name.localeCompare(b.name);
}

function ActivityOption({
  activity,
  selected,
  disabled,
  onToggle,
}: {
  activity: ActivityResponse;
  selected: boolean;
  disabled: boolean;
  onToggle: (id: string, checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      className="jv-details__option"
      aria-pressed={selected}
      disabled={disabled}
      onClick={() => onToggle(activity.id, !selected)}
    >
      <EntityGlyph icon={activity.icon} color={activity.color} size={12} />
      {activity.name}
    </button>
  );
}

/* ---- location ------------------------------------------------------------ */

/** Carries a ready-to-show message for a failed "Use current location" step. */
class DetectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DetectError";
  }
}

function LocationSection({
  moment,
  disabled,
  loggedAtUtc,
  loggedTimezone,
  runWithMoment,
}: SectionProps & { loggedAtUtc: string; loggedTimezone: string }) {
  const { t } = useLingui();
  const settings = useQuery(userSettingsQuery());
  const temperatureUnit = normalizeTemperatureUnit(
    settings.data?.temperature_unit,
  );
  const [query, setQuery] = useState("");
  const search = useMutation({
    mutationFn: (value: string) => api.searchLocation(value),
  });
  const clearSearch = () => {
    setQuery("");
    search.reset();
  };
  const save = useMutation({
    mutationFn: (result: LocationResult | null) =>
      runWithMoment((id) =>
        api.updateMoment(id, {
          location_json: result ? locationJson(result) : null,
          latitude: result?.latitude ?? null,
          longitude: result?.longitude ?? null,
        }),
      ),
    // The chosen place is now the current location; a stale result list
    // sitting under the field would just be noise.
    onSuccess: clearSearch,
  });
  // Device geolocation → reverse geocode → save location → fill weather too.
  // The manual controls stay available for overriding any of it.
  const detect = useMutation({
    mutationFn: async () => {
      let coords: { latitude: number; longitude: number };
      try {
        coords = await getCurrentPosition();
      } catch (error) {
        throw new DetectError(geolocationErrorMessage(error));
      }
      let place: LocationResult;
      try {
        place = await api.reverseGeocode(coords.latitude, coords.longitude);
      } catch {
        // Reverse geocoding is best-effort; the coordinates are still useful.
        place = { name: coordinateLabel(coords), ...coords };
      }
      await runWithMoment((id) =>
        api.updateMoment(id, {
          location_json: locationJson(place),
          latitude: place.latitude,
          longitude: place.longitude,
        }),
      );
      try {
        return await fetchAndStoreWeather(
          runWithMoment,
          place,
          loggedAtUtc,
          loggedTimezone,
          temperatureUnit,
        );
      } catch {
        // The location write already succeeded. Keep that mutation successful
        // and report the independent weather failure accurately.
        return {
          weatherError: t`Location saved, but weather couldn't be fetched. Try again.`,
        };
      }
    },
    onSuccess: clearSearch,
  });

  const current = moment ? locationLabel(moment) : null;
  const busy = disabled || save.isPending || detect.isPending;
  const results = search.data?.results ?? [];
  const saveError = sectionError(
    save.isError,
    save.error,
    t`Location couldn't be saved. Try again.`,
  );
  const detectError = !detect.isError
    ? null
    : detect.error instanceof DetectError
      ? detect.error.message
      : sectionError(
          true,
          detect.error,
          t`Your location couldn't be saved. Try again.`,
        );

  return (
    <section className="jv-details__section">
      <p className="jv-label">
        <Trans>Location</Trans>
      </p>
      {current && (
        <p className="jv-details__current">
          <span className="jv-truncate">{current}</span>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => save.mutate(null)}
          >
            <Trans>Remove</Trans>
          </Button>
        </p>
      )}
      <Button
        size="sm"
        variant="secondary"
        disabled={busy}
        onClick={() => detect.mutate()}
      >
        <LocateFixed aria-hidden="true" size={15} />
        {detect.isPending ? t`Detecting…` : t`Use current location`}
      </Button>
      {detectError && (
        <p className="jv-details__error" role="alert">
          {detectError}
        </p>
      )}
      {detect.data?.disabledMessage && (
        <p className="jv-caption">
          <Trans>Location saved.</Trans> {detect.data.disabledMessage}
        </p>
      )}
      {detect.data?.weatherError && (
        <p className="jv-details__error" role="alert">
          {detect.data.weatherError}
        </p>
      )}
      <form
        className="jv-details__row"
        onSubmit={(event) => {
          event.preventDefault();
          if (query.trim()) search.mutate(query.trim());
        }}
      >
        <Input
          aria-label={t`Search for a place`}
          placeholder={t`Search for a place`}
          value={query}
          disabled={busy}
          onChange={(event) => setQuery(event.target.value)}
          autoCapitalize="none"
          autoCorrect="off"
        />
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          disabled={busy || search.isPending || !query.trim()}
        >
          {search.isPending ? t`Searching…` : t`Search`}
        </Button>
      </form>
      {search.isError && (
        <p className="jv-details__error" role="alert">
          <Trans>Couldn't search for that place. Try again.</Trans>
        </p>
      )}
      {search.isSuccess && results.length === 0 && (
        <p className="jv-caption">
          <Trans>No places matched “{query.trim()}”.</Trans>
        </p>
      )}
      {results.length > 0 && (
        <div className="jv-details__results">
          {results.map((result) => (
            <button
              key={`${result.name}:${result.latitude},${result.longitude}`}
              type="button"
              className="jv-details__result"
              disabled={busy}
              onClick={() => save.mutate(result)}
            >
              {result.name}
            </button>
          ))}
        </div>
      )}
      {saveError && (
        <p className="jv-details__error" role="alert">
          {saveError}
        </p>
      )}
    </section>
  );
}

/* ---- weather ----------------------------------------------------------- */

function WeatherSection({
  moment,
  disabled,
  loggedAtUtc,
  loggedTimezone,
  runWithMoment,
}: SectionProps & { loggedAtUtc: string; loggedTimezone: string }) {
  const { t } = useLingui();
  const settings = useQuery(userSettingsQuery());
  const temperatureUnit = normalizeTemperatureUnit(
    settings.data?.temperature_unit,
  );
  const [manual, setManual] = useState("");
  const [disabledMessage, setDisabledMessage] = useState<string | null>(null);
  const hasCoords =
    typeof moment?.latitude === "number" &&
    typeof moment?.longitude === "number";

  const fetchWeather = useMutation({
    mutationFn: async () => {
      setDisabledMessage(null);
      const { disabledMessage: off } = await fetchAndStoreWeather(
        runWithMoment,
        {
          latitude: moment?.latitude as number,
          longitude: moment?.longitude as number,
        },
        loggedAtUtc,
        loggedTimezone,
        temperatureUnit,
      );
      if (off) setDisabledMessage(off);
    },
  });
  const saveManual = useMutation({
    mutationFn: (value: string) =>
      runWithMoment((id) =>
        api.updateMoment(id, {
          weather_summary: value || null,
          weather_json: null,
        }),
      ),
    onSuccess: () => setManual(""),
  });

  const current = moment ? formatMomentWeather(moment, temperatureUnit) : null;
  const busy = disabled || fetchWeather.isPending || saveManual.isPending;
  const fetchError = sectionError(
    fetchWeather.isError,
    fetchWeather.error,
    t`Weather couldn't be fetched. Try again.`,
  );
  const manualError = sectionError(
    saveManual.isError,
    saveManual.error,
    t`Weather couldn't be saved. Try again.`,
  );

  return (
    <section className="jv-details__section">
      <p className="jv-label">
        <Trans>Weather</Trans>
      </p>
      {current && (
        <p className="jv-details__current">
          <span className="jv-truncate">{current}</span>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => saveManual.mutate("")}
          >
            <Trans>Remove</Trans>
          </Button>
        </p>
      )}
      {hasCoords ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => fetchWeather.mutate()}
        >
          {fetchWeather.isPending ? t`Fetching…` : t`Fetch for this location`}
        </Button>
      ) : (
        <p className="jv-caption">
          <Trans>Add a location to fetch weather automatically.</Trans>
        </p>
      )}
      <form
        className="jv-details__row"
        onSubmit={(event) => {
          event.preventDefault();
          if (manual.trim()) {
            saveManual.mutate(manual.trim());
          }
        }}
      >
        <Input
          aria-label={t`Weather summary`}
          placeholder={
            temperatureUnit === "fahrenheit"
              ? t`Or type it, e.g. Clear 57°F`
              : t`Or type it, e.g. Clear 14°C`
          }
          value={manual}
          disabled={busy}
          onChange={(event) => setManual(event.target.value)}
        />
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          disabled={busy || !manual.trim()}
        >
          <Trans>Save</Trans>
        </Button>
      </form>
      {disabledMessage && <p className="jv-caption">{disabledMessage}</p>}
      {fetchError && (
        <p className="jv-details__error" role="alert">
          {fetchError}
        </p>
      )}
      {manualError && (
        <p className="jv-details__error" role="alert">
          {manualError}
        </p>
      )}
    </section>
  );
}

/* ---- people ---------------------------------------------------------- */

function PeopleSection({
  moment,
  disabled,
  runWithMoment,
  renderSuggestions,
}: SectionProps & {
  renderSuggestions?: (context: PeopleSuggestionsContext) => ReactNode;
}) {
  const { t } = useLingui();
  const [filter, setFilter] = useState("");
  const queryClient = useQueryClient();
  const people = useQuery(peopleQuery());
  const mutation = useMutation({
    mutationFn: (personIds: string[]) =>
      runWithMoment((id) => api.setMomentPeople(id, personIds)),
    onSuccess: () => {
      // A person the writer just added is no longer a "suggestion" — let the
      // server recompute the strip.
      if (moment?.id) {
        queryClient.invalidateQueries({
          queryKey: queryKeys.immichPeopleSuggestions(moment.id),
        });
      }
    },
  });
  const selected = useMemo(
    () => new Set((moment?.people ?? []).map((person) => person.id)),
    [moment?.people],
  );
  const busy = disabled || mutation.isPending;
  const error = sectionError(
    mutation.isError,
    mutation.error,
    t`People couldn't be saved. Try again.`,
  );

  const active = (people.data ?? []).filter((person) => !person.archived_at);
  const term = filter.trim().toLowerCase();
  const shown = term
    ? active.filter((person) =>
        `${person.name} ${person.nickname ?? ""}`.toLowerCase().includes(term),
      )
    : active;

  const toggle = (personId: string, checked: boolean) => {
    const next = checked
      ? [...selected, personId]
      : [...selected].filter((id) => id !== personId);
    mutation.mutate(next);
  };

  return (
    <section className="jv-details__section">
      <p className="jv-label">
        <Trans>People</Trans>
      </p>
      {renderSuggestions?.({
        momentId: moment?.id,
        selectedIds: selected,
        busy,
        onAdd: (personId) => mutation.mutate([...selected, personId]),
        onAddAll: (personIds) =>
          mutation.mutate([...new Set([...selected, ...personIds])]),
      })}
      {people.isLoading && <Skeleton height="1.75rem" />}
      {people.isError && (
        <StatusView
          role="alert"
          tone="danger"
          title={t`People didn't load`}
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => people.refetch()}
            >
              <Trans>Try again</Trans>
            </Button>
          }
        />
      )}
      {people.data?.length === 0 && (
        <StatusView
          title={t`No people yet`}
          description={t`Add people in the mobile app to tag them here.`}
        />
      )}
      {active.length > 0 && (
        <>
          <Input
            aria-label={t`Filter people`}
            placeholder={t`Filter people`}
            value={filter}
            disabled={busy}
            onChange={(event) => setFilter(event.target.value)}
          />
          <div className="jv-details__people">
            {shown.map((person) => (
              <label key={person.id} className="jv-details__person">
                <input
                  type="checkbox"
                  checked={selected.has(person.id)}
                  disabled={busy}
                  onChange={(event) => toggle(person.id, event.target.checked)}
                />
                <span className="jv-truncate">{person.name}</span>
              </label>
            ))}
            {shown.length === 0 && (
              <p className="jv-caption">
                <Trans>No people matched “{filter.trim()}”.</Trans>
              </p>
            )}
          </div>
        </>
      )}
      {error && (
        <p className="jv-details__error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/* ---- tags ---------------------------------------------------------------- */

function TagsSection({ moment, disabled, runWithMoment }: SectionProps) {
  const { t } = useLingui();
  const [value, setValue] = useState("");
  const add = useMutation({
    mutationFn: (names: string[]) =>
      runWithMoment((id) => api.addMomentTags(id, names)),
    onSuccess: () => setValue(""),
  });
  const remove = useMutation({
    mutationFn: (tagId: string) =>
      runWithMoment((id) => api.removeMomentTag(id, tagId)),
  });
  const current = moment?.tags ?? [];
  const currentNames = new Set(current.map((tag) => tag.name.toLowerCase()));
  const busy = disabled || add.isPending || remove.isPending;

  const term = value.trim();
  const suggestions = useQuery({
    ...tagSearchQuery(term),
    enabled: term.length >= 1,
  });
  const suggested = (suggestions.data ?? [])
    .filter((tag) => !currentNames.has(tag.name.toLowerCase()))
    .slice(0, 6);

  const commit = (raw: string) => {
    const names = raw
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name && !currentNames.has(name.toLowerCase()));
    if (names.length) add.mutate([...new Set(names)]);
  };

  const addError = sectionError(
    add.isError,
    add.error,
    t`Tag couldn't be added. Try again.`,
  );
  const removeError = sectionError(
    remove.isError,
    remove.error,
    t`Tag couldn't be removed. Try again.`,
  );

  return (
    <section className="jv-details__section">
      <p className="jv-label">
        <Trans>Tags</Trans>
      </p>
      {current.length > 0 && (
        <div className="jv-details__tags">
          {current.map((tag) => (
            <span key={tag.id} className="jv-details__tag">
              <span aria-hidden="true">#</span>
              {tag.name}
              <IconButton
                label={t`Remove ${tag.name}`}
                size="sm"
                disabled={busy}
                onClick={() => remove.mutate(tag.id)}
              >
                <X aria-hidden="true" size={13} />
              </IconButton>
            </span>
          ))}
        </div>
      )}
      <form
        className="jv-details__row"
        onSubmit={(event) => {
          event.preventDefault();
          commit(value);
        }}
      >
        <Input
          aria-label={t`Add a tag`}
          placeholder={t`Add a tag`}
          value={value}
          disabled={busy}
          autoCapitalize="none"
          autoCorrect="off"
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === ",") {
              event.preventDefault();
              commit(value);
            }
          }}
        />
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          disabled={busy || !term}
        >
          {add.isPending ? t`Adding…` : t`Add`}
        </Button>
      </form>
      {suggested.length > 0 && (
        <div className="jv-details__results">
          {suggested.map((tag) => (
            <button
              key={tag.id}
              type="button"
              className="jv-details__result"
              disabled={busy}
              onClick={() => commit(tag.name)}
            >
              #{tag.name}
            </button>
          ))}
        </div>
      )}
      {suggestions.isError && (
        <p className="jv-caption">
          <RotateCw aria-hidden="true" size={12} />{" "}
          <Trans>Suggestions unavailable.</Trans>
        </p>
      )}
      {addError && (
        <p className="jv-details__error" role="alert">
          {addError}
        </p>
      )}
      {removeError && (
        <p className="jv-details__error" role="alert">
          {removeError}
        </p>
      )}
    </section>
  );
}
