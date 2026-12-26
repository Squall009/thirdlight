/**
 * Several asynchronous tasks at once, but not all of them: uploads over a few
 * connections, files handed to a few threads. Each task starts only when an
 * earlier one ended, so what a task holds (a file's bytes) is held for a few
 * tasks, however many there are.
 */

interface LineGroup<T> {
  running: number;
  /** When it was last given a place (0: not yet), counted in places given. */
  served: number;
  readonly waiting: { readonly came: number; readonly job: T }[];
}

/**
 * Jobs waiting for a place they share, by group (the projects of one server):
 * the next one is of the group with the fewest running now; of several, the
 * group given a place longest ago. So one group's thousand never keep
 * another's single one waiting for them all, however few places there are;
 * with one group, the jobs go in the order they came.
 */
export class FairLine<T> {
  private readonly groups = new Map<string, LineGroup<T>>();
  private came = 0;
  private places = 0;
  private waiting = 0;
  private running = 0;

  /** Jobs waiting. */
  get size(): number {
    return this.waiting;
  }

  private group(name: string): LineGroup<T> {
    let g = this.groups.get(name);
    if (g === undefined) this.groups.set(name, (g = { running: 0, served: 0, waiting: [] }));
    return g;
  }

  /** A job waits. */
  add(group: string, job: T): void {
    this.group(group).waiting.push({ came: this.came++, job });
    this.waiting += 1;
  }

  private next(): string | null {
    let best: { readonly name: string; readonly g: LineGroup<T>; readonly came: number } | null = null;
    for (const [name, g] of this.groups) {
      const came = g.waiting[0]?.came;
      if (came === undefined) continue;
      if (best === null || (g.running - best.g.running || g.served - best.g.served || came - best.came) < 0) best = { name, g, came };
    }
    return best?.name ?? null;
  }

  /** The job that goes next; it still waits. Undefined: none does. */
  peek(): T | undefined {
    const name = this.next();
    return name === null ? undefined : this.group(name).waiting[0]!.job;
  }

  /** Takes the job that goes next out of the line; it runs from now on ({@link ended} when it did). */
  take(): T | undefined {
    const name = this.next();
    if (name === null) return undefined;
    const { job } = this.group(name).waiting.shift()!;
    this.waiting -= 1;
    this.started(name);
    return job;
  }

  /** A job of the group runs without having waited here. */
  started(group: string): void {
    const g = this.group(group);
    g.running += 1;
    g.served = ++this.places;
    this.running += 1;
  }

  /** A running job of the group ended. */
  ended(group: string): void {
    this.group(group).running -= 1;
    this.running -= 1;
    this.forget();
  }

  /** Every waiting job, in the order they came, waiting no more. */
  clear(): T[] {
    const all = [...this.groups.values()].flatMap((g) => g.waiting.splice(0));
    this.waiting = 0;
    this.forget();
    return all.sort((a, b) => a.came - b.came).map((w) => w.job);
  }

  /** Whose turn it was matters only while somebody waits or runs. */
  private forget(): void {
    if (this.waiting === 0 && this.running === 0) this.groups.clear();
  }
}

/**
 * A gate that lets `limit` tasks run at once. A place freed goes to the next one of a {@link FairLine} by the task's
 * group (absent: all of one group, so in the order they came).
 */
export function taskLimiter(limit: number): <T>(task: () => Promise<T>, group?: string) => Promise<T> {
  let running = 0;
  const line = new FairLine<() => void>();
  return async (task, group = '') => {
    if (running >= limit) await new Promise<void>((go) => line.add(group, go));
    else {
      running += 1;
      line.started(group);
    }
    try {
      return await task();
    } finally {
      line.ended(group);
      // The place goes to the next one waiting, or is free again.
      const next = line.take();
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

/**
 * `fn` over every item, the results in the items' order as they are asked for: at most `limit` of them made and not
 * yet taken, so what a result holds is held for a few, however many items there are. An item is asked of `items` only
 * once there is room for it. A failure is thrown in its item's turn, once the tasks already running ended.
 */
export async function* orderedLimited<T, R>(items: AsyncIterable<T>, limit: number, fn: (item: T) => Promise<R>): AsyncGenerator<R, void, undefined> {
  const source = items[Symbol.asyncIterator]();
  const hand: Promise<R>[] = [];
  let more = true;
  try {
    for (;;) {
      while (more && hand.length < Math.max(1, limit)) {
        const n = await source.next();
        if (n.done === true) more = false;
        else {
          const run = fn(n.value);
          // Thrown where its result is asked for; a failure nobody asks for any more is no unhandled one.
          run.catch(() => undefined);
          hand.push(run);
        }
      }
      const first = hand.shift();
      if (first === undefined) return;
      yield await first;
    }
  } finally {
    await Promise.allSettled(hand);
    await source.return?.();
  }
}
