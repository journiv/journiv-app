import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Check, PencilLine, TriangleAlert } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "../../components/ui/popover";
import { Spinner } from "../../components/ui/spinner";
import { localDraftFailureMessage } from "./DraftRecovery";
import type { DraftStatus } from "./useLocalDraft";

type SaveStatusProps = {
  /** A save to the journal is in flight. */
  saving: boolean;
  /** The form holds edits that are not in the journal yet. */
  dirty: boolean;
  /** This entry already exists on the server, so "not dirty" means "in sync". */
  hasMoment: boolean;
  /** That entry is still a draft, so it is stored but not in the journal. */
  isDraft?: boolean;
  /** The local-device copy's state (docs/features/editor.md — Local drafts). */
  localStatus: DraftStatus;
};

type Tone = "saving" | "danger" | "unsaved" | "saved" | "idle";

type StatusView = {
  tone: Tone;
  /** The glanceable words beside the icon. */
  label: string;
  /** The sentence shown in the popover and given to assistive technology. */
  detail: string;
  icon: ReactNode;
};

function describe({
  saving,
  dirty,
  hasMoment,
  isDraft,
  localStatus,
  keptBefore,
}: SaveStatusProps & {
  /** A copy of these edits was stored before. A newer one is always on its way
   *  while someone types, so the words don't change with every pause. */
  keptBefore: boolean;
}): StatusView {
  if (saving) {
    return {
      tone: "saving",
      label: i18n._(msg`Saving…`),
      detail: i18n._(msg`Saving this entry to your journal.`),
      icon: <Spinner aria-hidden="true" className="size-3.5" />,
    };
  }

  const failure = localDraftFailureMessage(localStatus);
  if (failure) {
    return {
      tone: "danger",
      label: i18n._(msg`Not saved`),
      detail: failure,
      icon: <TriangleAlert aria-hidden="true" size={14} />,
    };
  }

  if (dirty) {
    const onDevice = localStatus === "saved" || keptBefore;
    const detail =
      localStatus === "saved"
        ? i18n._(msg`It isn’t in your journal yet. Press Done to save it.`)
        : localStatus === "saving"
          ? i18n._(
              msg`Keeping a copy on this device… Press Done to save it to your journal.`,
            )
          : i18n._(
              msg`A copy is kept on this device as you write. Press Done to save it to your journal.`,
            );
    return {
      tone: "unsaved",
      label: onDevice
        ? i18n._(msg`Saved on this device`)
        : i18n._(msg`Not saved yet`),
      detail,
      icon: onDevice ? (
        <Check aria-hidden="true" size={14} />
      ) : (
        <PencilLine aria-hidden="true" size={14} />
      ),
    };
  }

  if (isDraft) {
    return {
      tone: "idle",
      label: i18n._(msg`Draft`),
      detail: i18n._(
        msg`This is a draft. Press Done to add it to your journal.`,
      ),
      icon: <PencilLine aria-hidden="true" size={14} />,
    };
  }

  if (hasMoment) {
    return {
      tone: "saved",
      label: i18n._(msg`Saved to your journal`),
      detail: i18n._(msg`Nothing here has changed since.`),
      icon: <Check aria-hidden="true" size={14} />,
    };
  }

  return {
    tone: "idle",
    label: i18n._(msg`No changes`),
    detail: i18n._(
      msg`Nothing to save yet. Press Done to add this entry to your journal.`,
    ),
    icon: <Check aria-hidden="true" size={14} />,
  };
}

/**
 * The single save indicator in the editor's PageBar, at every width.
 *
 * It folds together what used to be two separate elements: the bare
 * "Unsaved changes" / "No changes" text in the bar (hidden on compact), and the
 * "Saved on this device as you write…" line below the header. The glanceable
 * state is an icon plus a few words that say where the writing is; the full explanation is one tap away in the
 * popover, and is also the button's accessible name so nothing is lost when the
 * popover is closed or a screen reader is in use. Storage failures still get a
 * loud in-flow alert from `LocalDraftStatus` — this control is the calm case.
 */
export function SaveStatus(props: SaveStatusProps) {
  const [keptBefore, setKeptBefore] = useState(false);
  const kept = props.dirty && (keptBefore || props.localStatus === "saved");
  if (kept !== keptBefore) setKeptBefore(kept);
  const view = describe({ ...props, keptBefore: kept });

  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="jv-save-status"
            data-tone={view.tone}
            aria-label={`${view.label}. ${view.detail}`}
          />
        }
      >
        {view.icon}
        <span className="jv-save-status__word" aria-hidden="true">
          {view.label}
        </span>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        className="jv-save-status__detail"
      >
        <PopoverTitle className="jv-section-title">{view.label}</PopoverTitle>
        <PopoverDescription className="jv-meta">
          {view.detail}
        </PopoverDescription>
      </PopoverContent>
    </Popover>
  );
}
