import { isNativeApp } from "./env";

/**
 * A light tap under the finger, in the apps: for something that was saved,
 * favorited or chosen, or a menu that holding opened, and nothing else. The phone's own setting for touch
 * feedback decides whether it is felt. Never awaited and never fails, because
 * nothing depends on it.
 */
export function lightTap() {
  if (!isNativeApp()) return;
  void import("./nativePlugins")
    .then(({ Haptics, ImpactStyle }) =>
      Haptics.impact({ style: ImpactStyle.Light }),
    )
    .catch(() => {});
}
