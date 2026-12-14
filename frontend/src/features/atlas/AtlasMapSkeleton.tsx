import { Skeleton } from "../../components/ui/skeleton";

/** Fills the map's place while its code or its points load. */
export function AtlasMapSkeleton() {
  return (
    <div className="jv-atlas__veil" role="status" aria-label="Loading map">
      <Skeleton height="100%" className="rounded-none" />
    </div>
  );
}
