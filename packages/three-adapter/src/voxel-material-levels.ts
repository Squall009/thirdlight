/**
 * Which levels each texture of a material pool's map holds: the model
 * textures' planner (`planMipLevels`, texture-budget.ts) over the
 * residency's ranked sets, under the map's memory.
 *
 * One slot class a map: a slot reserves its whole chain, so a set's cost is
 * its slot (the step from its mean to its smallest level) and a finer level
 * inside the slot costs nothing more. A second, quarter-edge class would hold
 * more sets in the same memory, but every program reading the sets is at the
 * texture-unit budget already (voxel-texture-units.test.ts). What a level by
 * need saves here is upload: a set used within the near distance wants its
 * file's finest level, one further away a quarter of its edge
 * ({@link VOXEL_FAR_LEVELS} levels coarser), so its load reads and writes
 * the tail and the levels up to that alone, and the finer ones only when it
 * comes near. A set once held at full size stays so until its use passes the
 * near distance by {@link VOXEL_LEVEL_HYSTERESIS} (a walker at the line reads
 * them once); levels written are never dropped while the set keeps its slot.
 * The tail (the levels of the write queue's tail edge and less) is always
 * read: it is coarser than any level asked for.
 */
import { planMipLevels, type MipCandidate } from './texture-budget';

/** Levels a set used beyond the near distance is held below its file's finest: a quarter of its edge. */
export const VOXEL_FAR_LEVELS = 2;

/** A set held at full size keeps it until its use lies this many times the near distance away. */
export const VOXEL_LEVEL_HYSTERESIS = 1.5;

/** One ranked set of a map as the plan reads it. Levels are the slot's (0: its edge). */
export interface LevelSet {
  readonly key: number;
  /** Metres from the eye's path to its nearest use (the residency's rank). */
  readonly distance: number;
  /** The finest slot level its file fills (0 until its file is opened). */
  readonly finest: number;
  /** The finest slot level written now (the slot's levels when none is, or it holds no slot). */
  readonly written: number;
}

export class MaterialLevels {
  /** The sets held at full size (within the near distance, or not yet past it by the hysteresis). */
  private full = new Set<number>();
  /** Each planned set's level, and the level it asked for. */
  private readonly target = new Map<number, number>();
  private readonly wantedOf = new Map<number, number>();

  /**
   * A frame's plan for a map of `slots` slots of `slotBytes` each (0: the format not known yet) holding `levels`
   * levels: every set's level from the planner under the map's memory.
   */
  plan(sets: readonly LevelSet[], levels: number, slotBytes: number, slots: number, nearMetres: number): void {
    const full = new Set<number>();
    for (const s of sets) if (s.distance <= nearMetres || (this.full.has(s.key) && s.distance <= nearMetres * VOXEL_LEVEL_HYSTERESIS)) full.add(s.key);
    this.full = full;
    this.target.clear();
    this.wantedOf.clear();
    if (levels <= 0) return;
    // A slot level past the smallest stands for the set's mean (no slot): the step from it is the whole chain's bytes.
    const levelBytes = new Array<number>(levels + 1).fill(0);
    levelBytes[levels - 1] = slotBytes;
    const candidates: MipCandidate[] = sets.map((s) => {
      const wanted = Math.min(levels - 1, s.finest + (full.has(s.key) ? 0 : VOXEL_FAR_LEVELS));
      this.wantedOf.set(s.key, wanted);
      return { id: String(s.key), levelBytes, tail: levels, resident: Math.min(levels, s.written), wanted, copies: 1, weight: -s.distance };
    });
    const p = planMipLevels(candidates, slotBytes * slots);
    for (const s of sets) this.target.set(s.key, p.target.get(String(s.key))!);
  }

  /**
   * The finest slot level a set's load reads: its planned level; a set the plan gives no slot to (its residency's
   * ranking held it one all the same) its asked level; a set not planned (not ranked yet) its full size.
   */
  levelOf(key: number, levels: number): number {
    const t = this.target.get(key);
    if (t === undefined) return 0;
    return t < levels ? t : (this.wantedOf.get(key) ?? 0);
  }

  /** Whether a set is held at full size now. */
  isFull(key: number): boolean {
    return this.full.has(key);
  }
}
