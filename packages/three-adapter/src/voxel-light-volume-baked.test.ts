/**
 * The light volume over a baked near light: what the bake holds is taken and nothing dispatched for it; what was edited
 * since, and what a lamp the bake does not know reaches, is traced from it. On the volume itself; only the GPU is absent.
 */
import * as THREE from 'three/webgpu';
import { DEFAULT_QUALITY_LEVELS, levelLighting } from '@thirdlight/project-model';
import { encodeNearLightTile, nearLightBricks, nearLightFileName, nearLightGridKey, nearLightKey, packNearLight, packWalkBlock, type FarLightBake, type FarLightSource, type NearLightChunk } from '@thirdlight/voxel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CLUSTER_SPOT, ClusterLights } from './cluster-build';
import { computeTestDevice } from './compute-device-fixture';
import { VoxelLightVolume } from './voxel-light-volume';
import { lampsUnlike, VolumeBaked } from './voxel-light-volume-baked';
import { volumeDecode } from './voxel-light-volume-layout';
import { volumePredicateSource } from './voxel-light-volume-reference';
import { benchRoomSolid } from './voxel-light-volume-room-fixture';
import { NearBakedLight } from './voxel-near-baked-light';
import { VoxelWalkGpu } from './voxel-walk-gpu';

const MEDIUM = DEFAULT_QUALITY_LEVELS.find((l) => l.id === 'medium')!;
const { historyUpdates: HISTORY, settleUpdates: SETTLE } = levelLighting(MEDIUM).voxelLightVolume;
const BLOCKS = [-1, 0].flatMap((x) => [-1, 0].flatMap((y) => [-1, 0].map((z) => [x, y, z] as const)));
const LAMP = { kind: 'point', position: [2, 2, 2.5], reach: 6, color: [5, 4, 3], direction: [0, -1, 0], decay: 2 } as const;
const LAMP_KEPT = [2, 2, 2.5, 6, 5, 4, 3, 0, -1, 0];

type Solid = (x: number, y: number, z: number) => boolean;
const known: Solid = (x, y, z) => Math.min(x, y, z) >= -32 && Math.max(x, y, z) < 32 && benchRoomSolid(x, y, z);
/** The same with a hole broken in the floor. */
const broken: Solid = (x, y, z) => known(x, y, z) && !(x >= 0 && x < 4 && z >= 0 && z < 4 && y < 0 && y >= -4);
const keyOf = (solid: Solid, [x, y, z]: readonly [number, number, number]): number => nearLightKey((a, b, c) => solid(x * 32 + a, y * 32 + b, z * 32 + c));

interface Kept {
  readonly level: number;
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  updates: number;
  baked?: string;
}

/** The room baked: every face's light is its way's number, times two on the floor. */
function bakeOf(id: string, lamps: readonly number[]): { readonly bake: FarLightBake; readonly tiles: ReadonlyMap<string, Uint8Array> } {
  const tiles = new Map<string, NearLightChunk[]>();
  for (const [cx, cy, cz] of BLOCKS) {
    const bricks = nearLightBricks((x, y, z) => known(cx * 32 + x, cy * 32 + y, cz * 32 + z)).map((b) => ({ index: b.index, backed: b.backed, light: Float32Array.from({ length: 64 * 18 }, (_, i) => 1 + (Math.floor(i / 3) % 6)), ways: Float32Array.from({ length: 18 }, (_, i) => 1 + Math.floor(i / 3)) }));
    const packed = packNearLight(bricks, 100);
    const name = nearLightFileName(id, Math.floor(cx / 8), Math.floor(cz / 8));
    tiles.set(name, [...(tiles.get(name) ?? []), { cx, cy, cz, key: keyOf(known, [cx, cy, cz]), bytes: packed.length, packed }]);
  }
  const near = [...tiles.keys()].map((name) => ({ name, nodes: 1, bytes: 1 }));
  return { bake: { id, sceneId: 'main', presetId: '', sun: null, max: 100, createdAt: '', revision: 1, millis: 1, files: [], near, nearLamps: [...lamps] }, tiles: new Map([...tiles].map(([n, c]) => [n, encodeNearLightTile(c)])) };
}

async function room(lamp: boolean, now: Solid = known) {
  const d = computeTestDevice();
  const scene = new THREE.Scene();
  const written: Array<{ readonly words: Uint32Array }> = [];
  const device = d.device as unknown as { queue: { writeTexture?(to: unknown, data: Uint32Array, layout: unknown, size: { width: number } | number[]): void } };
  const was = device.queue.writeTexture?.bind(device.queue);
  device.queue.writeTexture = (to, data, layout, size) => {
    if ((Array.isArray(size) ? size[0] : size.width) === 384) written.push({ words: data.slice() });
    was?.(to, data, layout, size);
  };
  const textures = new Map<object, object>();
  const renderer = {
    backend: { device: d.device, get: (t: object) => ({ texture: textures.get(t) }), copyTextureToTexture() {} },
    initTexture: (t: object) => void textures.set(t, { createView: () => ({}) }),
    copyTextureToTexture() {},
  };
  const walk = new VoxelWalkGpu(d.device);
  const wires = (solid: Solid) => BLOCKS.flatMap(([bx, by, bz]) => {
    const packed = packWalkBlock(volumePredicateSource(solid, [-1, -1, -1], [1, 1, 1]), 0, bx, by, bz);
    return packed === null ? [] : [{ level: 0, bx, by, bz, packed }];
  });
  walk.apply(wires(now));
  const lamps = new ClusterLights();
  if (lamp) lamps.add(LAMP as never);
  const near = new NearBakedLight((b) => Promise.resolve(b));
  const { bake, tiles } = bakeOf('0000000a', lamp ? LAMP_KEPT : []);
  const source: FarLightSource = { manifest: () => Promise.resolve(null), file: (n) => Promise.resolve(tiles.get(n) ?? null) };
  for (const b of BLOCKS) near.grid(...b, keyOf(now, b));
  const volume = new VoxelLightVolume({ scene, renderer: renderer as never, device: d.device, walk: () => walk, level: () => MEDIUM, look: () => ({ colour: 0x888888 }) as never, ground: () => 0, lamps: () => lamps, baked: () => near });
  for (const [a, v] of [2, 1, 2].entries()) (volume as unknown as { light: { eye: number[] } }).light.eye[a] = v;
  await d.give();
  /** The bricks of the eight chunks baked. */
  const bricks = (): Kept[] => [...(volume as unknown as { bricks: Map<number, Kept> }).bricks.values()].filter((b) => b.level === 0 && [b.bx, b.by, b.bz].every((v) => v >= -8 && v < 8));
  const frames = async (n: number): Promise<void> => {
    for (let k = 0; k < n; k++) {
      vi.advanceTimersByTime(17);
      volume.frame();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    }
    await d.give();
  };
  const edit = (solid: Solid): void => {
    const w = wires(solid);
    const before = volume.beforeWalk(walk.table, w);
    walk.apply(w);
    volume.afterWalk(walk.table, before);
    for (const b of BLOCKS) near.grid(...b, keyOf(solid, b));
  };
  return { volume, near, bake, source, bricks, frames, written, lamps, edit, state: () => volume.diagnostics()['baked'] as { taken: number; started: number; lampsLive: number } };
}

beforeEach(() => void vi.useFakeTimers({ toFake: ['performance'] }));
afterEach(() => void vi.useRealTimers());

describe('the light volume over a baked near light', () => {
  it('takes every brick the bake holds, whole, and traces none of them', async () => {
    const r = await room(false);
    r.near.take(r.source, r.bake);
    await r.frames(60);
    expect(r.bricks().length).toBeGreaterThan(20);
    expect(r.bricks().every((b) => b.baked === '0000000a' && b.updates === HISTORY)).toBe(true);
    expect(r.state().taken).toBe(r.bricks().length);
    // The words are the bake's: a cell's faces hold their way's light, a cell in the wall holds none.
    const { words } = r.written[0]!;
    const cell = [...words].findIndex((w, i) => i % 6 === 0 && w !== 0);
    expect([0, 1, 2, 3, 4, 5].map((f) => Math.round(volumeDecode(words[cell + f]!)[1]))).toEqual([1, 2, 3, 4, 5, 6]);
    expect([...words].some((w) => w === 0)).toBe(true);
    r.volume.dispose();
  });

  it('goes back to tracing when the look has no bake, and to the bake when it has one again', async () => {
    const r = await room(false);
    r.near.take(r.source, r.bake);
    await r.frames(40);
    r.near.take(r.source, null);
    await r.frames(3);
    expect(r.bricks().some((b) => b.baked !== undefined)).toBe(false);
    expect(r.bricks().some((b) => b.updates < HISTORY)).toBe(true);
    r.near.take(r.source, r.bake);
    await r.frames(40);
    expect(r.bricks().every((b) => b.baked === '0000000a')).toBe(true);
    r.volume.dispose();
  });

  it('takes the baked light in place of what it had traced before the bake came', async () => {
    const r = await room(false);
    await r.frames(300);
    expect(r.bricks().some((b) => b.updates >= SETTLE)).toBe(true);
    r.near.take(r.source, r.bake);
    await r.frames(40);
    expect(r.bricks().every((b) => b.baked === '0000000a')).toBe(true);
    r.volume.dispose();
  });

  it('traces round what is edited, and round what came otherwise than it was baked', async () => {
    const r = await room(false);
    r.near.take(r.source, r.bake);
    await r.frames(40);
    r.edit(broken);
    await r.frames(4);
    const { taken } = r.state();
    expect(r.bricks().some((b) => b.updates < HISTORY)).toBe(true);
    await r.frames(20);
    expect(r.state().taken, 'none goes back to a bake that is no longer the world').toBe(taken);
    r.volume.dispose();

    const other = await room(false, broken);
    other.near.take(other.source, other.bake);
    await other.frames(40);
    expect(other.state().taken).toBe(0);
    other.volume.dispose();
  });

  it('traces what a lamp the bake does not know reaches, and takes the baked light again once it is off', async () => {
    const r = await room(true);
    r.near.take(r.source, r.bake);
    await r.frames(60);
    expect(r.state().lampsLive).toBe(0);
    expect(r.bricks().every((b) => b.updates === HISTORY)).toBe(true);
    // A flashlight.
    r.lamps.add({ ...LAMP, position: [3, 1, 3] } as never);
    await r.frames(40);
    expect(r.state().lampsLive).toBe(1);
    r.lamps.clear();
    r.lamps.add(LAMP as never);
    await r.frames(60);
    expect(r.state().lampsLive).toBe(0);
    expect(r.bricks().every((b) => b.updates === HISTORY)).toBe(true);
    r.volume.dispose();
  });
});

describe('a weak lamp that flickers beside a baked room', () => {
  it('leaves the baked light where it is: nothing is traced again nor written again', async () => {
    const r = await room(false);
    r.near.take(r.source, r.bake);
    await r.frames(60);
    const lit = r.bricks().length;
    const weak = { ...LAMP, position: [2, 2.5, 2], reach: 4 };
    r.lamps.add({ ...weak, color: [0.02, 0.02, 0.02] } as never);
    await r.frames(30);
    const [taken, writes] = [r.state().taken, r.written.length];
    for (let k = 0; k < 40; k++) {
      r.lamps.clear();
      r.lamps.add({ ...weak, color: [0.02, 0.02, 0.02].map((v) => v * (0.6 + (k % 5) * 0.1)) } as never);
      await r.frames(3);
    }
    await r.frames(10);
    expect(r.state().lampsLive).toBe(1);
    expect(r.bricks()).toHaveLength(lit);
    expect(r.bricks().every((b) => b.baked === '0000000a' && b.updates === HISTORY)).toBe(true);
    expect(r.state().taken).toBe(taken);
    expect(r.written).toHaveLength(writes);
    r.volume.dispose();
  });
});

describe('a lamp that flickers', () => {
  it('has the bricks asked for again only where it is far from what it was', () => {
    const brick = { level: 0, bx: 0, by: 0, bz: 0, slot: 0, updates: 1, samples: 1, variance: 1, published: true };
    let asked = 0;
    const chunk = { level: () => 0.01 };
    const near = { epoch: 0, bake: { id: 'a', nearLamps: [] }, strange: () => [], stats: { chunks: 0 }, bytes: 0, brick: () => (asked++, { whole: true, chunk, index: 0 }) } as unknown as NearBakedLight;
    const none = (): void => undefined;
    const baked = new VolumeBaked({ near: () => near, bricks: { values: () => [brick] }, stale: [brick], write: none, first: none, settled: none, again: none });
    const shine = (k: number, x = 1): number => {
      const at = asked;
      baked.frame({ key: `${k},${x}`, count: 1, data: Float32Array.from([x, 1, 1, 8, 5 * k, 4 * k, 3 * k, 2, 0, -1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) } as never, [], HISTORY);
      return asked - at;
    };
    expect(shine(1)).toBeGreaterThan(0);
    expect([0.9, 0.6, 1, 0.75].map((k) => shine(k, 1.1))).toEqual([0, 0, 0, 0]);
    expect(shine(0.1)).toBe(1);
    expect(shine(2)).toBe(1);
    expect(shine(2, 3)).toBe(1);
  });
});

describe('lamps unlike the baked', () => {
  const now = (...l: number[][]) => ({ count: l.length, data: Float32Array.from(l.flatMap((v) => [...v.slice(0, 7), 2, ...v.slice(7), 0, 0, 0, 0, 0, 0, 0, 0, 0])) });
  const meets = (x: number): boolean => x < 100;

  it('are those off, those new and those of another colour; far ones that are off do not count', () => {
    expect(now(LAMP_KEPT).data).toHaveLength(20);
    expect(lampsUnlike(LAMP_KEPT, now(LAMP_KEPT), meets)).toEqual([]);
    expect(lampsUnlike(LAMP_KEPT, now(), meets)).toEqual([[2, 2, 2.5, 6, 5]]);
    expect(lampsUnlike(LAMP_KEPT.map((v, i) => (i === 0 ? 200 : v)), now(), meets)).toEqual([]);
    expect(lampsUnlike(LAMP_KEPT, now(LAMP_KEPT.map((v, i) => (i === 4 ? v / 2 : v))), meets)).toHaveLength(2);
    expect(lampsUnlike([], now(LAMP_KEPT), meets)).toHaveLength(1);

    // A narrow spot sends out a small part of what one shining all round does.
    const spot = now(LAMP_KEPT);
    spot.data[11] = CLUSTER_SPOT;
    spot.data[15] = 0.9;
    expect(lampsUnlike([], spot, meets)[0]![4]).toBeCloseTo(0.5, 5);

    expect(nearLightGridKey(null)).toBe(nearLightKey(() => false));
  });
});
