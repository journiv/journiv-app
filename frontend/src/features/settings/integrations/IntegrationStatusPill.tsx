import type { IntegrationStatusResponse } from "../../../api/generated/types.gen";
import {
  StatusPill,
  type StatusPillTone,
} from "../../../components/journiv/StatusPill";
import { immichConnectionState } from "./immichStatus";

/**
 * The at-a-glance connection state for a catalogue row. Derives from the same
 * pure `immichConnectionState` the detail form uses, and renders through the
 * shared `StatusPill` (docs/architecture/frontend.md).
 */
export function IntegrationStatusPill({
  configured,
  status,
  unavailable = false,
}: {
  /** The instance exposes this provider at all (`immich_base_url` present). */
  configured: boolean;
  status: IntegrationStatusResponse | undefined;
  /** The status request itself failed — we cannot say connected or not. */
  unavailable?: boolean;
}) {
  const { label, tone } = unavailable
    ? { label: "Status unavailable", tone: "muted" as StatusPillTone }
    : resolve(configured, status);
  return <StatusPill tone={tone} label={label} />;
}

function resolve(
  configured: boolean,
  status: IntegrationStatusResponse | undefined,
): { label: string; tone: StatusPillTone } {
  if (!configured) return { label: "Not available", tone: "muted" };
  const state = immichConnectionState(status);
  if (!state.connected) return { label: "Not connected", tone: "muted" };
  if (state.hasError) return { label: "Attention needed", tone: "warn" };
  if (!state.active) return { label: "Paused", tone: "muted" };
  return { label: "Connected", tone: "ok" };
}
