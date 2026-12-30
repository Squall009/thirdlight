/**
 * Which slot class each albedo texture of the material pool holds: the model
 * textures' planner (`planMipLevels`, texture-budget.ts) over the
 * residency's ranked sets, under the pool's memory.
 *
 * Two slot classes for the albedo: a quarter-edge slot is the base (every
 * texture holding any slot holds one: one albedo array the far shade and the
 * near surface past the fade read), and a full-edge slot of each of the three
 * maps (albedo, normal, ORM) is a promotion. A slot reserves its whole chain,
 * so a candidate's two steps cost a slot each: from its mean to the quarter
 * class the quarter slot's bytes, from there to the full class the full
 * slots' bytes over the three maps. Every texture is handed its quarter step
 * before any is promoted (all want the full class: the planner's rounds give
 * the furthest below its want first), and the promotions go nearest first;
 * a texture held at full size ranks as if {@link VOXEL_LEVEL_HYSTERESIS}
 * times nearer, so one walking past another moves class once. The quarter
 * class holds at most the device's array layers; past those, and past the
 * memory, textures draw their means.
 *
 * Arrays never shrink while drawn (their layers stay reserved): a class is
 * given more slots only while both arrays' layers, at the larger of what they
 * hold and what is planned, fit the memory, so the pool never holds more than
 * it. Pure: the pool applies the plan (a demotion frees its slots at once, a
 * promotion loads its full slots and the table switches at their last band).
 */
import { planMipLevels, type MipCandidate } from './texture-budget';

/** Metres within which a texture's use is near: the ready flag waits for these, and the full class's normal and ORM draw whole within it. */
export const VOXEL_POOL_NEAR_METRES = 64;

/**
 * The share past the near distance over which a set's normal fades to flat and its ORM to its mean (the near surface
 * reads the full class no further); and how much nearer a texture held at full size ranks for keeping it.
 */
export const VOXEL_LEVEL_HYSTERESIS = 1.5;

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

interface MutableMipCandidate {
  id: string;
  readonly levelBytes: [number, number, number];
  tail: number;
  resident: number;
  wanted: number;
  copies: number;
  weight: number;
  key: number;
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
  private readonly idCache = new Map<number, string>();
  private readonly sharedLevelBytes: [number, number, number] = [0, 0, 0];
  private readonly candidatePool: MutableMipCandidate[] = [];
  private readonly candidatesScratch: MipCandidate[] = [];
  private readonly byNeedScratch: MutableMipCandidate[] = [];
  private readonly fullListScratch: number[] = [];
  private readonly quarterListScratch: number[] = [];

  /** A frame's plan over the ranked textures (nearest first). */
  plan(sets: readonly ClassSet[], room: ClassRoom): void {
    const held = this.full;
    const prevQuarter = this.quarter;
    const count = Math.min(sets.length, Math.max(0, room.maxLayers));
    const levelBytes = this.sharedLevelBytes;
    levelBytes[0] = room.fullBytes;
    levelBytes[1] = room.quarterBytes;
    levelBytes[2] = 0;
    const candidates = this.candidatesScratch;
    candidates.length = count;
    const byNeed = this.byNeedScratch;
    byNeed.length = count;
    for (let i = 0; i < count; i++) {
      const s = sets[i]!;
      let id = this.idCache.get(s.key);
      if (id === undefined) {
        id = String(s.key);
        this.idCache.set(s.key, id);
      }
      let c = this.candidatePool[i];
      if (c === undefined) {
        c = { id, levelBytes, tail: 2, resident: 2, wanted: 0, copies: 1, weight: 0, key: s.key };
        this.candidatePool[i] = c;
      }
      const isFull = held.has(s.key);
      c.id = id;
      c.key = s.key;
      c.resident = isFull ? 0 : prevQuarter.has(s.key) ? 1 : 2;
      c.weight = -s.distance / (isFull ? VOXEL_LEVEL_HYSTERESIS : 1);
      candidates[i] = c;
      byNeed[i] = c;
    }
    const target = planMipLevels(candidates, room.budgetBytes).target;
    // Kept by need: the least needed last, so the array check below takes back from the end.
    byNeed.sort((a, b) => b.weight - a.weight);
    const full = this.fullListScratch;
    const quarter = this.quarterListScratch;
    full.length = 0;
    quarter.length = 0;
    for (let i = 0; i < count; i++) {
      const c = byNeed[i]!;
      const t = target.get(c.id)!;
      if (t === 0) full.push(c.key);
      if (t <= 1) quarter.push(c.key);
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
