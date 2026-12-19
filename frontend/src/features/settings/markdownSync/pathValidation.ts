import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
/**
 * Client-side mirror of the backend's `validate_relative_subpath`
 * (app/services/markdown_vault/path_security.py) — inline feedback only.
 * The backend re-validates on every write regardless; this exists so a bad path is caught before a round trip, not
 * as a second source of truth for what is actually allowed.
 */
export function validateSyncRelativePath(path: string): string | undefined {
  const trimmed = path.trim();
  if (!trimmed) return i18n._(msg`Choose a folder inside the sync directory.`);
  if (trimmed.includes("\0"))
    return i18n._(msg`That folder name is not allowed.`);
  if (trimmed.startsWith("/") || trimmed.startsWith("\\")) {
    return i18n._(msg`That folder is outside the allowed sync directory.`);
  }
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) {
    return i18n._(msg`That folder is outside the allowed sync directory.`);
  }
  const segments = trimmed.split(/[\\/]+/).filter((segment) => segment !== "");
  if (segments.length === 0) {
    return i18n._(msg`Choose a folder inside the sync directory.`);
  }
  for (const segment of segments) {
    if (segment === "." || segment === "..") {
      return i18n._(msg`That folder is outside the allowed sync directory.`);
    }
  }
  return undefined;
}
