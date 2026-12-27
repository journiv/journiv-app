import { useMatches } from "@tanstack/react-router";
import type { ReactNode } from "react";

/**
 * The heading of a list pane. A screen has one main heading: with an entry open
 * beside the list that is the entry's, so this one steps down a level. Where
 * only the entry is on screen, the list and its heading are not there at all.
 */
export function PaneHeading({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const beside = useMatches({
    select: (matches) =>
      matches.some((match) => match.staticData?.pane === "detail"),
  });
  const Heading = beside ? "h2" : "h1";
  return <Heading className={className}>{children}</Heading>;
}
