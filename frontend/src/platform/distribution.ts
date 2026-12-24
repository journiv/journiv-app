import { isNativeApp } from "./env";
import type { DistributionChannel } from "./nativePlugins";

let channel: DistributionChannel | undefined;

export async function loadDistributionChannel(): Promise<void> {
  const { JournivShell } = await import("./nativePlugins");
  ({ channel } = await JournivShell.getDistributionChannel());
}

/**
 * Whether this build may point to buying Journiv Plus or take a license key.
 * The App Store and Google Play don't allow either. A build that doesn't say
 * where it came from is treated as theirs.
 */
export function canOfferPlus(): boolean {
  return !isNativeApp() || channel === "sideload";
}

export function resetDistributionForTests(value?: DistributionChannel) {
  channel = value;
}
