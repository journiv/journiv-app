import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ImportMode,
  IntegrationAssetResponse,
} from "../../../api/generated/types.gen";
import { formatLocale } from "../../../app/i18n/i18n";
import { AppAdaptiveDialog } from "../../../components/journiv/AppAdaptiveDialog";
import { StatusView } from "../../../components/journiv/StatusView";
import { Button } from "../../../components/ui/button";
import { Spinner } from "../../../components/ui/spinner";
import {
  browserTimeZone,
  isIsoDay,
  zonedDayRangeUtc,
} from "../../../lib/datetime";
import {
  AssetGridPicker,
  AssetGridPickerFooter,
} from "../../media/AssetGridPicker";
import { useImmichAssetSource } from "./immichAssetSource";
import "./immichPicker.css";

export type ImmichConnectionState =
  | "connected"
  | "disconnected"
  | "error"
  | "loading";

type Tab = "device" | "immich";

function formatShortDay(isoDate: string): string {
  return new Intl.DateTimeFormat(formatLocale(), {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${isoDate}T12:00:00Z`));
}

export function ImmichPickerDialog({
  open,
  onOpenChange,
  connection,
  importMode,
  date,
  dateTimezone,
  defaultToDate = true,
  onPickDevice,
  onPickImmich,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connection: ImmichConnectionState;
  importMode: ImportMode;
  /** Entry's local calendar day (`YYYY-MM-DD`). When set, offers a filter for
   *  photos from that day alongside the full library. */
  date?: string;
  /** IANA timezone for interpreting `date` into a UTC search window. */
  dateTimezone?: string;
  /** Whether the picker opens filtered to `date` (default `true`). Pass `false`
   *  for a brand-new entry dated today so the full library remains default. */
  defaultToDate?: boolean;
  onPickDevice: () => void;
  onPickImmich: (assets: IntegrationAssetResponse[]) => void;
}) {
  const { t } = useLingui();
  const usable = connection === "connected";
  const loading = connection === "loading";
  const validDate = isIsoDay(date) ? date : undefined;
  const availableDateRange = useMemo(() => {
    if (!validDate) return undefined;
    const range = zonedDayRangeUtc(
      validDate,
      dateTimezone || browserTimeZone(),
    );
    if (!range) return undefined;
    return { taken_after: range.takenAfter, taken_before: range.takenBefore };
  }, [validDate, dateTimezone]);
  const canFilterByDate = Boolean(availableDateRange);
  const [tab, setTab] = useState<Tab>(usable || loading ? "immich" : "device");
  const [filterByDate, setFilterByDate] = useState<boolean>(
    canFilterByDate && defaultToDate,
  );
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const bodyRef = useRef<HTMLDivElement>(null);

  const dateRange = filterByDate ? availableDateRange : undefined;

  const dateLabel = useMemo(
    () =>
      canFilterByDate && validDate ? formatShortDay(validDate) : undefined,
    [canFilterByDate, validDate],
  );

  const emptyForDate = useMemo(
    () =>
      canFilterByDate && filterByDate
        ? {
            title: t`No Immich photos from this day`,
            description: t`Nothing was found in Immich for ${dateLabel}.`,
            action: (
              <Button
                variant="secondary"
                onClick={() => {
                  setSelectedIds([]);
                  setFilterByDate(false);
                }}
              >
                <Trans>Browse all photos</Trans>
              </Button>
            ),
          }
        : undefined,
    [canFilterByDate, filterByDate, dateLabel, t],
  );

  // Only reach for the library once it can actually be shown.
  const { source, resolve } = useImmichAssetSource(
    open && usable && tab === "immich",
    { range: dateRange, empty: emptyForDate },
  );

  // Re-seed the tab and date filter each time the dialog opens; drop stale selection.
  useEffect(() => {
    if (open) {
      setTab(usable || loading ? "immich" : "device");
      setFilterByDate(canFilterByDate && defaultToDate);
      setSelectedIds([]);
    }
  }, [open, usable, loading, canFilterByDate, defaultToDate]);

  const setDateFilter = (next: boolean) => {
    if (next === filterByDate) return;
    setFilterByDate(next);
    setSelectedIds([]);
  };

  const confirmLabel = plural(selectedIds.length, {
    0: "Add",
    one: "Add # item",
    other: "Add # items",
  });

  const chooseDevice = () => {
    onOpenChange(false);
    onPickDevice();
  };

  const confirmImmich = () => {
    const assets = resolve(selectedIds);
    onOpenChange(false);
    setSelectedIds([]);
    if (assets.length) onPickImmich(assets);
  };

  const description =
    tab === "immich"
      ? importMode === "copy"
        ? t`Files you add are copied into Journiv.`
        : t`Files stay in Immich; Journiv links to them.`
      : t`Choose photos, videos or audio from this device.`;

  const headerExtra = (
    <div className="jv-immich-picker__controls">
      <div
        className="jv-immich-picker__tabs"
        role="tablist"
        aria-label={t`Media source`}
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === "device"}
          className="jv-immich-picker__tab"
          onClick={() => setTab("device")}
        >
          <Trans>This device</Trans>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "immich"}
          className="jv-immich-picker__tab"
          onClick={() => setTab("immich")}
        >
          <Trans>Immich</Trans>
        </button>
      </div>
      {tab === "immich" && usable && canFilterByDate && (
        // biome-ignore lint/a11y/useSemanticElements: grouped segmented toggle buttons expose aria-pressed.
        <div
          className="jv-immich-picker__tabs"
          role="group"
          aria-label={t`Filter Immich photos`}
        >
          <button
            type="button"
            aria-pressed={filterByDate}
            className="jv-immich-picker__tab"
            onClick={() => setDateFilter(true)}
          >
            <Trans>From {dateLabel}</Trans>
          </button>
          <button
            type="button"
            aria-pressed={!filterByDate}
            className="jv-immich-picker__tab"
            onClick={() => setDateFilter(false)}
          >
            <Trans>All photos</Trans>
          </button>
        </div>
      )}
    </div>
  );

  const footer =
    tab === "device" ? (
      <Button variant="default" onClick={chooseDevice}>
        <Trans>Choose files</Trans>
      </Button>
    ) : usable ? (
      <AssetGridPickerFooter
        selectedCount={selectedIds.length}
        confirmLabel={confirmLabel}
        onClear={() => setSelectedIds([])}
        onConfirm={confirmImmich}
      />
    ) : undefined;

  return (
    <AppAdaptiveDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t`Add media`}
      description={description}
      headerExtra={headerExtra}
      footer={footer}
      size="lg"
      bodyRef={bodyRef}
    >
      {tab === "device" ? (
        <p className="jv-body">
          <Trans>
            Photos, videos and audio on this device attach directly.
          </Trans>
        </p>
      ) : usable ? (
        <AssetGridPicker
          source={source}
          selectedIds={selectedIds}
          onToggle={(id) =>
            setSelectedIds((current) =>
              current.includes(id)
                ? current.filter((existing) => existing !== id)
                : [...current, id],
            )
          }
          onClear={() => setSelectedIds([])}
          onConfirm={confirmImmich}
          confirmLabel={confirmLabel}
          scrollRef={bodyRef}
          hideFooter
        />
      ) : loading ? (
        <StatusView
          role="status"
          icon={<Spinner />}
          title={t`Loading Immich connection…`}
        />
      ) : (
        <StatusView
          title={
            connection === "error"
              ? t`Immich needs reconnecting`
              : t`Immich isn’t connected`
          }
          description={t`Connect it in Settings → Integrations, then reopen this picker.`}
        />
      )}
    </AppAdaptiveDialog>
  );
}
