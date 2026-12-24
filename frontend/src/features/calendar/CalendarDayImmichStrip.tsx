import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Check, ImageOff, Play } from "lucide-react";
import { useMemo, useState } from "react";
import type { IntegrationAssetResponse } from "../../api/generated/types.gen";
import {
  immichAssetsInfiniteQuery,
  instanceConfigQuery,
  integrationStatusQuery,
} from "../../api/query/options";
import { Button } from "../../components/ui/button";
import { Skeleton } from "../../components/ui/skeleton";
import { cx } from "../../lib/cx";
import { zonedDayRangeUtc } from "../../lib/datetime";
import { resolveMediaUrl } from "../../lib/mediaUrl";
import { stashPendingImmichAssets } from "../editor/immich/pendingImmichAssets";
import { isPickableImmichAsset } from "../editor/immich/useImmichAttachments";

const DAY_IMMICH_PAGE_SIZE = 24;
const LOADING_TILES = 4;

/**
 * Compact strip of Immich photos/videos taken on the selected calendar day.
 * Only fetches when the instance exposes Immich and the user is connected.
 * Lets the writer select one or more items and jump straight into a new entry
 * pre-dated to that day.
 */
export function CalendarDayImmichStrip({
  date,
  timezone,
  journalId,
  q,
  offline,
}: {
  date: string;
  timezone: string;
  journalId?: string;
  q: string;
  offline: boolean;
}) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const instanceConfig = useQuery({
    ...instanceConfigQuery(),
    enabled: !offline,
  });
  const immichEnabled =
    !offline && Boolean(instanceConfig.data?.immich_base_url);
  const immichStatus = useQuery({
    ...integrationStatusQuery(),
    enabled: immichEnabled,
  });
  const immichConnected =
    immichEnabled &&
    immichStatus.data?.status === "connected" &&
    !immichStatus.data.last_error;

  const range = useMemo(() => {
    const dayRange = zonedDayRangeUtc(date, timezone);
    if (!dayRange) return undefined;
    return {
      taken_after: dayRange.takenAfter,
      taken_before: dayRange.takenBefore,
    };
  }, [date, timezone]);

  const assetsQuery = useInfiniteQuery({
    ...immichAssetsInfiniteQuery(DAY_IMMICH_PAGE_SIZE, range),
    enabled: immichConnected && Boolean(range),
  });

  const assets = useMemo(
    () =>
      (assetsQuery.data?.pages ?? [])
        .flatMap((page) => page.assets)
        .filter(isPickableImmichAsset),
    [assetsQuery.data],
  );

  if (!immichConnected) return null;

  if (assetsQuery.isLoading) {
    return (
      <section
        className="jv-calendar__immich"
        role="status"
        aria-label={t`Loading Immich photos…`}
      >
        <div className="jv-calendar__immich-header">
          <span className="jv-label">
            <Trans>From Immich</Trans>
          </span>
        </div>
        <div className="jv-calendar__immich-grid">
          {Array.from({ length: LOADING_TILES }, (_, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed count of identical placeholders.
            <Skeleton key={index} className="jv-calendar__immich-tile" />
          ))}
        </div>
      </section>
    );
  }

  if (assetsQuery.isError && assets.length === 0) {
    return (
      <section className="jv-calendar__immich" role="alert">
        <div className="jv-calendar__immich-header">
          <span className="jv-label">
            <Trans>From Immich</Trans>
          </span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void assetsQuery.refetch()}
          >
            <Trans>Retry</Trans>
          </Button>
        </div>
        <p className="jv-caption jv-calendar__immich-note">
          <Trans>Immich photos for this day could not be loaded.</Trans>
        </p>
      </section>
    );
  }

  if (!assets.length) return null;

  const selectedSet = new Set(selectedIds);
  const toggleAsset = (id: string) => {
    setSelectedIds((current) =>
      current.includes(id)
        ? current.filter((existing) => existing !== id)
        : [...current, id],
    );
  };

  const writeWithSelected = () => {
    const byId = new Map(assets.map((asset) => [asset.id, asset]));
    const picked = selectedIds
      .map((id) => byId.get(id))
      .filter((asset): asset is IntegrationAssetResponse => Boolean(asset));
    if (!picked.length) return;
    stashPendingImmichAssets(date, picked);
    if (journalId) {
      void navigate({
        to: "/journals/$journalId/new",
        params: { journalId },
        search: { q, date },
      });
    } else {
      void navigate({
        to: "/timeline/new",
        search: { q, date },
      });
    }
  };

  const actionLabel = plural(selectedIds.length, {
    one: "New entry with # photo",
    other: "New entry with # photos",
  });

  return (
    <section
      className="jv-calendar__immich"
      aria-label={t`Immich photos from this day`}
    >
      <div className="jv-calendar__immich-header">
        <span className="jv-label">
          <Trans>From Immich</Trans>
        </span>
        <span className="jv-caption jv-calendar__immich-count">
          {assets.length}
        </span>
      </div>
      <ul className="jv-calendar__immich-grid">
        {assets.map((asset) => (
          <li key={asset.id}>
            <ImmichDayTile
              asset={asset}
              selected={selectedSet.has(asset.id)}
              onToggle={() => toggleAsset(asset.id)}
            />
          </li>
        ))}
      </ul>
      {(selectedIds.length > 0 ||
        assetsQuery.hasNextPage ||
        assetsQuery.isError) && (
        <div className="jv-calendar__immich-actions">
          {selectedIds.length > 0 && (
            <>
              <Button variant="secondary" size="sm" onClick={writeWithSelected}>
                {actionLabel}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setSelectedIds([])}
              >
                <Trans>Clear</Trans>
              </Button>
            </>
          )}
          {assetsQuery.isError ? (
            <div className="jv-calendar__immich-page-error" role="alert">
              <span className="jv-caption jv-calendar__immich-note">
                <Trans>Immich photos for this day could not be loaded.</Trans>
              </span>
              <Button
                variant="ghost"
                size="sm"
                disabled={assetsQuery.isFetchingNextPage}
                onClick={() => void assetsQuery.fetchNextPage()}
              >
                <Trans>Retry</Trans>
              </Button>
            </div>
          ) : (
            assetsQuery.hasNextPage && (
              <Button
                variant="ghost"
                size="sm"
                disabled={assetsQuery.isFetchingNextPage}
                onClick={() => void assetsQuery.fetchNextPage()}
              >
                {assetsQuery.isFetchingNextPage ? (
                  <Trans>Loading…</Trans>
                ) : (
                  <Trans>Show more</Trans>
                )}
              </Button>
            )
          )}
        </div>
      )}
    </section>
  );
}

function ImmichDayTile({
  asset,
  selected,
  onToggle,
}: {
  asset: IntegrationAssetResponse;
  selected: boolean;
  onToggle: () => void;
}) {
  const { t } = useLingui();
  const [broken, setBroken] = useState(false);
  const label = asset.title ?? t`Immich item`;

  return (
    // biome-ignore lint/a11y/useSemanticElements: thumbnail tile hosts an image and badge overlay; toggle button + aria-checked is the accessible equivalent.
    <button
      type="button"
      role="checkbox"
      aria-checked={selected}
      aria-label={label}
      className={cx("jv-calendar__immich-tile", selected && "is-selected")}
      onClick={onToggle}
    >
      {broken ? (
        <span className="jv-calendar__immich-glyph">
          <ImageOff aria-hidden="true" size={16} />
        </span>
      ) : (
        <img
          src={resolveMediaUrl(asset.thumb_url)}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setBroken(true)}
        />
      )}
      {asset.type === "VIDEO" && (
        <span className="jv-calendar__immich-badge" aria-hidden="true">
          <Play size={11} />
        </span>
      )}
      <span className="jv-calendar__immich-check" aria-hidden="true">
        <Check size={12} />
      </span>
    </button>
  );
}
