/**
 * The voxel material pool across quality levels: a level change never
 * leaves the surfaces without arrays, and never throws resident textures
 * away to fetch them again at once.
 *
 * A level names the pool's largest slot edge and its memory (its target).
 * The same target: nothing happens. Slots no larger than the arrays' edge
 * now: the pool is kept, the table capped at the level's edge (the slots
 * keep their levels, the finer ones stay written for a switch back), more
 * memory at that edge adds slots in place. Larger slots: a second pool is
 * made at the target and fills beside the drawn one through the same write
 * queue, with the frame's whole upload slice (tails first, nearest first,
 * in bands), while the drawn one is held as it is; when every texture the
 * new pool wants has its tail in, the surfaces are given it and the old
 * arrays let go. Arrays kept past a smaller level's memory are replaced the
 * same way, in the background: a pool made at the target fills, then takes
 * over. While both are held their bytes count together in the memory
 * report's voxelMaterials row.
 */
import { voxelPoolSlots } from '@thirdlight/project-model';

import type { LevelCopyRenderer } from './region-texture';
import type { VoxelMaterialPool } from './voxel-material-pool';
import type { ResidencyUse } from './voxel-material-residency';
import type { PictureSight, SightView } from './voxel-material-sight';

/** What a quality level asks of the pool: its largest slot edge (texels), memory (bytes) and the device's layers. */
export interface PoolTarget {
  readonly slotEdge: number;
  readonly budget: number;
  readonly layers: number;
}

/** Slots a map at an edge under a target's memory. */
export function poolSlotsAt(t: PoolTarget): (edge: number) => number {
  return (edge) => voxelPoolSlots(t.budget, edge, 1, t.layers);
}

const keyOf = (t: PoolTarget): string => `${t.slotEdge}:${t.budget}:${t.layers}`;

export class MaterialPoolSwitch {
  /** The pool drawn (null: none made yet). */
  pool: VoxelMaterialPool | null = null;
  /** The pool filling beside it for another target (null: none). */
  fill: VoxelMaterialPool | null = null;
  private target: PoolTarget | null = null;
  private key = '';
  /** The target the drawn pool was made at (a pool kept across levels is not shrunk past its own memory). */
  private drawnKey = '';
  /** Pools made (the first, a remake of one not drawn from yet, and each fill). */
  pools = 0;
  /** Fills begun: for larger slots or memory, and to shrink arrays kept past a smaller level's memory. */
  fills = 0;
  shrinks = 0;

  constructor(private readonly make: (t: PoolTarget) => VoxelMaterialPool) {}

  /** The level's target, read every frame: what changes when it differs from the last (see the header). */
  aim(t: PoolTarget): void {
    const key = keyOf(t);
    if (key === this.key && this.pool !== null) return;
    this.key = key;
    this.target = t;
    // A fill toward another target is let go; the drawn pool takes the new target as below.
    this.fill?.dispose();
    this.fill = null;
    const p = this.pool;
    // Nothing written yet: nothing is drawn from it, so it is simply made again at the target.
    if (p === null || !p.written) {
      p?.dispose();
      this.pool = this.made(t);
      this.drawnKey = key;
      return;
    }
    p.hold(false);
    const edge = p.edgeFor(t.slotEdge);
    if (edge > p.slotEdge) {
      p.capTo(null);
      this.begin(t);
      return;
    }
    p.capTo(edge < p.slotEdge ? edge : null);
    p.retarget(t.slotEdge, poolSlotsAt(t), t.budget, t.layers);
  }

  /**
   * One frame: the drawn pool's (held while a fill runs) and the fill's, the fill given the whole upload slice; a pool
   * kept past the target's memory begins its replacement. True when the fill took over this frame (the surfaces are to
   * be given the new arrays and every value).
   */
  frame(renderer: LevelCopyRenderer | null, eye: readonly number[], velocity: readonly number[], uses: readonly ResidencyUse[], now: number, uploadBytes: number, sight: PictureSight | null = null, views: readonly SightView[] | null = null): boolean {
    const p = this.pool;
    if (p === null) return false;
    if (this.fill === null && this.target !== null && this.drawnKey !== this.key && p.bytes > this.target.budget) {
      this.shrinks++;
      this.begin(this.target);
    }
    p.frame(renderer, eye, velocity, uses, now, uploadBytes, sight, views);
    const f = this.fill;
    if (f === null) return false;
    f.frame(renderer, eye, velocity, uses, now, uploadBytes, sight, views);
    if (!f.tailsIn()) return false;
    p.dispose();
    this.pool = f;
    this.fill = null;
    this.drawnKey = this.key;
    return true;
  }

  /** Bytes both pools hold on the GPU, and the fill's alone (transient: let go when it takes over or is cancelled). */
  get bytes(): number {
    return (this.pool?.bytes ?? 0) + this.transientBytes;
  }

  get transientBytes(): number {
    return this.fill?.bytes ?? 0;
  }

  private begin(t: PoolTarget): void {
    this.fills++;
    this.fill = this.made(t);
    this.pool!.hold(true);
  }

  private made(t: PoolTarget): VoxelMaterialPool {
    this.pools++;
    return this.make(t);
  }

  dispose(): void {
    this.pool?.dispose();
    this.fill?.dispose();
    this.pool = null;
    this.fill = null;
    this.key = '';
  }
}
