import { Trans, useLingui } from "@lingui/react/macro";
import { useMemo } from "react";
import { Button } from "../../../components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "../../../components/ui/combobox";
import { FieldDescription } from "../../../components/ui/field";

/** The device's current IANA zone, or null if the platform won't say. */
function detectedTimezone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/** Every IANA zone the runtime knows, plus whatever the account already has
 *  stored (so an unusual saved value is never silently dropped). */
function useZoneOptions(current: string): string[] {
  return useMemo(() => {
    const withValues = Intl as typeof Intl & {
      supportedValuesOf?: (key: string) => string[];
    };
    const base = withValues.supportedValuesOf?.("timeZone") ?? [];
    const set = new Set<string>(base);
    set.add("UTC");
    if (current) set.add(current);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [current]);
}

/**
 * IANA timezone picker — a shadcn `Combobox` (Base UI, type-to-filter). Canonical
 * IANA values are stored; the id itself is the readable form, as elsewhere in
 * the product.
 */
export function TimezoneField({
  id,
  value,
  onChange,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (timezone: string) => void;
  disabled?: boolean;
}) {
  const { t } = useLingui();
  const options = useZoneOptions(value);
  const detected = detectedTimezone();
  const canUseDetected = detected != null && detected !== value;

  return (
    <>
      <Combobox
        items={options}
        value={value}
        onValueChange={(next) => {
          if (typeof next === "string" && next) onChange(next);
        }}
        disabled={disabled}
      >
        <ComboboxInput id={id} placeholder={t`Search time zones…`} />
        <ComboboxContent>
          <ComboboxEmpty>
            <Trans>No matching time zone</Trans>
          </ComboboxEmpty>
          <ComboboxList>
            {(zone: string) => (
              <ComboboxItem key={zone} value={zone}>
                {zone}
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      {canUseDetected ? (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          disabled={disabled}
          onClick={() => onChange(detected)}
        >
          <Trans>Use detected: {detected}</Trans>
        </Button>
      ) : (
        detected != null && (
          <FieldDescription>
            <Trans>Detected on this device: {detected}</Trans>
          </FieldDescription>
        )
      )}
    </>
  );
}
