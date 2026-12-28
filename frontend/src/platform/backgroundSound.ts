/**
 * Pauses what is playing when the app is left. The phones let the app run on for
 * a voice note being recorded, and with that would also go on playing one aloud,
 * or start it from the lock screen, where app lock doesn't ask.
 */
export function pauseSoundInBackground() {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden") return;
    for (const media of document.querySelectorAll<HTMLMediaElement>(
      "audio, video",
    ))
      media.pause();
  });
  // Media events don't bubble.
  document.addEventListener(
    "play",
    ({ target }) => {
      if (document.visibilityState === "hidden")
        (target as HTMLMediaElement).pause();
    },
    true,
  );
}
