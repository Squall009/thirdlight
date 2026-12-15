/**
 * The voxel material pool's write queue: the decoded levels waiting to be
 * written into their slots, and the order and amount a frame writes. Kept
 * apart from the pool (voxel-material-pool.ts), which decides what is loaded
 * where; this decides how the loads' bytes land on frames.
 */
import type { VoxelTextureMap } from '@thirdlight/project-model';
import { VOXEL_TEXTURE_MAPS } from '@thirdlight/project-model';

/** A level waiting to be written into a slot of a map. */
export interface MaterialWrite {
  readonly map: VoxelTextureMap;
  readonly key: number;
  readonly slot: number;
  /** The load it belongs to (a write of a load let go is dropped). */
  readonly ask: number;
  readonly level: number;
  readonly data: Uint8Array;
}

export class MaterialWrites {
  private readonly queues = Object.fromEntries(VOXEL_TEXTURE_MAPS.map((m) => [m, [] as MaterialWrite[]])) as Record<VoxelTextureMap, MaterialWrite[]>;

  /** Writes waiting, every map. */
  get size(): number {
    return VOXEL_TEXTURE_MAPS.reduce((n, m) => n + this.queues[m].length, 0);
  }

  push(w: MaterialWrite): void {
    this.queues[w.map].push(w);
  }

  /** A slot let go: its waiting writes dropped. */
  dropSlot(map: VoxelTextureMap, slot: number): void {
    this.queues[map] = this.queues[map].filter((w) => w.slot !== slot);
  }

  /** Every write of a map dropped (its array made again or let go). */
  clear(map: VoxelTextureMap): void {
    this.queues[map] = [];
  }

  /**
   * Queued levels written within the frame's bytes (at least one), the maps taken in turn: `write` writes one and
   * returns its bytes (0: its load was let go, nothing written). The bytes written.
   */
  drain(budget: number, write: (w: MaterialWrite) => number): number {
    let spent = 0;
    for (let any = true; any && (spent === 0 || spent < budget); ) {
      any = false;
      for (const map of VOXEL_TEXTURE_MAPS) {
        const q = this.queues[map];
        const w = q[0];
        if (w === undefined || (spent > 0 && spent + w.data.byteLength > budget)) continue;
        q.shift();
        any = true;
        spent += write(w);
      }
    }
    return spent;
  }
}
