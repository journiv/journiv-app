import { useLingui } from "@lingui/react/macro";
import { Skeleton } from "../../components/ui/skeleton";

/** Fills the map's place while its code or its points load. */
export function AtlasMapSkeleton() {
  const { t } = useLingui();
  return (
    <div className="jv-atlas__veil" role="status" aria-label={t`Loading map`}>
      <Skeleton height="100%" className="rounded-none" />
    </div>
  );
}
