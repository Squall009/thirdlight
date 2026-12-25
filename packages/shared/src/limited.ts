/**
 * Several asynchronous tasks at once, but not all of them: uploads over a few
 * connections, files handed to a few threads. Each task starts only when an
 * earlier one ended, so what a task holds (a file's bytes) is held for a few
 * tasks, however many there are.
 */

/** A gate that lets `limit` tasks run at once; the others start in the order they came. */
export function taskLimiter(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (task) => {
    if (running >= limit) await new Promise<void>((go) => waiting.push(go));
    else running += 1;
    try {
      return await task();
    } finally {
      // The place goes to the next one waiting, or is free again.
      const next = waiting.shift();
      if (next !== undefined) next();
      else running -= 1;
    }
  };
}

/**
 * `fn` over every item, at most `limit` at once; the results in the items'
 * order. The first failure is thrown once the tasks already running ended,
 * and no further item starts.
 */
export async function mapLimited<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  let failed: { error: unknown } | null = null;
  const lane = async (): Promise<void> => {
    while (failed === null && next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i]!, i);
      } catch (error) {
        failed ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, Math.floor(limit)), items.length) }, lane));
  if (failed !== null) throw (failed as { error: unknown }).error;
  return out;
}
