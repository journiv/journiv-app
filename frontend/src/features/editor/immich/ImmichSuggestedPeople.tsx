import { Trans } from "@lingui/react/macro";
import { Plus } from "lucide-react";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "../../../components/ui/avatar";
import { Button } from "../../../components/ui/button";
import { useImmichPeopleSuggestions } from "./useImmichPeopleSuggestions";
import { resolveMediaUrl } from "../../../lib/mediaUrl";

/**
 * "Suggested from Immich" — a quiet strip at the top of the editor's People
 * section. When the moment holds Immich media, Immich's face index is asked
 * which sync-enabled people appear in it; each match is an add-chip. It never
 * writes on its own (DESIGN.md) — a tap runs the section's own
 * `setMomentPeople`. A fetch failure is not a failed user action, so it shows a
 * quiet caption with a retry, never a `role="alert"` (the reader-media
 * precedent, docs/features/reader.md).
 */
export function ImmichSuggestedPeople({
  momentId,
  enabled,
  selectedIds,
  busy,
  onAdd,
  onAddAll,
}: {
  momentId: string | undefined;
  enabled: boolean;
  selectedIds: Set<string>;
  busy: boolean;
  onAdd: (personId: string) => void;
  onAddAll: (personIds: string[]) => void;
}) {
  const suggestions = useImmichPeopleSuggestions(momentId, enabled);

  if (!enabled) return null;

  if (suggestions.isError) {
    return (
      <p className="jv-details__suggest-note jv-caption" role="status">
        <Trans>Couldn’t check Immich for people.</Trans>{" "}
        <Button variant="link" size="sm" onClick={() => suggestions.refetch()}>
          <Trans>Retry</Trans>
        </Button>
      </p>
    );
  }

  const people = (suggestions.data?.people ?? []).filter(
    (person) => !selectedIds.has(person.id),
  );
  if (suggestions.isLoading || people.length === 0) return null;

  return (
    <div className="jv-details__suggest">
      <p className="jv-caption">
        <Trans>Suggested from Immich</Trans>
      </p>
      <div className="jv-details__suggest-chips">
        {people.map((person) => (
          <button
            key={person.id}
            type="button"
            className="jv-details__suggest-chip"
            disabled={busy}
            onClick={() => onAdd(person.id)}
          >
            <Avatar className="jv-person__avatar" aria-hidden="true">
              {person.profile_image_url && (
                <AvatarImage
                  src={resolveMediaUrl(person.profile_image_url)}
                  alt=""
                  loading="lazy"
                />
              )}
              <AvatarFallback>
                {(person.name || "?").trim().charAt(0).toUpperCase()}
              </AvatarFallback>
            </Avatar>
            <span className="jv-truncate">{person.name}</span>
            <Plus aria-hidden="true" size={13} />
          </button>
        ))}
        {people.length > 1 && (
          <Button
            variant="link"
            size="sm"
            disabled={busy}
            onClick={() => onAddAll(people.map((person) => person.id))}
          >
            <Trans>Add all</Trans>
          </Button>
        )}
      </div>
    </div>
  );
}
