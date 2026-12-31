/** When a game page makes and shows the batches of voxel draws the simulation sends (voxel-world-draws.ts). */
import { frameArbiter } from '@thirdlight/shared';
import { NEAR_COVER_HIDDEN, NO_RELIEF, VOXEL_SIZE_M, type ChunkDrawBatch, type NearCoverWire, type ReliefSettings } from '@thirdlight/voxel';
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { gpuPassHides } from './gpu-pass-hides';
import type { WarmDraw } from './program-warmer';
import { VoxelChunkView } from './voxel-chunk-view';
import type { VoxelGridRenderer } from './voxel-grid-store';
import { VoxelMaterialPool } from './voxel-material-pool';
import { pictureSight } from './voxel-material-sight';
import { drawnLevelsOf, VoxelWorldDraws } from './voxel-world-draws';

const FRAME_MS = 1000 / 60;

describe('a page that shows its worlds in several pictures', () => {
  /** A cover that hides the far field in the one chunk at `x`. */
  const cover = (x: number): NearCoverWire => ({ min: [x, 0, 0], size: [1, 1, 1], cells: new Uint8Array(1).fill(NEAR_COVER_HIDDEN), levels: new Uint8Array(1) });
  const batch = (extra: Partial<ChunkDrawBatch>, world = 'w'): ChunkDrawBatch => ({ world, edge: 32, chunks: [], swaps: [], sentAt: 0, joinMs: 0, ...extra });

  it('has one just added wait for the ground round its own view, and shows each the level its own near ground is at', () => {
    const scene = new THREE.Scene();
    const renderer = { backend: { isWebGLBackend: true, get: () => ({}), copyTextureToTexture: () => undefined }, initTexture: () => undefined, copyTextureToTexture: () => undefined } as VoxelGridRenderer;
    const draws = new VoxelWorldDraws({ scene: () => scene, renderer: () => renderer, report: () => undefined, eye: () => [1, 1, 1] });
    const levels = drawnLevelsOf(draws);
    const chunkM = 32 * VOXEL_SIZE_M;
    const reach = (slot: number): number | null => levels.nearReach!(0, 0, 0, slot);
    const main = { slot: 0, name: 'main', camera: new THREE.PerspectiveCamera() };
    const second = { slot: 1, name: 'player-2', camera: new THREE.PerspectiveCamera() };
    expect(levels.arriving!(), 'no world: nothing is on its way').toBe(false);
    draws.receive(batch({ nearCover: cover(0) }));
    // A structure grid beside the first player: it never hears of a view that is far from it.
    draws.receive(batch({ place: { world: 'w', grid: 7, position: [4, 0, 2], yawRad: 0, box: { minX: 0, minY: 0, minZ: 0, maxX: 15, maxY: 15, maxZ: 15 } } }, 'w#7'));
    levels.seen!([main]);
    expect(draws.nearSettled()).toBe(true);
    levels.seen!([main, second]);
    expect([draws.nearSettled(), levels.arriving!()], 'nobody has looked from there yet').toEqual([false, true]);
    const part = { view: 'player-2', at: [600, 0], reach: 200 } as const;
    draws.receive(batch({ parts: [{ view: 'main', at: [0, 0], reach: 200, nearCover: cover(0) }, part] }));
    expect(draws.nearSettled(), 'its ground is still being read').toBe(false);
    draws.receive(batch({ parts: [{ view: 'main', at: [0, 0], reach: 200 }, { ...part, nearCover: cover(20) }] }));
    expect([draws.nearSettled(), levels.arriving!()]).toEqual([true, false]);
    // The farthest corner of each one's own cover.
    expect([reach(0), reach(1)]).toEqual([expect.closeTo(Math.hypot(1, 1, 1) * chunkM, 6), expect.closeTo(Math.hypot(21, 1, 1) * chunkM, 6)]);
    draws.dispose();
  });
});

describe('a page that builds its programs at their first draw', () => {
  it('is handed what carving needs once a world asks for relief, and nothing before or beside it', () => {
    const scene = new THREE.Scene();
    const renderer = { backend: { isWebGPUBackend: true, device: { features: new Set(['indirect-first-instance']) } }, initTexture: () => undefined } as unknown as VoxelGridRenderer;
    const handed: WarmDraw[] = [];
    const draws = new VoxelWorldDraws({ scene: () => scene, renderer: () => renderer, report: () => undefined, warmCarving: (d) => handed.push(d) });
    const told = (relief: ReliefSettings): number => {
      draws.receive({ world: 'w', edge: 32, chunks: [], swaps: [], sentAt: 0, joinMs: 0, relief });
      return handed.length;
    };
    expect(told(NO_RELIEF)).toBe(0);
    expect(told({ n: 4, radius: 32 })).toBe(3);
    // The programs of the draw near surfaces share, that of their depth alone, and the one that carves.
    expect(handed.map((d) => [d.kind, d.background, d.wanted() && d.objects!().length])).toEqual([['voxel-ground', true, 4], ['voxel-ground', true, 1], ['voxel-ground', true, 1]]);
    expect([told({ n: 2, radius: 32 }), told(NO_RELIEF), told({ n: 4, radius: 32 })]).toEqual([3, 3, 3]);
    draws.dispose();
  });
});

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

  it('tells its texture pool how sharp its pictures show what is near', () => {
    const scene = new THREE.Scene();
    const materials = [{ materialId: 'a', shader: 'standard', params: {}, voxel: { id: 15, use: 'construction', surfaces: { wall: { albedo: 'a' } } } }] as unknown as NonNullable<ConstructorParameters<typeof VoxelWorldDraws>[0]['materials']>;
    const textured = new VoxelWorldDraws({ scene: () => scene, renderer: () => null, report: () => undefined, eye: () => [1, 1, 1], materials, mapFile: () => Promise.resolve(null) });
    textured.receive(batch());
    const pool = vi.spyOn(VoxelMaterialPool.prototype, 'frame').mockReturnValue(undefined);
    frame();
    const camera = new THREE.PerspectiveCamera();
    textured.pictures.seen([{ slot: 0, name: null, camera, lines: 1440 }]);
    frame();
    expect(pool.mock.calls.map((c) => c[6])).toEqual([null, pictureSight(camera.projectionMatrix.elements, 1440)]);
    textured.dispose();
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
    draws.relief.displace = false;
    measured();
    expect(told).toHaveBeenLastCalledWith(NO_RELIEF);
  });
});
