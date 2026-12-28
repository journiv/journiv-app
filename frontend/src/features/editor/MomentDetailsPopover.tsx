import { Trans, useLingui } from "@lingui/react/macro";
import { SlidersHorizontal } from "lucide-react";
import { AppAdaptivePopover } from "../../components/journiv/AppAdaptivePopover";
import {
  MomentDetailsPanel,
  type MomentDetailsPanelProps,
} from "../../components/journiv/MomentDetailsPanel";
import { IconButton } from "../../components/ui/icon-button";
import { HealthSection } from "./HealthSection";
import { ImmichSuggestedPeople } from "./immich/ImmichSuggestedPeople";

// The metadata field group itself now lives in components/journiv (a second
// consumer, Quick Log, shares it — docs/features/quicklog.md). This file keeps
// only the editor-toolbar presentation: the popover shell and the Immich
// people-suggestion strip, which stays feature-local and is injected through
// the panel's `renderPeopleSuggestions` slot.
export {
  formatWeatherSummary,
  MomentDetailsPanel,
  type MomentDetailsPanelProps,
} from "../../components/journiv/MomentDetailsPanel";

/**
 * Editing for the metadata the reader shows via `MomentMeta` and `MomentChips`:
 * mood, location, weather, people and tags. Lives in the editor toolbar's Insert
 * group as a single "Details" control (docs/features/editor.md) because five
 * separate toolbar buttons would crowd the bar. A bottom sheet on phones.
 */
export function MomentDetailsPopover(
  props: MomentDetailsPanelProps & { onAddLine: (text: string) => void },
) {
  const { t } = useLingui();
  const { hasImmichMedia = false, onAddLine, ...panelProps } = props;
  return (
    <AppAdaptivePopover
      /* No onPointerDown/preventDefault here: unlike the formatting buttons,
         the metadata panel does not depend on the editor selection. */
      trigger={
        <IconButton label={t`Moment details`}>
          <SlidersHorizontal aria-hidden="true" size={16} />
        </IconButton>
      }
      disabled={props.disabled}
      title={<Trans>Moment details</Trans>}
      align="end"
      className="jv-details-popover"
      /* Only restore focus to the trigger for keyboard closes. A pointer
           close means the writer clicked elsewhere (usually the editor), and
           handing focus back to the trigger would steal it, so Space would
           reopen the popover instead of typing. */
      finalFocus={(closeType) => closeType === "keyboard"}
    >
      <div className="jv-details">
        <HealthSection
          // What was read belongs to one day.
          key={`${props.loggedAtUtc} ${props.loggedTimezone}`}
          loggedAtUtc={props.loggedAtUtc}
          loggedTimezone={props.loggedTimezone}
          onAddLine={onAddLine}
        />
        <MomentDetailsPanel
          {...panelProps}
          renderPeopleSuggestions={({
            momentId,
            selectedIds,
            busy,
            onAdd,
            onAddAll,
          }) => (
            <ImmichSuggestedPeople
              momentId={momentId}
              enabled={hasImmichMedia && Boolean(momentId)}
              selectedIds={selectedIds}
              busy={busy}
              onAdd={onAdd}
              onAddAll={onAddAll}
            />
          )}
        />
      </div>
    </AppAdaptivePopover>
  );
}
