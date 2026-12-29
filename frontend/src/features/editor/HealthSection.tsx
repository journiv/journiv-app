import { plural, t } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, Plus } from "lucide-react";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { formatLocale } from "../../app/i18n/i18n";
import { nativePlatform } from "../../platform/env";
import { isHealthAvailable, readHealthDay } from "../../platform/healthData";
import type { HealthItem } from "../../platform/nativePlugins";

function duration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return t`${minutes} min`;
  return rest === 0 ? t`${hours} h` : t`${hours} h ${rest} min`;
}

/** The line that a tap adds to the entry. */
export function healthLine({ kind, minutes = 0, count = 0 }: HealthItem) {
  const time = duration(minutes);
  switch (kind) {
    case "steps": {
      const steps = new Intl.NumberFormat(formatLocale()).format(count);
      return plural(count, { one: `${steps} step`, other: `${steps} steps` });
    }
    case "sleep":
      return t`Slept ${time}`;
    case "mindfulness":
      return t`Mindfulness, ${time}`;
    case "walking":
      return t`Walking, ${time}`;
    case "running":
      return t`Running, ${time}`;
    case "cycling":
      return t`Cycling, ${time}`;
    case "swimming":
      return t`Swimming, ${time}`;
    case "hiking":
      return t`Hiking, ${time}`;
    case "yoga":
      return t`Yoga, ${time}`;
    case "strength":
      return t`Strength training, ${time}`;
    default:
      return t`Workout, ${time}`;
  }
}

/**
 * What the phone knows about the entry's day, in the mobile app. Read when the
 * writer asks, and only what they tap goes into the entry, as plain text: others
 * can read it if the journal is shared.
 */
export function HealthSection({
  loggedAtUtc,
  loggedTimezone,
  onAddLine,
}: {
  loggedAtUtc: string;
  loggedTimezone: string;
  onAddLine: (text: string) => void;
}) {
  const { t } = useLingui();
  const available = useQuery({
    queryKey: ["health-available"],
    queryFn: isHealthAvailable,
    // It is all on the phone.
    networkMode: "always",
    staleTime: Number.POSITIVE_INFINITY,
  });
  const [added, setAdded] = useState<ReadonlySet<number>>(new Set());
  // Not a query: what it reads must not stay in a cache.
  const reading = useMutation({
    mutationFn: () => readHealthDay(loggedAtUtc, loggedTimezone),
    onMutate: () => setAdded(new Set()),
    gcTime: 0,
    networkMode: "always",
  });
  if (!available.data) return null;

  const isIphone = nativePlatform() === "ios";
  const answer = reading.data;
  const message = reading.isError
    ? t`Health data couldn't be read. Try again.`
    : answer?.status === "notAllowed"
      ? t`Journiv isn't allowed to read health data. Allow it in Health Connect, in your phone's settings.`
      : answer?.items.length === 0
        ? isIphone
          ? t`Nothing found for this day. If that's wrong, check what Journiv may read in the Health app: your profile picture, then Apps.`
          : t`Nothing found for this day. Journiv can only look back to 30 days before you allowed it.`
        : null;

  return (
    <section className="jv-details__section">
      <p className="jv-label">
        <Trans>Health</Trans>
      </p>
      {answer?.status === "done" && answer.items.length > 0 ? (
        <div className="jv-details__options">
          {answer.items.map((item, index) => {
            const line = healthLine(item);
            const isAdded = added.has(index);
            return (
              <button
                // Two workouts can be the same, and the list never changes.
                // biome-ignore lint/suspicious/noArrayIndexKey: see above
                key={index}
                type="button"
                className="jv-details__option"
                aria-label={isAdded ? t`${line}, added` : t`Add ${line}`}
                disabled={isAdded}
                onClick={() => {
                  onAddLine(line);
                  setAdded((current) => new Set(current).add(index));
                }}
              >
                {isAdded ? (
                  <Check aria-hidden="true" size={14} />
                ) : (
                  <Plus aria-hidden="true" size={14} />
                )}
                {line}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="jv-details__row">
          <Button
            size="sm"
            variant="secondary"
            disabled={reading.isPending}
            onClick={() => reading.mutate()}
          >
            <Trans>Show this day's health data</Trans>
          </Button>
        </div>
      )}
      {message && (
        <p className="jv-caption" role="status">
          {message}
        </p>
      )}
    </section>
  );
}
