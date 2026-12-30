/**
 * The light volume's bricks taken from a world's baked near light (voxel-near-baked-light.ts) in place of tracing them:
 * the bake says what a brick would come to hold, so one it has is settled the moment it is written, from the first
 * picture on and with nothing left to dispatch.
 *
 * - **What is traced all the same** starts from the bake: what lies round a chunk that is not as it was baked or was
 *   edited, and what a lamp reaches that shines otherwise than in the bake (a flashlight, one shot out).
 * - **Back to the bake.** A brick something marked (a lamp that came by, a look on its way to the next) takes its baked
 *   light again as soon as it is whole there: every stale brick is asked for once a change of what the bake can give.
 * - The coarse levels (open air) are always traced.
 */
import { NEAR_LAMP_WORDS, type NearLightChunkReader } from '@thirdlight/voxel';

import { CLUSTER_SPOT } from './cluster-build';
import type { VolumeLampSet } from './voxel-light-volume-lamps';
import { VOLUME_BRICK_M, VOLUME_BRICK_TEXELS, VOLUME_FACES, VOLUME_GLOW_EMITTER, VOLUME_LAMP_FLOATS, volumeEncode } from './voxel-light-volume-layout';
import type { NearBakedLight } from './voxel-near-baked-light';

/** Time a frame spends taking baked bricks (ms); eight at the least. */
const TAKE_MS = 1.5;
/**
 * The share of a brick's baked light from which a lamp's bounce there is told from none, and what surfaces send back of
 * a lamp's light (a lamp of the night still on by day changes next to nothing round it): the most it came to at 70
 * places of a city's streets and rooms, path traced with its lamps and without.
 */
const LAMP_TELLS_SHARE = 0.1;
const LAMP_SENT_BACK = 0.05;
/** A lamp whose strength stays between this share of what it was reckoned at and the whole is reckoned as before (one that flickers), and one that moved less than this (metres). */
const LAMP_HOLD_SHARE = 0.4;
const LAMP_HOLD_M = 0.25;
/** The least distance a lamp is taken to stand from a brick (metres). */
const LAMP_LEAST_M = 1;
/** How far a lamp may differ from the baked one and be the same: metres, and the share of its colour. */
const LAMP_NEAR_M = 0.05;
const LAMP_NEAR_SHARE = 0.03;

/** What it reads and writes of a brick. */
export interface VolumeBakedBrick {
  readonly level: number;
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  slot: number;
  updates: number;
  samples: number;
  variance: number;
  published: boolean;
  /** {@link NearBakedLight.epoch}, with the lamps', it was last asked for at (absent: never). */
  asked?: number;
  /** The bake whose light it was given whole. */
  baked?: string;
  /** Its slot holds that light still: nothing was traced into it since. */
  held?: boolean;
}

export interface VolumeBakedHost<B> {
  /** The world's near light at the level drawn (null: none is drawn). */
  near(): NearBakedLight | null;
  readonly bricks: { values(): Iterable<B> };
  readonly stale: Iterable<B>;
  /** A slot's words written, and what the brick before kept of the sun there forgotten. */
  write(slot: number, words: Uint32Array): void;
  /** Its light is read from the next frame on. */
  first(b: B): void;
  /** It is settled, its whole history had (`updates` of it). */
  settled(b: B): void;
  /** It is to be traced again, from what it holds. */
  again(b: B): void;
}

/** How much of the light all round a lamp is taken to send out: a spot's cone, twice over as it falls on one place. */
function lampShare(d: ArrayLike<number>, o: number): number {
  return (d[o + 11]! & 3) === CLUSTER_SPOT ? Math.min(1, 1 - d[o + 15]!) : 1;
}

/** The lamps by which the light now is not the baked: x, y, z, reach (metres) and strength (its brightest colour × intensity) of each on now and not in the bake as it is, and of each in it that is not on. */
export function lampsUnlike(baked: ArrayLike<number>, now: Pick<VolumeLampSet, 'data' | 'count'>, meets: (x: number, y: number, z: number, r: number) => boolean): number[][] {
  const W = NEAR_LAMP_WORDS;
  const cell = (x: number, y: number, z: number): string => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  const at = new Map<string, number[]>();
  for (let i = 0; i * W < baked.length; i++) {
    const k = cell(baked[i * W]!, baked[i * W + 1]!, baked[i * W + 2]!);
    at.set(k, [...(at.get(k) ?? []), i]);
  }
  const out: number[][] = [];
  const lit = new Set<number>();
  const L = VOLUME_LAMP_FLOATS;
  for (let j = 0; j < now.count; j++) {
    const o = j * L;
    const d = now.data;
    // The glow of the world's own cells is the bake's too, and changes with an edit alone.
    if ((d[o + 11]! & VOLUME_GLOW_EMITTER) !== 0) continue;
    const near = (i: number): boolean => {
      const b = i * W;
      if ([0, 1, 2, 3].some((k) => Math.abs(baked[b + k]! - d[o + k]!) > LAMP_NEAR_M)) return false;
      const most = Math.max(baked[b + 4]!, baked[b + 5]!, baked[b + 6]!);
      return [0, 1, 2].every((k) => Math.abs(baked[b + 4 + k]! - d[o + 4 + k]!) <= LAMP_NEAR_SHARE * most && Math.abs(baked[b + 7 + k]! - d[o + 8 + k]!) <= LAMP_NEAR_M);
    };
    let found = -1;
    const steps = [0, 1, 2].map((k) => [0, -1, 1].filter((v) => v === 0 || Math.floor(d[o + k]! + v * LAMP_NEAR_M) !== Math.floor(d[o + k]!)));
    for (const dx of steps[0]!) for (const dy of steps[1]!) for (const dz of steps[2]!) if (found < 0) {
      found = at.get(cell(d[o]! + dx * LAMP_NEAR_M, d[o + 1]! + dy * LAMP_NEAR_M, d[o + 2]! + dz * LAMP_NEAR_M))?.find((i) => !lit.has(i) && near(i)) ?? -1;
    }
    if (found >= 0) lit.add(found);
    else out.push([d[o]!, d[o + 1]!, d[o + 2]!, d[o + 3]!, Math.max(d[o + 4]!, d[o + 5]!, d[o + 6]!) * lampShare(d, o)]);
  }
  for (let i = 0; i * W < baked.length; i++) {
    const [x, y, z, r] = [0, 1, 2, 3].map((k) => baked[i * W + k]!) as [number, number, number, number];
    if (!lit.has(i) && meets(x, y, z, r)) out.push([x, y, z, r, Math.max(baked[i * W + 4]!, baked[i * W + 5]!, baked[i * W + 6]!)]);
  }
  return out;
}

export class VolumeBaked<B extends VolumeBakedBrick> {
  private bake: string | null = null;
  private near: NearBakedLight | null = null;
  private epoch = 0;
  private seen = -1;
  private lamps: readonly (readonly number[])[] = [];
  private lampKey: string | null = null;
  /** Bricks still to be asked for since the bake came: those settled without it too. */
  private queue: B[] = [];
  private queueAt = -1;
  private readonly light = new Float32Array(VOLUME_BRICK_TEXELS * 3);
  private readonly words = new Uint32Array(VOLUME_BRICK_TEXELS);
  readonly stats = { taken: 0, started: 0, takeMs: 0 };

  constructor(private readonly host: VolumeBakedHost<B>) {}

  /** The lamps the light is lived by now are others: which of them the bake does not know. */
  private lampsNow(set: VolumeLampSet, windows: ReadonlyArray<readonly [readonly number[], readonly number[]]>): void {
    // (The windows' boxes are in it: a baked lamp is missed only where they lie.)
    const key = `${this.bake ?? ''}|${set.key}|${windows.map((w) => w.join()).join()}`;
    if (key === this.lampKey) return;
    this.lampKey = key;
    const meets = (x: number, y: number, z: number, r: number): boolean => windows.some(([lo, hi]) => x + r >= lo[0]! && y + r >= lo[1]! && z + r >= lo[2]! && x - r <= hi[0]! && y - r <= hi[1]! && z - r <= hi[2]!);
    const next = lampsUnlike(this.near?.bake?.nearLamps ?? [], set, meets);
    // A flame's flicker and a sway change nothing here: each is reckoned at the most it was, until it is far from that.
    const held = this.lamps;
    let same = next.length === held.length;
    for (const [i, l] of next.entries()) {
      const h = held[i];
      if (h !== undefined && l[4]! <= h[4]! && l[4]! >= h[4]! * LAMP_HOLD_SHARE && l[3] === h[3] && [0, 1, 2].every((k) => Math.abs(l[k]! - h[k]!) <= LAMP_HOLD_M)) next[i] = h as number[];
      else same = false;
    }
    if (same) return;
    this.lamps = next;
    this.epoch++;
  }

  /** Whether the lamps the bake does not know change the light of a brick that holds `level` of it. */
  private lampLit(b: B, level: number): boolean {
    let sum = 0;
    for (const l of this.lamps) {
      let d2 = 0;
      const at = [b.bx, b.by, b.bz];
      for (let a = 0; a < 3; a++) {
        const lo = at[a]! * VOLUME_BRICK_M;
        const d = Math.max(0, lo - l[a]!, l[a]! - lo - VOLUME_BRICK_M);
        d2 += d * d;
      }
      const r2 = l[3]! ** 2;
      if (d2 >= r2) continue;
      const end = 1 - (d2 / r2) ** 2;
      sum += (l[4]! * end * end) / Math.max(LAMP_LEAST_M ** 2, d2);
    }
    return sum * LAMP_SENT_BACK > LAMP_TELLS_SHARE * level;
  }

  /** Once a frame, before the update lists what is stale. `cap`: the updates of a brick's whole history; `all`: take what there is, however long it takes. */
  frame(lamps: VolumeLampSet, windows: ReadonlyArray<readonly [readonly number[], readonly number[]]>, cap: number, all = false): void {
    const near = this.host.near();
    const bake = near?.bake?.id ?? null;
    if (near !== this.near || bake !== this.bake) {
      this.near = near;
      this.bake = bake;
      this.epoch++;
      this.queue = bake === null ? [] : [...this.host.bricks.values()].filter((b) => b.level === 0);
      // What an earlier bake gave is lit live until this one's comes (or for good).
      for (const b of this.host.bricks.values()) if (b.baked !== undefined && b.baked !== bake) {
        delete b.baked;
        this.host.again(b);
      }
    }
    if (near === null || bake === null) return;
    this.lampsNow(lamps, windows);
    if (near.epoch !== this.seen) {
      this.seen = near.epoch;
      this.epoch++;
      // What came otherwise than it was baked: the light round it is lit live from the baked.
      const strange = near.strange();
      if (strange.length > 0) for (const b of this.host.bricks.values()) {
        if (b.baked !== undefined && strange.some(([x, y, z]) => Math.abs((b.bx >> 3) - x) <= 1 && Math.abs((b.by >> 3) - y) <= 1 && Math.abs((b.bz >> 3) - z) <= 1)) this.host.again(b);
      }
    }
    const t0 = performance.now();
    let n = 0;
    const more = (): boolean => all || (++n & 7) !== 0 || performance.now() - t0 < TAKE_MS;
    for (const b of this.host.stale) {
      if (b.level !== 0 || b.slot < 0) continue;
      if (b.asked === this.epoch) {
        // Marked since it was given its light, by what changes nothing of it (a lamp that flickers or passes, light that was followed).
        if (b.baked !== bake) continue;
        if (b.held === true) {
          this.whole(b, cap);
          continue;
        }
      }
      if (this.take(b, near, cap) === true && !more()) return this.took(t0);
    }
    if (this.queueAt !== this.epoch) {
      this.queueAt = this.epoch;
      let kept = 0;
      let going = true;
      for (const b of this.queue) {
        if (going && (b.slot < 0 || b.baked === bake)) continue;
        // One the bake has nothing for (its chunk may not be read yet) is asked for again when that changes.
        const got = going ? this.take(b, near, cap) : null;
        if (got === null) this.queue[kept++] = b;
        else if (got && !more()) {
          going = false;
          this.queueAt = -1;
        }
      }
      this.queue.length = kept;
    }
    if (n > 0) this.took(t0);
  }

  private took(t0: number): void {
    this.stats.takeMs = performance.now() - t0;
  }

  /** Gives `b` what the bake has for it: whether anything was written (null: the bake has nothing for it). */
  private take(b: B, near: NearBakedLight, cap: number): boolean | null {
    b.asked = this.epoch;
    const r = near.brick(b.bx, b.by, b.bz);
    if (r === null) return null;
    const whole = r.whole && !this.lampLit(b, r.chunk.level(r.index));
    // One that is lit by itself goes on from there.
    if (!whole) delete b.baked;
    if (!whole && (b.published || b.updates > 0)) return false;
    this.write(b.slot, r.chunk, r.index);
    this.host.first(b);
    if (!whole) {
      this.stats.started++;
      return true;
    }
    b.baked = this.bake!;
    b.held = true;
    this.whole(b, cap);
    this.stats.taken++;
    return true;
  }

  /** It holds its baked light: its whole history had. */
  private whole(b: B, cap: number): void {
    b.updates = cap;
    b.samples = Math.max(b.samples, cap);
    b.variance = 1 / Math.max(1, cap);
    this.host.settled(b);
  }

  private write(slot: number, chunk: NearLightChunkReader, index: number): void {
    const { light, words } = this;
    chunk.read(index, light);
    for (let i = 0; i < words.length; i++) words[i] = chunk.holds(index, Math.floor(i / VOLUME_FACES)) ? volumeEncode(light[i * 3]!, light[i * 3 + 1]!, light[i * 3 + 2]!) : 0;
    this.host.write(slot, words);
  }

  /** What it does (diagnostics). */
  get state(): { readonly bake: string | null; readonly taken: number; readonly started: number; readonly takeMs: number; readonly lampsLive: number; readonly waiting: number; readonly chunks: number; readonly bytes: number } {
    return { bake: this.bake, ...this.stats, lampsLive: this.lamps.length, waiting: this.queue.length, chunks: this.near?.stats.chunks ?? 0, bytes: this.near?.bytes ?? 0 };
  }
}
