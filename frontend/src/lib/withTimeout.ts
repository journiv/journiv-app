export class TimeoutError extends Error {}

/** `promise`, or a rejection with `TimeoutError` after `ms`. The work itself
 *  goes on; only the waiting ends. */
export async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TimeoutError()), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** For local storage, which normally answers at once but can stall. */
export const STORAGE_TIMEOUT_MS = 5000;
