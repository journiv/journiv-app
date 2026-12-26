/** The day for which someone put "On this day" away. On this device only. */
const key = (userId: string) => `journiv:on-this-day-hidden:${userId}`;

export function isHiddenOn(userId: string, day: string): boolean {
  try {
    return window.localStorage.getItem(key(userId)) === day;
  } catch {
    return false;
  }
}

export function hideOn(userId: string, day: string): void {
  try {
    window.localStorage.setItem(key(userId), day);
  } catch {
    // Then it is hidden until the page is loaded again.
  }
}
