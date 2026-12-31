/**
 * What a loading screen stays for beside what its scene shows first: what a game will need elsewhere in it, of its
 * worlds' ground and walls and of its textures. Read while pictures are drawn that comes with every street nobody was
 * in yet, tens of megabytes for every wall, unpacked beside the game and sent while it plays: the first match after a
 * start is slower than those after it until all of it was met. Behind a loading screen no picture is late for it, and
 * all of the machine reads.
 *
 * What would take long is not waited for (a slow disk, a slow line, few processors): the rest comes as it is needed.
 */
import { frameArbiter } from '@thirdlight/shared';

import type { StartTimings } from './start-timings';

/** The most a loading screen stays for it (ms), from when all else is there. */
export const AHEAD_WAIT_MS = 6000;

/** The page's flag for it: `?loadAhead=off` stays for nothing, `?loadAhead=2000` for two seconds at most (a diagnostic comparison). */
export const LOAD_AHEAD_URL_PARAM = 'loadAhead';

/** The most the page's address has a loading screen stay (ms). */
export function aheadWaitFromUrl(search: string): number {
  const v = new URLSearchParams(search).get(LOAD_AHEAD_URL_PARAM);
  if (v === 'off') return 0;
  return v !== null && /^\d{1,5}$/.test(v) ? Number(v) : AHEAD_WAIT_MS;
}

export interface AheadWaitOptions {
  /** What is waited for, by the name the start's timings give it: whether it is in. */
  readonly parts: Readonly<Record<string, () => boolean>>;
  readonly mostMs?: number | undefined;
  readonly timings?: Pick<StartTimings, 'begin' | 'end'> | undefined;
  /** The page's clock (ms). */
  readonly now?: () => number;
}

export class AheadWait {
  /** When it was asked first of the scene coming in (null: none is). */
  private since: number | null = null;
  /** Said once of a scene it holds until that was seen: one more texture named meanwhile does not bring the wait back. */
  private through = false;

  constructor(private readonly opts: AheadWaitOptions) {}

  /** Asked of a scene that has all it shows first: whether nothing more is waited for. */
  over(): boolean {
    if (!frameArbiter.unseen) {
      this.since = null;
      this.through = false;
      return true;
    }
    if (this.through) return true;
    const { parts, timings, mostMs = AHEAD_WAIT_MS, now = () => performance.now() } = this.opts;
    if (mostMs <= 0) {
      this.through = true;
      return true;
    }
    const at = now();
    const first = this.since === null;
    this.since ??= at;
    let waits = false;
    for (const [name, isIn] of Object.entries(parts)) {
      if (first) timings?.begin(name);
      if (isIn()) timings?.end(name);
      else waits = true;
    }
    this.through = !waits || at - this.since >= mostMs;
    return this.through;
  }
}
