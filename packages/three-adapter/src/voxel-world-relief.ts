/**
 * How the near surfaces of a page's voxel worlds are carved: each world's as its simulation last asked (its relief),
 * unless the page draws them flat, or a GPU measurement does for a while. Switching derives and sends nothing again.
 */
import type { WebGPURenderer } from 'three/webgpu';
import { NO_RELIEF, type ReliefSettings } from '@thirdlight/voxel';

import type { GpuPassHide } from './gpu-pass-hides';
import type { VoxelChunkView } from './voxel-chunk-view';

/** What is asked of a world's draws here. */
interface CarvedWorld {
  readonly view: Pick<VoxelChunkView, 'setRelief' | 'reliefStats' | 'reliefTriangles'>;
  /** Its relief as last told (null: not yet). */
  relief: ReliefSettings | null;
}

export class WorldRelief {
  private flat = false;
  private measuredFlat = false;

  constructor(
    private readonly worlds: ReadonlyMap<string, CarvedWorld>,
    /** What is drawn changed. */
    private readonly changed: () => void,
  ) {}

  /** Its entry in the page's GPU measurement. */
  readonly pass: GpuPassHide = {
    category: 'relief',
    name: 'near voxel surfaces carved',
    present: () => [...this.worlds.values()].some((w) => (w.view.reliefStats()?.inView ?? 0) > 0),
    hide: (h) => {
      this.measuredFlat = h;
      this.carveAll();
    },
  };

  /** Whether surfaces are carved where their world asks for it (true, the default), or all drawn flat. */
  get displace(): boolean {
    return !this.flat;
  }

  set displace(on: boolean) {
    this.flat = !on;
    this.carveAll();
  }

  /** `w` was told its relief. */
  told(w: CarvedWorld, relief: ReliefSettings): void {
    w.relief = relief;
    this.carve(w);
  }

  /** The triangles the carved surfaces took in the last frame `renderer` drew (asked of the GPU: for a measuring run). */
  async triangles(renderer: WebGPURenderer | null): Promise<number> {
    if (renderer === null) return 0;
    const each = await Promise.all([...this.worlds.values()].map((w) => w.view.reliefTriangles(renderer)));
    return each.reduce((a, b) => a + b, 0);
  }

  private carveAll(): void {
    for (const w of this.worlds.values()) this.carve(w);
    this.changed();
  }

  private carve(w: CarvedWorld): void {
    w.view.setRelief(this.flat || this.measuredFlat ? NO_RELIEF : (w.relief ?? NO_RELIEF));
  }
}
