/**
 * The light volume while its programs are compiled: no frame waits for one, nothing is lit by a program that lacks a
 * lamp's code, and what is owed meanwhile is done once they are there. On the volume itself; only the GPU is absent.
 */
import * as THREE from 'three/webgpu';
import { DEFAULT_QUALITY_LEVELS, levelLighting } from '@thirdlight/project-model';
import { frameArbiter } from '@thirdlight/shared';
import { packWalkBlock } from '@thirdlight/voxel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ClusterLights } from './cluster-build';
import { computeTestDevice, type ComputeTestDevice } from './compute-device-fixture';
import { VoxelLightVolume } from './voxel-light-volume';
import { VOLUME_GRID_SIDE, VOLUME_MARK_NEAR_BRICKS, volumeBoxGap } from './voxel-light-volume-layout';
import { VOLUME_UNSEEN_ROUNDS } from './voxel-light-volume-pacing';
import { volumePredicateSource } from './voxel-light-volume-reference';
import { benchRoomSolid } from './voxel-light-volume-room-fixture';
import { VoxelWalkGpu } from './voxel-walk-gpu';

const UPDATE = 'voxel light volume';
const AREAS = `${UPDATE} (area lights)`;
const LISTS = `${UPDATE} lamp lists`;
const MEDIUM = DEFAULT_QUALITY_LEVELS.find((l) => l.id === 'medium')!;
/** The updates a brick settles after, and those it is refined to. */
const { settleUpdates: SETTLE, historyUpdates: HISTORY } = levelLighting(MEDIUM).voxelLightVolume;

/** A brick the volume keeps, as far as its light's history goes. */
interface Kept {
  readonly level: number;
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  readonly slot: number;
  updates: number;
}

interface Room {
  readonly d: ComputeTestDevice;
  readonly volume: VoxelLightVolume;
  readonly lamps: ClusterLights;
  /** `n` frames at 60 Hz. */
  frames(n: number): void;
  readonly scene: THREE.Scene;
}

/** A room of voxels whose light the volume holds, the eye in it, a sun outside. */
function room(d = computeTestDevice()): Room {
  const scene = new THREE.Scene();
  const sun = new THREE.DirectionalLight(0xffffff, 3);
  sun.position.set(20, 40, 10);
  scene.add(sun, sun.target);
  const textures = new Map<object, object>();
  const renderer = {
    backend: { device: d.device, get: (t: object) => ({ texture: textures.get(t) }), copyTextureToTexture() {} },
    initTexture: (t: object) => void textures.set(t, { createView: () => ({}) }),
    copyTextureToTexture() {},
  };
  const walk = new VoxelWalkGpu(d.device);
  const src = volumePredicateSource(benchRoomSolid, [-1, -1, -1], [1, 1, 1]);
  const blocks = [-1, 0].flatMap((x) => [-1, 0].flatMap((y) => [-1, 0].map((z) => [x, y, z] as const)));
  walk.apply(blocks.flatMap(([bx, by, bz]) => (packWalkBlock(src, 0, bx, by, bz) === null ? [] : [{ level: 0, bx, by, bz, packed: packWalkBlock(src, 0, bx, by, bz)! }])));
  const lamps = new ClusterLights();
  const volume = new VoxelLightVolume({ scene, renderer: renderer as never, device: d.device, walk: () => walk, level: () => MEDIUM, look: () => ({ colour: 0x888888 }) as never, ground: () => 0, lamps: () => lamps });
  for (const [a, v] of [2, 1, 2].entries()) (volume as unknown as { light: { eye: number[] } }).light.eye[a] = v;
  return {
    d,
    volume,
    lamps,
    scene,
    frames: (n) => {
      for (let k = 0; k < n; k++) {
        vi.advanceTimersByTime(17);
        volume.frame();
      }
    },
  };
}

beforeEach(() => void vi.useFakeTimers({ toFake: ['performance'] }));
afterEach(() => void vi.useRealTimers());

describe('the light volume while its programs are compiled', () => {
  it('dispatches nothing and forgets nothing, and no frame waits for a compile', async () => {
    const { d, volume, frames } = room();
    frames(20);
    expect(d.ran).toEqual([]);
    expect(volume.stats.updates).toBe(0);
    expect(volume.stats.bricksUpdated).toBe(0);
    await d.give();
    frames(1);
    // The lists of every brick kept so far, then the update that reads them.
    expect(d.ran.slice(0, 2)).toEqual([LISTS, `${LISTS.slice(0, -1)} counts`]);
    expect(d.ran).toContain(UPDATE);
    expect(volume.stats.updates).toBe(1);
    expect(d.atOnce).toEqual([]);
    volume.dispose();
  });

  it("holds its updates while an area light's code is compiled, and keeps that program for the lamps after it", async () => {
    const { d, volume, lamps, frames } = room();
    frames(2);
    await d.give();
    frames(40);
    const before = volume.stats.updates;
    expect(before).toBeGreaterThan(0);
    // A lamp with an area is switched on: the program that is there would light by it as by a point.
    lamps.add({ kind: 'rect', position: [2, 2, 2.5], reach: 6, color: [5, 5, 5], direction: [0, -1, 0], u: [0.5, 0, 0], v: [0, 0, 0.5] });
    // (The volume looks at the lamps every few frames.)
    for (let k = 0; k < 40 && d.asked.length === 0; k++) frames(1);
    expect(d.asked.map((a) => a.label)).toEqual([AREAS]);
    d.ran.length = 0;
    frames(40);
    expect(d.ran).toEqual([]);
    await d.give();
    frames(40);
    expect(d.ran).toContain(AREAS);
    expect(volume.stats.updates).toBeGreaterThan(before);
    // It goes: the plain program takes over at once, being there.
    lamps.clear();
    d.ran.length = 0;
    frames(40);
    expect(d.ran).toContain(UPDATE);
    expect(d.asked).toEqual([]);
    expect(d.atOnce).toEqual([]);
    volume.dispose();
  });
});

describe('the light volume of a scene that comes in unseen', () => {
  afterEach(() => frameArbiter.cover(false));

  it('settles round the eye in a few turns: the bricks still short of it are updated several times in each', async () => {
    const turnsTo = async (unseen: boolean): Promise<readonly [turns: number, updates: number]> => {
      frameArbiter.cover(unseen);
      const { d, volume, frames } = room();
      frames(1);
      await d.give();
      let turns = 0;
      while (!volume.progress().nearSettled && turns < 2000) {
        frames(1);
        turns++;
      }
      const out = [turns, volume.stats.updates] as const;
      volume.dispose();
      return out;
    };
    const [seen, updates] = await turnsTo(false);
    const [turns, rounds] = await turnsTo(true);
    expect(seen).toBeLessThan(2000);
    // (Seen, a turn is one update.)
    expect(turns).toBeLessThanOrEqual(Math.ceil(updates / 3));
    // No more work for it: the same updates, closer together.
    expect(rounds).toBeLessThanOrEqual(updates + VOLUME_UNSEEN_ROUNDS);
  });
});

describe('the light volume when a wall is drawn anew', () => {
  it('takes no light back for a crack that bounces what the whole wall did, and for a broken block only that beside it', async () => {
    const { d, volume, frames } = room();
    const bricks = (): Kept[] => [...(volume as unknown as { bricks: Map<number, Kept> }).bricks.values()].filter((b) => b.slot >= 0);
    const grid = new Uint16Array(VOLUME_GRID_SIDE ** 3).fill(1);
    volume.chunkGrid(0, 0, 0, grid, -1);
    frames(2);
    await d.give();
    for (let k = 0; k < 2000 && !volume.progress().settled; k++) frames(1);
    // Every brick refined to the end (which takes minutes of frames).
    for (const b of bricks()) b.updates = HISTORY;
    for (let was = -1; was !== volume.stats.updates; frames(20)) was = volume.stats.updates;
    // Cell (2, 2, 2) of the chunk, in its first brick.
    const cell = (3 * VOLUME_GRID_SIDE + 3) * VOLUME_GRID_SIDE + 3;
    const { bricksUpdated } = volume.stats;
    volume.chunkGrid(0, 0, 0, (grid[cell] = 2, grid), -1);
    frames(20);
    expect(volume.stats.bricksUpdated).toBe(bricksUpdated);

    volume.chunkGrid(0, 0, 0, (grid[cell] = 0, grid), -1);
    const started = new Set<Kept>();
    const least = new Map<Kept, number>();
    for (let k = 0; k < 40; k++) {
      frames(1);
      for (const b of bricks()) {
        least.set(b, Math.min(least.get(b) ?? HISTORY, b.updates));
        if (b.updates < SETTLE) started.add(b);
      }
    }
    const beside = (b: Kept): boolean => volumeBoxGap([b.bx, b.by, b.bz], [0, 0, 0], [0, 0, 0]) <= VOLUME_MARK_NEAR_BRICKS;
    const near = bricks().filter((b) => b.level === 0);
    expect(near.some((b) => !beside(b))).toBe(true);
    expect(near.filter((b) => started.has(b) !== beside(b))).toEqual([]);
    // Farther off it keeps the more of its light the less it sees of the place, and is refined again.
    expect(Math.min(...near.filter((b) => !beside(b)).map((b) => least.get(b)!))).toBeLessThan(HISTORY);
    volume.dispose();
  });
});
