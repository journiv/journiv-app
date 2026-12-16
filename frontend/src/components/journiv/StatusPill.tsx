import { cx } from "../../lib/cx";
import { Badge } from "../ui/badge";

export type StatusPillTone = "ok" | "warn" | "muted";

/**
 * The at-a-glance dot-plus-label shape for a connection or activity state —
 * never colour alone (DESIGN.md). Graduated from Immich's
 * `IntegrationStatusPill` once Markdown Sync became a second consumer
 * (docs/architecture/frontend.md, "build a cross-feature component only
 * after a second feature needs it"); `IntegrationStatusPill` is now the
 * Immich-specific `resolve()` on top of this.
 *
 * Ongoing background activity (a sync in progress) is `tone="ok"` with a
 * count in the label (e.g. "Syncing · 12 queued") — it is not `loading`
 * (the screen stays usable) and must not read as `warn` (DESIGN.md,
 * "background-activity state").
 */
export function StatusPill({
  tone,
  label,
}: {
  tone: StatusPillTone;
  label: string;
}) {
  return (
    <Badge variant="outline" className="jv-status-pill">
      <span
        className={cx("jv-status-pill__dot", `jv-status-pill__dot--${tone}`)}
        aria-hidden="true"
      />
      {label}
    </Badge>
  );
}
