import { Link, type LinkProps } from "@tanstack/react-router";
import { ChevronRight, type LucideIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cx } from "../../lib/cx";
import "./groupedRows.css";

/**
 * Rows in rounded groups on the canvas, the way a phone's own settings look
 * (DESIGN.md, "Phones"). The More tab and the first page of Settings are both
 * built from these, so that one leads into the other without a change of style.
 */
export function RowGroup({
  as: Element = "div",
  className,
  ...props
}: ComponentProps<"div"> & { as?: "div" | "nav" }) {
  return <Element {...props} className={cx("jv-rows", className)} />;
}

/** What stands above a group. Quiet, but a real heading. */
export function RowGroupHeading(props: ComponentProps<"h2">) {
  return <h2 {...props} className="jv-rows__heading" />;
}

type RowContentProps = {
  icon: LucideIcon;
  value?: ReactNode;
  /** A second, quieter line. */
  detail?: ReactNode;
  children: ReactNode;
};

/** A row that opens another page. */
export function RowLink({
  link,
  disabled,
  ...content
}: RowContentProps & {
  link: LinkProps;
  disabled?: boolean;
}) {
  if (disabled)
    return (
      <span className="jv-rows__row is-disabled">
        <RowContent {...content} value={undefined} />
      </span>
    );
  return (
    <Link {...link} className="jv-rows__row">
      <RowContent {...content} />
      <RowChevron />
    </Link>
  );
}

/** A row that does something. `opens` adds the arrow of a row that leads on. */
export function RowButton({
  icon,
  value,
  detail,
  opens = false,
  children,
  ...props
}: Omit<ComponentProps<"button">, "value"> &
  RowContentProps & { opens?: boolean }) {
  return (
    <button type="button" {...props} className="jv-rows__row">
      <RowContent icon={icon} value={value} detail={detail}>
        {children}
      </RowContent>
      {opens && <RowChevron />}
    </button>
  );
}

function RowChevron() {
  return (
    <ChevronRight aria-hidden="true" className="jv-rows__chevron" size={18} />
  );
}

function RowContent({ icon: Icon, value, detail, children }: RowContentProps) {
  return (
    <>
      <Icon aria-hidden="true" className="jv-rows__icon" size={20} />
      <span className="jv-rows__label">
        {children}
        {detail && <span className="jv-rows__detail">{detail}</span>}
      </span>
      {value && <span className="jv-rows__value">{value}</span>}
    </>
  );
}
