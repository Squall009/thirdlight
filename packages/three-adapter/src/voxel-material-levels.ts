/**
 * Which slot class each albedo texture of the material pool holds, from the
 * residency's ranked sets, under the pool's memory.
 *
 * Two slot classes for the albedo: a quarter-edge slot is the base (every
 * texture holding any slot holds one: one albedo array the far shade and the
 * near surface past the fade read), and a full-edge slot of each of the three
 * maps (albedo, normal, ORM) is a promotion. A slot reserves its whole chain,
 * so a texture's two steps cost a slot each: from its mean to the quarter
 * class the quarter slot's bytes, from there to the full class the full
 * slots' bytes over the three maps. What is drawn is served before what only
 * stays; of each, every texture is handed its quarter step before any is
 * promoted, and the promotions go nearest first;
 * a texture held at full size ranks as if {@link VOXEL_LEVEL_HYSTERESIS}
 * times nearer, so one walking past another moves class once. Only a texture
 * used within reach is promoted (`reachMetres`): nothing reads the full class
 * past it, and however much memory there is, a full set is tens of megabytes
 * read, transcoded and sent while pictures are drawn. One whose full slots are
 * filled keeps them while there is room, drawn or not: that is paid for. The quarter
 * class holds at most the device's array layers; past those, and past the
 * memory, textures draw their means.
 *
 * Arrays never shrink while drawn (their layers stay reserved): a class is
 * given more slots only while both arrays' layers, at the larger of what they
 * hold and what is planned, fit the memory, so the pool never holds more than
 * it. Pure: the pool applies the plan (a demotion frees its slots at once, a
 * promotion loads its full slots and the table switches at their last band).
 */
import { DRAWN_NO_MORE_METRES } from './voxel-material-residency';

/** Metres within which a texture's use is near: the ready flag waits for these, and the full class's normal and ORM draw whole within it. */
export const VOXEL_POOL_NEAR_METRES = 64;

/**
 * The share past the near distance over which a set's normal fades to flat and its ORM to its mean (the near surface
 * reads the full class no further); and how much nearer a texture held at full size ranks for keeping it.
 */
export const VOXEL_LEVEL_HYSTERESIS = 1.5;

/** Seconds a set's full slots may take to come in, and the metres they are asked for ahead at least. */
const FULL_COMES_S = 3;
const FULL_AHEAD_METRES = 32;
/** The fastest an eye goes there (metres a second): a faster one was put somewhere else. */
const FULL_AHEAD_SPEED = 60;

/**
 * How near a set's use has to be for its full slots to be loaded (metres), the eye going `speed` metres a second: as far
 * as they are read, and the way it goes while they come in.
 */
export function fullClassReach(speed: number): number {
  return VOXEL_POOL_NEAR_METRES * VOXEL_LEVEL_HYSTERESIS + Math.max(FULL_AHEAD_METRES, Math.min(speed, FULL_AHEAD_SPEED) * FULL_COMES_S);
}

/** Seconds of its way ahead an eye's textures are made sharp for, going `speed` metres a second (0: it was put somewhere else, and goes nowhere). */
export function secondsAhead(speed: number): number {
  return speed <= FULL_AHEAD_SPEED ? FULL_COMES_S : 0;
}

/** The array layers a pool asks for at most where the device says nothing (project-model, where the memory table clamps to it). */
export { VOXEL_POOL_MAX_LAYERS } from '@thirdlight/project-model';

/** Levels the quarter class's slots sit below the full class's (its edge a quarter of theirs). */
export const VOXEL_QUARTER_LEVELS = 2;

/** A slot class a texture holds: none (its mean), the quarter albedo, or the quarter albedo and the three full maps. */
export type SlotClass = 'mean' | 'quarter' | 'full';

/** One ranked albedo texture as the plan reads it. */
export interface ClassSet {
  readonly key: number;
  /** Metres from the eye's path to its nearest use (the residency's rank). */
  readonly distance: number;
  /** Whether its full albedo slot is filled: it keeps the class out of reach (absent: not). */
  readonly filled?: boolean;
}

/** What the plan is given of the pool: its memory, a slot of each class, the device's layers and the arrays' layers now. */
export interface ClassRoom {
  readonly budgetBytes: number;
  /** Bytes one quarter albedo slot reserves (its whole chain). */
  readonly quarterBytes: number;
  /** Bytes one full set reserves: a full slot of each of the three maps. */
  readonly fullBytes: number;
  /** The most layers either array may hold (the device's). */
  readonly maxLayers: number;
  /** The most layers a full array may hold (what one array's bytes allow; absent: {@link maxLayers}). */
  readonly fullMaxLayers?: number;
  /** Metres within which a set's use asks for its full slots ({@link fullClassReach}; absent: any does). */
  readonly reachMetres?: number;
  /** Layers the quarter array and the largest full array hold now (made or growing): reserved whatever the plan. */
  readonly quarterLayers: number;
  readonly fullLayers: number;
}

/**
 * Bytes of a slot of `edge` texels with its whole chain in 16-byte 4×4 blocks (BC7's), before its format is known:
 * the same count an array of that format reserves a layer, so a plan made before a file is read holds after.
 */
export function slotBytesAt(edge: number): number {
  let n = 0;
  for (let e = Math.max(1, edge); ; e >>>= 1) {
    n += Math.ceil(e / 4) ** 2 * 16;
    if (e === 1) return n;
  }
}

/** What is asked for is handed out first, then what is only kept: of each the quarter slots before any full ones. */
const HANDED = ['asked', 'kept'] as const;

/** Whether a class's slots are asked for, only kept while there is room, or neither. */
type Asks = 'asked' | 'kept' | 'no';

/** A ranked texture as one frame's plan holds it. */
interface Candidate {
  key: number;
  /** Its distance, one held at full size the hysteresis nearer. */
  need: number;
  quarter: Asks;
  full: Asks;
  gets: SlotClass;
}

/** Whether `held` holds the keys of `list` (none of them twice) and no other. */
function holdsOnly(held: ReadonlySet<number>, list: readonly number[]): boolean {
  if (held.size !== list.length) return false;
  for (let i = 0; i < list.length; i++) if (!held.has(list[i]!)) return false;
  return true;
}

export class MaterialClasses {
  private full: ReadonlySet<number> = new Set();
  private quarter: ReadonlySet<number> = new Set();
  private readonly candidatePool: Candidate[] = [];
  private readonly byNeedScratch: Candidate[] = [];
  private readonly fullListScratch: number[] = [];
  private readonly quarterListScratch: number[] = [];

  /** A frame's plan over the ranked textures (nearest first). */
  plan(sets: readonly ClassSet[], room: ClassRoom): void {
    const held = this.full;
    const prevQuarter = this.quarter;
    const count = Math.min(sets.length, Math.max(0, room.maxLayers));
    const reach = room.reachMetres ?? Infinity;
    const byNeed = this.byNeedScratch;
    byNeed.length = count;
    for (let i = 0; i < count; i++) {
      const s = sets[i]!;
      const c = (this.candidatePool[i] ??= { key: 0, need: 0, quarter: 'no', full: 'no', gets: 'mean' });
      const isFull = held.has(s.key);
      const near = s.distance <= (isFull ? reach * VOXEL_LEVEL_HYSTERESIS : reach);
      c.key = s.key;
      c.need = s.distance / (isFull ? VOXEL_LEVEL_HYSTERESIS : 1);
      c.quarter = s.distance < DRAWN_NO_MORE_METRES ? 'asked' : prevQuarter.has(s.key) ? 'kept' : 'no';
      // (Of what is drawn no more only what it holds is kept, however far the slots are handed out.)
      c.full = near && c.quarter === 'asked' ? 'asked' : isFull && s.filled === true ? 'kept' : 'no';
      c.gets = 'mean';
      byNeed[i] = c;
    }
    byNeed.sort((a, b) => a.need - b.need || a.key - b.key);
    let left = room.budgetBytes;
    for (const how of HANDED) {
      for (let i = 0; i < count && left >= room.quarterBytes; i++) {
        const c = byNeed[i]!;
        if (c.quarter !== how) continue;
        c.gets = 'quarter';
        left -= room.quarterBytes;
      }
      for (let i = 0; i < count && left >= room.fullBytes; i++) {
        const c = byNeed[i]!;
        if (c.full !== how || c.gets !== 'quarter') continue;
        c.gets = 'full';
        left -= room.fullBytes;
      }
    }
    // Kept by need: the least needed last, so the array check below takes back from the end.
    const full = this.fullListScratch;
    const quarter = this.quarterListScratch;
    full.length = 0;
    quarter.length = 0;
    for (let i = 0; i < count; i++) {
      const c = byNeed[i]!;
      if (c.gets === 'full') full.push(c.key);
      if (c.gets !== 'mean') quarter.push(c.key);
    }
    // One array holds only so many full slots, however much memory is left: the least needed keep their quarter.
    if (room.fullMaxLayers !== undefined && full.length > room.fullMaxLayers) full.length = Math.max(0, room.fullMaxLayers);
    // Only what the arrays do not hold yet is taken back: their layers are spent whatever is planned in them.
    while (Math.max(quarter.length, room.quarterLayers) * room.quarterBytes + Math.max(full.length, room.fullLayers) * room.fullBytes > room.budgetBytes) {
      if (full.length > room.fullLayers) full.pop();
      else if (quarter.length <= room.quarterLayers) break;
      else {
        // The least needed texture leaves: its full class with it when it holds one.
        const k = quarter.pop()!;
        const idx = full.indexOf(k);
        if (idx >= 0) full.splice(idx, 1);
      }
    }
    if (!holdsOnly(held, full)) this.full = new Set(full);
    if (!holdsOnly(prevQuarter, quarter)) this.quarter = new Set(quarter);
  }

  /** A texture's class as of the last plan. */
  classOf(key: number): SlotClass {
    return this.full.has(key) ? 'full' : this.quarter.has(key) ? 'quarter' : 'mean';
  }

  /** Textures planned the quarter class (the full ones among them), and the full class. */
  get quarterCount(): number {
    return this.quarter.size;
  }

  get fullCount(): number {
    return this.full.size;
  }
}
