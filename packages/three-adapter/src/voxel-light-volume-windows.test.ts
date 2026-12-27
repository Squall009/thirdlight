/**
 * The light volume's windows round several players (voxel-light-volume-windows.ts), and the volume itself with two of
 * them: what both windows hold is kept and lit once, each picture finds it by its own player's index. On the volume
 * itself; only the GPU is absent.
 */
import * as THREE from 'three/webgpu';
import { DEFAULT_QUALITY_LEVELS } from '@thirdlight/project-model';
import { packWalkBlock } from '@thirdlight/voxel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { computeTestDevice } from './compute-device-fixture';
import { eyesAt, moveEye } from './eyes-fixture';
import { unchangedDraw } from './reading-draw-fixture';
import { VoxelLightVolume } from './voxel-light-volume';
import { VOLUME_LEVEL_WINDOWS, VOLUME_LEVELS } from './voxel-light-volume-layout';
import { VOLUME_UNDRAWN_MS } from './voxel-light-volume-pacing';
import { registerVoxelLightVolume, VoxelVolumeLight } from './voxel-light-volume-read';
import { volumePredicateSource } from './voxel-light-volume-reference';
import { benchRoomSolid } from './voxel-light-volume-room-fixture';
import { uintTexture } from './voxel-light-volume-seat';
import { VOLUME_PARAM_FLOATS } from './voxel-light-volume-wgsl';
import { heldBefore, VolumeIndexRows, VolumeWindows, VolumeWindowSets, type PlacedBrick, type WindowMove } from './voxel-light-volume-windows';
import { VoxelWalkGpu } from './voxel-walk-gpu';

interface B extends PlacedBrick {
  updates: number;
}

const brick = (bx: number, bz: number, slot = bx * 100 + bz + 1, level = 0): B => ({ level, bx, by: 0, bz, slot, updates: 0, published: false });
const FORWARD = [0, 0, -1];
const NOWHERE = { indexTex: null as never, lampIndex: null as never };

/** Sets of windows whose further ones are only counted. */
function sets(slots = 100_000) {
  const dropped: number[] = [];
  let made = 0;
  const windows = new VolumeWindowSets<B>(new VolumeWindows(0, NOWHERE), {
    make: () => new VolumeWindows((made += 1), NOWHERE),
    drop: (set) => void dropped.push(set.number),
    slots,
    across: 48,
    ground: () => null,
  });
  /** The first is seen from the first camera. */
  const follow = (cameras: readonly THREE.Camera[]): readonly WindowMove<B>[] => windows.follow(cameras[0]!.position.toArray(), FORWARD, cameras.slice(1));
  return { windows, follow, dropped };
}

/** Bricks across that each used set's level 0 holds along x, from its first. */
const near = ({ windows }: ReturnType<typeof sets>): number[][] => windows.used.map((s) => [s.origins[0]![0]!, s.dims[0]![0]!]);

describe("the volume's index", () => {
  it('has a brick from the publish after its first update on, never before, and the slots with a lamp list at once; a brick gone is in neither', () => {
    const s = sets();
    s.follow(eyesAt([0, 1, 0]));
    const { windows } = s;
    const { index, lampSlots } = windows.sets.first;
    const [a, b] = [brick(1, 2), brick(3, 4)];
    const at = (rows: VolumeIndexRows, x: B): number => rows.words[rows.place(x.level, x.bx, x.by, x.bz)]!;
    windows.put(a);
    windows.put(b);
    expect([a, b].map((x) => [at(index, x), at(lampSlots, x)])).toEqual([[0, a.slot + 1], [0, b.slot + 1]]);
    windows.firstUpdate(a);
    windows.firstUpdate(b);
    windows.forget(b);
    windows.publish();
    expect([a, b].map((x) => [at(index, x), at(lampSlots, x)])).toEqual([[a.slot + 1, a.slot + 1], [0, 0]]);
    expect([a.published, b.published]).toEqual([true, false]);
    // Only the rows that changed are given out, each once.
    const rows: number[] = [];
    for (let k = 0; k < 2; k += 1) index.flush((_, r) => rows.push(...r));
    expect(rows).toEqual([Math.floor(index.place(0, 1, 0, 2) / (index.words.length / (24 + 3 * 6)))]);
  });

  it('keeps the brick that took the place of one that left the window', () => {
    const s = sets();
    const eyes = eyesAt([0, 1, 0]);
    s.follow(eyes);
    const { windows } = s;
    // A window further on the same place in the index is another brick's.
    const [gone, came] = [brick(-24, 0, 7), brick(24, 0, 8)];
    windows.put(gone);
    moveEye(eyes[0]!, 48, 1, 0);
    s.follow(eyes);
    windows.put(came);
    windows.forget(gone);
    const { lampSlots } = windows.sets.first;
    expect(lampSlots.place(0, 24, 0, 0)).toBe(lampSlots.place(0, -24, 0, 0));
    expect(lampSlots.words[lampSlots.place(0, 24, 0, 0)]).toBe(9);
  });
});

describe('the windows round several players', () => {
  it('are one set round the middle between those near each other, and one each when they part; a set nobody has holds nothing and goes in the end', () => {
    const s = sets();
    const { windows } = s;
    const eyes = eyesAt([0, 1, 0], [20, 1, 0]);
    // Every level's window came.
    expect(s.follow(eyes).map((m) => m.level)).toEqual([0, 1, 2, 3]);
    expect(near(s)).toEqual([[5 - 24, 48]]);
    expect(windows.eyes).toEqual([0, 1, 0, 20, 1, 0]);
    moveEye(eyes[1]!, 80, 1, 0);
    const moves = s.follow(eyes);
    expect(near(s)).toEqual([[-24, 48], [40 - 24, 48]]);
    expect(moves.map((m) => [m.set.number, m.level])).toEqual([0, 1].flatMap((n) => [0, 1, 2, 3].map((l) => [n, l])));
    // Each finds what lies round it, and what both hold is found by both.
    const [left, between, right] = [brick(-20, 0, 1), brick(20, 0, 2), brick(50, 0, 3)];
    for (const b of [left, between, right]) windows.put(b);
    const finds = (b: B): boolean[] => windows.used.map(({ lampSlots: r }) => r.words[r.place(0, b.bx, b.by, b.bz)] === b.slot + 1);
    expect([left, between, right].map(finds)).toEqual([[true, false], [true, true], [false, true]]);
    expect([left, between, right].map((b) => windows.setOf(b))).toEqual([0, 0, 1]);
    expect([windows.heldAlong(0, -20), windows.heldAlong(0, 20), windows.heldAlong(0, 50), windows.heldAlong(0, 90)]).toEqual([1, 3, 2, 0]);
    expect(s.follow(eyes)).toEqual([]);
    // Back together: the other's windows hold nothing any more.
    moveEye(eyes[1]!, 0, 1, 0);
    const back = s.follow(eyes);
    expect(back.map((m) => [m.set.number, m.level])).toEqual([0, 1, 2, 3].map((l) => [1, l]));
    expect([windows.used.length, back[0]!.set.holds(0, 50, 0, 0), windows.hold(0, 50, 0, 0)]).toEqual([1, false, false]);
    for (let k = 0; k < 600; k += 1) s.follow(eyes);
    expect(s.dropped).toEqual([1]);
  });

  it("have level 0 reach less far where the pool has no room for one player's window each, and as far again once they are one", () => {
    const s = sets(16_000);
    const eyes = eyesAt([0, 1, 0], [80, 1, 0], [0, 1, 160], [80, 1, 160]);
    const across = (n: number): number[] => {
      s.follow(eyes.slice(0, n));
      return near(s).map(([, size]) => size!);
    };
    expect(across(1)).toEqual([48]);
    expect(across(2)).toEqual([42, 42]);
    expect(across(4)).toEqual([30, 30, 30, 30]);
    // As many bricks in all as the pool holds, at a town's view.
    expect(4 * 10_000 * (30 / 48) ** 2).toBeLessThan(16_000);
    expect(across(1)).toEqual([48]);
  });

  it('a block counts as held before only where the window had all of it', () => {
    const was = { was: [0, 0, 0], wasDims: [48, 24, 48] };
    expect([heldBefore(was, 0, 0, 40, 8), heldBefore(was, 41, 0, 0, 8), heldBefore(was, -8, 0, 0, 8)]).toEqual([true, false, false]);
    expect(heldBefore({ was: [NaN, NaN, NaN], wasDims: [48, 24, 48] }, 0, 0, 0, 1)).toBe(false);
  });
});

const MEDIUM = DEFAULT_QUALITY_LEVELS.find((l) => l.id === 'medium')!;
const UPDATE = 'voxel light volume';

/** Three rooms in a row along x, 32 m apart, and what a volume over them has and does. */
function rooms() {
  const d = computeTestDevice();
  const corners: number[][] = [];
  const { queue } = d.device as unknown as { queue: { writeBuffer(...a: unknown[]): void } };
  queue.writeBuffer = (_b: unknown, _at: unknown, data: unknown) => {
    // (The update's parameters begin with the level-0 window's corner.)
    if (data instanceof Float32Array && data.length === VOLUME_PARAM_FLOATS) corners.push([...new Int32Array(data.buffer.slice(0, 12))]);
  };
  const scene = new THREE.Scene();
  const textures = new Map<object, object>();
  const renderer = {
    backend: { device: d.device, get: (t: object) => ({ texture: textures.get(t) }), copyTextureToTexture() {} },
    initTexture: (t: object) => void textures.set(t, { createView: () => ({}) }),
    copyTextureToTexture() {},
  };
  const walk = new VoxelWalkGpu(d.device);
  const src = volumePredicateSource((x, y, z) => benchRoomSolid(x < 0 ? x : x % 64 > 48 ? (x % 64) - 64 : x % 64, y, z), [-1, -1, -1], [5, 1, 1]);
  for (let bx = -1; bx < 5; bx += 1) {
    walk.apply([-1, 0].flatMap((by) => [-1, 0].flatMap((bz) => {
      const packed = packWalkBlock(src, 0, bx, by, bz);
      return packed === null ? [] : [{ level: 0, bx, by, bz, packed }];
    })));
  }
  const eyes = eyesAt([2, 1, 2], [3, 1, 2]);
  const volume = new VoxelLightVolume({ scene, renderer: renderer as never, device: d.device, walk: () => walk, level: () => MEDIUM, look: () => ({ colour: 0x888888 }) as never, ground: () => 0, lamps: () => null, further: () => eyes.slice(1) });
  const inside = volume as unknown as { light: VoxelVolumeLight; windows: VolumeWindowSets<B>; bricks: Map<number, B> };
  eyes[0]!.position.toArray(inside.light.eye);
  const frames = (n: number): void => {
    for (let k = 0; k < n; k += 1) {
      // (With nothing drawn the update has its turn ten times a second.)
      vi.advanceTimersByTime(VOLUME_UNDRAWN_MS + 1);
      volume.frame();
    }
  };
  /** The level-0 bricks kept of room `n`. */
  const roomOf = (n: number): B[] => [...inside.bricks.values()].filter((b) => b.level === 0 && b.bx >= n * 16 - 2 && b.bx < n * 16 + 6);
  /** What lit programs read by now. */
  const shown = () => {
    const { light, windows } = inside;
    return { set: windows.used.findIndex((s) => s.gpu.indexTex === light.index.value), corner: light.originNodes[0]!.value.toArray(), across: (light as unknown as { across: { value: number } }).across.value };
  };
  return { d, volume, eyes, frames, roomOf, shown, corners, windows: inside.windows, light: inside.light };
}

describe('the light volume with two players', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['performance'] }));
  afterEach(() => void vi.useRealTimers());

  const settle = ({ volume, frames }: ReturnType<typeof rooms>): void => {
    for (let k = 0; k < 2000 && !volume.progress().settled; k += 1) frames(1);
    expect(volume.progress().settled).toBe(true);
  };

  it('keeps and lights once what both have round them, goes on from it when they part, and forgets what is round nobody', async () => {
    const r = rooms();
    r.frames(2);
    await r.d.give();
    settle(r);
    expect(r.windows.used).toHaveLength(1);
    const kept = [0, 1, 2].map((n) => r.roomOf(n).length);
    expect(kept).toEqual([kept[0], kept[0], 0]);
    expect(kept[0]).toBeGreaterThan(20);
    const before = new Map([0, 1].flatMap((n) => r.roomOf(n)).map((b) => [b, [b.slot, b.updates]]));

    // The second goes to the third room: the light of the other two stands as it was.
    moveEye(r.eyes[1]!, 66, 1, 2);
    r.d.ran.length = 0;
    r.frames(1);
    expect(r.windows.used).toHaveLength(2);
    for (const [b, [slot, updates]] of before) expect([b.slot, b.updates >= updates!, b.published]).toEqual([slot, true, true]);
    settle(r);
    expect([0, 1, 2].map((n) => r.roomOf(n).length)).toEqual([kept[0], kept[0], kept[0]]);
    for (const [b, [slot]] of before) expect(b.slot).toBe(slot);
    // The middle room is found by both players' indexes, by the same slots, the outer ones each by its own.
    const found = (n: number): number[] => r.windows.used.map(({ index }) => r.roomOf(n).filter((b) => index.words[index.place(0, b.bx, b.by, b.bz)] === b.slot + 1).length);
    expect([0, 1, 2].map(found)).toEqual([[kept[0], 0], [kept[0], kept[0]], [0, kept[0]]]);

    // They meet again: the third room is round nobody.
    moveEye(r.eyes[1]!, 3, 1, 2);
    r.frames(1);
    expect([r.windows.used.length, ...[0, 1, 2].map((n) => r.roomOf(n).length)]).toEqual([1, kept[0], kept[0], 0]);
    settle(r);
    r.volume.dispose();
  });

  it('updates the bricks of each set in its own windows, a dispatch each, and each picture finds its light by its player\'s', async () => {
    const r = rooms();
    moveEye(r.eyes[1]!, 66, 1, 2);
    r.frames(2);
    await r.d.give();
    settle(r);
    r.volume.relightAll();
    r.d.ran.length = r.corners.length = 0;
    r.frames(1);
    const { used } = r.windows;
    expect(r.d.ran.filter((l) => l === UPDATE)).toHaveLength(2);
    expect(r.corners).toEqual(used.map((s) => s.origins[0]));
    expect(used[0]!.origins[0]).not.toEqual(used[1]!.origins[0]);
    // The index of lamp lists each is bound to is its own.
    expect(used.map((s) => (s.bound!.group as { entries: { resource: { buffer: unknown } }[] }).entries[9]!.resource.buffer)).toEqual(used.map((s) => s.gpu.lampIndex));
    expect(new Set(used.map((s) => s.gpu.lampIndex)).size).toBe(2);
    const own = (n: number) => ({ set: n, corner: used[n]!.origins[0], across: used[n]!.dims[0]![0] });
    r.volume.enter(r.eyes[1]!);
    expect(r.shown()).toEqual(own(1));
    r.volume.enter(r.eyes[0]!);
    expect(r.shown()).toEqual(own(0));
    // Between frames it is the first picture's again.
    r.volume.enter(r.eyes[1]!);
    r.frames(1);
    expect(r.shown()).toEqual(own(0));
    r.volume.enter(r.eyes[1]!);
    r.volume.dispose();
    expect([r.shown().set, r.light.shown]).toEqual([0, 0]);
  });

  it('gives a draw of a plain material the other index once, and looks at none while there is one', () => {
    registerVoxelLightVolume();
    const indexes = [0, 1].map(() => uintTexture(4, 4, 'index'));
    const light = new VoxelVolumeLight({ pool: uintTexture(4, 4, 'pool'), indexTex: indexes[0]!, originNodes: VOLUME_LEVEL_WINDOWS.map(() => ({ value: new THREE.Vector3() })) });
    const draw = unchangedDraw(new THREE.MeshStandardNodeMaterial(), [light]);
    const unlit = unchangedDraw(new THREE.MeshStandardNodeMaterial());
    const full = (): boolean[] => [draw(), unlit()].map((r) => r === THREE.RenderObjectRefreshType.FULL);
    const windows = (number: number, at: number) => ({ number, origins: Array.from({ length: VOLUME_LEVELS }, () => [at, 0, 0]), dims: VOLUME_LEVEL_WINDOWS });
    light.show(windows(0, 1), indexes[0]!);
    // (Its first frame.)
    expect(full()).toEqual([true, true]);
    light.show(windows(0, 2), indexes[0]!);
    expect([full(), light.further]).toEqual([[false, false], false]);
    light.show(windows(light.another(), 3), indexes[1]!);
    expect([full(), full()]).toEqual([[true, false], [false, false]]);
    expect([light.index.value, light.originNodes[2]!.value.x]).toEqual([indexes[1], 3]);
    light.show(windows(0, 1), indexes[0]!);
    expect([full(), full()]).toEqual([[true, false], [false, false]]);
  });
});
