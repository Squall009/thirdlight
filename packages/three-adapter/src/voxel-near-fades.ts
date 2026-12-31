/**
 * The near field's chunks on their way in and out. A chunk that comes at the near field's edge takes the place of the
 * far field's coarser look of it, and one that goes gives the place back: done between two frames, that is a pop. So
 * for a moment both are drawn, and the far field, which reads the near cover at every hit as it is, dissolves over the
 * chunk: a pixel of the shared dither (`dither-fade.ts`) is still the far field's, drawn in front of the chunk, while
 * the chunk's fade has not come to it, and lies behind it from then on. Nothing of it is in the near surfaces' own
 * programs: a discard there would cost every pixel of ground, in every frame.
 *
 * A stamped model or plant comes and goes over the same time by the same dither, so it takes the pixels its far cells
 * leave.
 *
 * Only a chunk the far field alone drew before (or draws after) is faded. A change between two near levels is not: the
 * far field is no part of it. Nor is a chunk that holds a liquid or a gas: what lies under water, drawn in front of
 * the chunk, would show through it.
 *
 * The bookkeeping here ({@link ChunkFades}) says which chunks fade and since when, for the cover's texture; and which
 * draws are kept past their removal until they have faded out ({@link LeavingChunks}).
 */
import { COPY_LEVEL_FADE_S } from '@thirdlight/project-model';
import { NEAR_LEVEL_NONE, type NearCoverWire } from '@thirdlight/voxel';

/** The page flag for comparisons and measurements: `?voxelFade=off` swaps the chunks between two frames. */
export const VOXEL_FADE_URL_PARAM = 'voxelFade';

export function voxelFadeFromUrl(search: string): boolean {
  return new URLSearchParams(search).get(VOXEL_FADE_URL_PARAM) !== 'off';
}

/** Steps a second a fade's start is told to the shader in, and how many there are before they begin again (a byte's, less 0: no fade). */
export const FADE_TICKS_PER_S = 120;
export const FADE_TICKS = 255;

export type ChunkAt = readonly [x: number, y: number, z: number];

export const chunkAtKey = (x: number, y: number, z: number): string => `${x},${y},${z}`;

interface ChunkFade {
  readonly at: ChunkAt;
  /** Seconds of the page's clock it began at (before now by what it had come already, where it turned round). */
  readonly since: number;
  readonly leaving: boolean;
}

/** The level a cover's message draws a chunk at ({@link NEAR_LEVEL_NONE}: none, or outside its box). */
export function levelInWire(c: NearCoverWire, x: number, y: number, z: number): number {
  const i = x - c.min[0];
  const j = y - c.min[1];
  const k = z - c.min[2];
  if (i < 0 || j < 0 || k < 0 || i >= c.size[0] || j >= c.size[1] || k >= c.size[2]) return NEAR_LEVEL_NONE;
  return c.levels[i + c.size[0] * (j + c.size[1] * k)]!;
}

/** What a chunk's fade is told to the shader as: when it began ({@link FADE_TICKS_PER_S}, 1 … {@link FADE_TICKS}), 0 for none. */
export const fadeStamp = (since: number): number => 1 + (Math.floor(since * FADE_TICKS_PER_S) % FADE_TICKS);

/** The page's clock as the shader compares a stamp with it. */
export const fadeClock = (now: number): number => (now * FADE_TICKS_PER_S) % FADE_TICKS;

/** The chunks of one near cover that fade now. */
export class ChunkFades {
  private readonly fades = new Map<string, ChunkFade>();

  constructor(readonly fadeS = COPY_LEVEL_FADE_S) {}

  get size(): number {
    return this.fades.size;
  }

  values(): Iterable<ChunkFade> {
    return this.fades.values();
  }

  /** Whether the chunk of this key is on its way out. */
  leaves(key: string): boolean {
    return this.fades.get(key)?.leaving === true;
  }

  /** How much of a chunk's place is the far field's at `now` (1 all … 0 none; null: it does not fade). */
  farShare(key: string, now: number): number | null {
    const f = this.fades.get(key);
    if (f === undefined) return null;
    const run = Math.min(1, Math.max(0, (now - f.since) / this.fadeS));
    return f.leaving ? run : 1 - run;
  }

  /**
   * The near field draws as `now` says in place of `was`: what only `now` draws comes in, unless it is `whole` (a
   * chunk that may not fade), and the chunks of `kept`, whose draws stay for it, go out. One that turns round on its
   * way goes on from where it had come.
   */
  change(was: NearCoverWire, now: NearCoverWire, kept: Iterable<ChunkAt>, whole: (at: ChunkAt) => boolean, nowS: number): void {
    const going = new Map([...kept].map((at) => [chunkAtKey(...at), at]));
    for (const [key, f] of this.fades) {
      const drawn = levelInWire(now, ...f.at) !== NEAR_LEVEL_NONE;
      if (f.leaving ? !drawn && going.has(key) : drawn) continue;
      if (f.leaving && drawn && !whole(f.at)) this.begin(key, f.at, false, nowS);
      else if (!f.leaving && going.has(key)) this.begin(key, f.at, true, nowS);
      else this.fades.delete(key);
    }
    for (const [key, at] of going) if (!this.fades.has(key)) this.begin(key, at, true, nowS);
    const [sx, sy, sz] = now.size;
    for (let z = 0, i = 0; z < sz; z++) for (let y = 0; y < sy; y++) for (let x = 0; x < sx; x++, i++) {
      if (now.levels[i] === NEAR_LEVEL_NONE) continue;
      const at = [x + now.min[0], y + now.min[1], z + now.min[2]] as const;
      if (levelInWire(was, ...at) !== NEAR_LEVEL_NONE) continue;
      const key = chunkAtKey(...at);
      if (!this.fades.has(key) && !whole(at)) this.begin(key, at, false, nowS);
    }
  }

  private begin(key: string, at: ChunkAt, leaving: boolean, now: number): void {
    const far = this.farShare(key, now) ?? (leaving ? 0 : 1);
    this.fades.set(key, { at, leaving, since: now - (leaving ? far : 1 - far) * this.fadeS });
  }

  /** Forgets the fades that are done at `now`; whether there were any. */
  finish(now: number): boolean {
    let any = false;
    for (const [key, f] of this.fades) {
      if (now - f.since < this.fadeS) continue;
      this.fades.delete(key);
      any = true;
    }
    return any;
  }

  clear(): void {
    this.fades.clear();
  }
}

/** A view's level-0 chunks, as their coming and going asks of them. */
export interface FadingDraws {
  /** Whether the chunk is drawn, with a far field to fade into. */
  has(at: ChunkAt): boolean;
  /** Whether it comes and goes between two frames. */
  whole(at: ChunkAt): boolean;
  /** Takes these away, all in one. */
  remove(chunks: readonly ChunkAt[]): void;
}

/** The draws of chunks that are gone, kept until they have faded out. */
export class LeavingChunks {
  private readonly held = new Map<string, ChunkAt>();

  constructor(private readonly draws: FadingDraws) {}

  keep(at: ChunkAt): void {
    this.held.set(chunkAtKey(...at), at);
  }

  /** The chunk is drawn anew, or its draw is gone. */
  forget(cx: number, cy: number, cz: number): void {
    if (this.held.size > 0) this.held.delete(chunkAtKey(cx, cy, cz));
  }

  all(): Iterable<ChunkAt> {
    return this.held.values();
  }

  /** Takes away the draws that `fading` says of are not on their way out any more. */
  settle(fading: (key: string) => boolean): void {
    if (this.held.size === 0) return;
    const done = [...this.held].filter(([key]) => !fading(key)).map(([, at]) => at);
    if (done.length > 0) this.draws.remove(done);
  }
}
