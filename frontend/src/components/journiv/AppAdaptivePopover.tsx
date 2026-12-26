import {
  cloneElement,
  type ComponentProps,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  useState,
} from "react";
import { useCompactViewport } from "../../lib/useCompactViewport";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "../ui/popover";
import { AppAdaptiveDialog } from "./AppAdaptiveDialog";

type TriggerProps = ComponentProps<"button">;

/**
 * A panel of controls that belongs to one button, presented as the viewport
 * requires (DESIGN.md, "Adaptive overlays"):
 *
 *     <= 860px   Drawer (bottom sheet)
 *     >  860px   Popover, anchored to the button
 *
 * For a panel with more than a line or two in it. On a phone there is no room
 * beside the button: an anchored panel is cut off by the screen or the keyboard
 * and floats away from what opened it. A short explanation stays a `Popover`.
 *
 * Like `AppAdaptiveDialog`, only the chosen branch is mounted.
 */
export function AppAdaptivePopover({
  trigger,
  disabled = false,
  title,
  children,
  align,
  className,
  finalFocus,
}: {
  /** The button that opens the panel. */
  trigger: ReactElement<TriggerProps>;
  disabled?: boolean;
  title: ReactNode;
  children: ReactNode;
  /** The rest only applies to the anchored panel. */
  align?: ComponentProps<typeof PopoverContent>["align"];
  className?: string;
  finalFocus?: ComponentProps<typeof PopoverContent>["finalFocus"];
}) {
  const compact = useCompactViewport();
  const [open, setOpen] = useState(false);

  if (compact) {
    return (
      <>
        {cloneElement(trigger, {
          disabled,
          "aria-haspopup": "dialog",
          "aria-expanded": open,
          onClick: (event: MouseEvent<HTMLButtonElement>) => {
            trigger.props.onClick?.(event);
            setOpen(true);
          },
        })}
        <AppAdaptiveDialog open={open} onOpenChange={setOpen} title={title}>
          {children}
        </AppAdaptiveDialog>
      </>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={trigger} disabled={disabled} />
      <PopoverContent
        align={align}
        sideOffset={8}
        className={className}
        finalFocus={finalFocus}
      >
        <PopoverTitle className="jv-section-title">{title}</PopoverTitle>
        {children}
      </PopoverContent>
    </Popover>
  );
}
