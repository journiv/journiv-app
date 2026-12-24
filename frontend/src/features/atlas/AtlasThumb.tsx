import { MapPin } from "lucide-react";
import { cx } from "../../lib/cx";
import { mediaBackgroundImage } from "../../lib/mediaUrl";

/**
 * A representative-media tile for a peek row, a place row or a place-detail row.
 * Shows the signed thumbnail when one is available, otherwise a quiet letter /
 * pin fallback — a media id that cannot be signed never blocks the row.
 */
export function AtlasThumb({
  url,
  label,
  size = "md",
  className,
}: {
  url?: string;
  label?: string | null;
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const initial = label?.trim().charAt(0).toUpperCase();
  return (
    <span
      className={cx(
        "jv-atlas-thumb",
        `jv-atlas-thumb--${size}`,
        !url && "jv-atlas-thumb--empty",
        className,
      )}
      style={url ? { backgroundImage: mediaBackgroundImage(url) } : undefined}
      aria-hidden="true"
    >
      {!url && (initial || <MapPin size={size === "sm" ? 12 : 14} />)}
    </span>
  );
}
