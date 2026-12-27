/** When a game page makes and shows the batches of voxel draws the simulation sends (voxel-world-draws.ts). */
import { frameArbiter } from '@thirdlight/shared';
import { type ChunkDrawBatch, NO_RELIEF } from '@thirdlight/voxel';
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { gpuPassHides } from './gpu-pass-hides';
import { VoxelChunkView } from './voxel-chunk-view';
import type { VoxelGridRenderer } from './voxel-grid-store';
import { VoxelWorldDraws } from './voxel-world-draws';

const FRAME_MS = 1000 / 60;

describe('voxel batches on a page whose frames are shown', () => {
  const clock = { currentTime: 0 };
  let ticks: FrameRequestCallback[] = [];
  let draws: VoxelWorldDraws;

  beforeEach(() => {
    clock.currentTime = 0;
    ticks = [];
    vi.stubGlobal('document', { timeline: clock });
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => ticks.push(f));
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    // Nothing of it takes any time.
    vi.spyOn(performance, 'now').mockReturnValue(0);
    frameArbiter.setInterval(FRAME_MS);
    frameArbiter.shown(0);
    const scene = new THREE.Scene();
    draws = new VoxelWorldDraws({ scene: () => scene, renderer: () => ({ backend: {}, initTexture: () => undefined }) as unknown as VoxelGridRenderer, report: () => undefined });
  });
  afterEach(() => {
    draws.dispose();
    frameArbiter.held();
    frameArbiter.setInterval(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  /** The display's next frame. */
  const frame = (): void => {
    clock.currentTime += FRAME_MS;
    for (const f of ticks.splice(0)) f(clock.currentTime);
  };
  const batch = (edit = false): ChunkDrawBatch => ({ world: 'w', edge: 32, chunks: [], swaps: edit ? [{ groups: [1], sections: 1, chunks: 0, ms: 1, mainMs: 0 }] : [], sentAt: 0, joinMs: 0 });

  it('shows one at once while the frame has the time, and lets it wait where other work took it', () => {
    draws.receive(batch());
    expect(draws.stats()).toMatchObject({ applied: 1, waiting: 0 });
    // A zone's plants and copies took all this frame has.
    frameArbiter.took('scatterBuild', FRAME_MS);
    draws.receive(batch());
    expect(draws.stats()).toMatchObject({ applied: 1, waiting: 1 });
    frame();
    expect(draws.stats()).toMatchObject({ applied: 2, waiting: 0 });
  });

  it('shows what the player edited in the same frame all the same, and what came before it', () => {
    frameArbiter.took('scatterBuild', FRAME_MS);
    draws.receive(batch());
    expect(draws.stats()).toMatchObject({ applied: 0, waiting: 1 });
    draws.receive(batch(true));
    expect(draws.stats()).toMatchObject({ applied: 2, waiting: 0 });
  });

  it('draws near walls flat while a GPU measurement takes the carving away, and after it as they were', () => {
    const told = vi.spyOn(VoxelChunkView.prototype, 'setRelief');
    const relief = { n: 4, radius: 48 };
    const measured = (): void => {
      gpuPassHides.set(['relief']);
      expect(told).toHaveBeenLastCalledWith(NO_RELIEF);
      gpuPassHides.showAll();
    };
    draws.receive({ ...batch(true), relief });
    expect(told).toHaveBeenLastCalledWith(relief);
    measured();
    expect(told).toHaveBeenLastCalledWith(relief);
    draws.setRelief({ displace: false });
    measured();
    expect(told).toHaveBeenLastCalledWith(NO_RELIEF);
  });
});
