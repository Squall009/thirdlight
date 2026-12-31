import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { cpuRenderer, texel, type CpuRenderer } from './region-renderer-fixture';
import { GRID_GROW_AT, GRID_TRIM_SLACK, StoresInStep, VoxelShaderGrids, type StoreStep } from './voxel-grid-store';

const SIDE = 2;
const REGION_BYTES = SIDE ** 3 * 2;

interface Held {
  at: THREE.Vector3;
  entries: Uint16Array;
}

/** Entries no other `k` has. */
const entriesOf = (k: number): Uint16Array => new Uint16Array(SIDE ** 3).map((_, i) => (k * 131 + i + 1) & 0xffff);

/** One region handed out of `room` and written into each of its stores. */
function hold(r: CpuRenderer, room: StoresInStep, stores: readonly VoxelShaderGrids[], k: number): Held {
  const h = { at: room.allocate(r), entries: entriesOf(k) };
  for (const s of stores) s.upload(r, h.at, h.entries);
  return h;
}

/** Every held region's texels are in the texture drawn from now. */
function expectTexels(r: CpuRenderer, g: VoxelShaderGrids, held: readonly Held[]): void {
  for (const h of held) for (let z = 0; z < SIDE; z++) for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) {
    const e = h.entries[(z * SIDE + y) * SIDE + x]!;
    expect(texel(r, g.texture, h.at.x + x, h.at.y + y, h.at.z + z, 2)).toEqual([e & 0xff, e >> 8]);
  }
}

/** Regions along each axis of the texture drawn from now. */
const layerBytes = (g: VoxelShaderGrids): number => g.regionDims[0] * g.regionDims[1] * REGION_BYTES;

/** Frames until the size stops changing, each copying about `bytes`: the steps they did. */
function settle(r: CpuRenderer, room: StoresInStep, bytes: number): StoreStep[] {
  const steps: StoreStep[] = [];
  while (room.changing) steps.push(room.frame(r, bytes));
  return steps;
}

describe('a store grows beside the frames', () => {
  it('begins its larger texture while regions are still free, fills it a budget a frame and takes it whole, every region where it was', () => {
    const r = cpuRenderer(false, 2);
    const g = new VoxelShaderGrids({ side: SIDE });
    const room = new StoresInStep([g]);
    const held: Held[] = [];
    let k = 0;
    // The first texture is there at once (nothing to copy); filled until a sixteenth is free, nothing is begun.
    while (held.length < 64 * (1 - GRID_GROW_AT) - 1) held.push(hold(r, room, [g], k++));
    expect(room.frame(r, 1)).toEqual({ bytes: 0, trimmed: null });
    expect([g.capacity, room.changing]).toEqual([64, false]);
    held.push(hold(r, room, [g], k++));
    // One region came since the last frame, with four free: a quarter of the copy, however small the budget.
    const before = g.texture;
    const first = room.frame(r, 1);
    expect(first.bytes).toBe(layerBytes(g));
    expect([g.texture === before, room.changing, g.capacity]).toEqual([true, true, 64]);
    expectTexels(r, g, held);
    // Nothing else comes: a layer a frame at the least, the old texture drawn from until the last.
    const rest = settle(r, room, 1);
    expect(rest.map((s) => s.bytes)).toEqual([layerBytes(g), layerBytes(g), layerBytes(g)].map(() => 16 * REGION_BYTES));
    expect([g.capacity, g.grown]).toEqual([80, 2]);
    expect(g.texture).not.toBe(before);
    expectTexels(r, g, held);
    // No copy was the whole store at once.
    expect(Math.max(...r.copied) * 2).toBe(16 * REGION_BYTES);
    // The replaced texture goes two frames on.
    let gone = 0;
    before.addEventListener('dispose', () => gone++);
    room.frame(r, 1);
    expect(gone).toBe(0);
    room.frame(r, 1);
    expect(gone).toBe(1);
  });

  it('writes a region into both textures once the copy has passed it, and only into the one drawn from before', () => {
    const r = cpuRenderer(false, 2);
    const g = new VoxelShaderGrids({ side: SIDE });
    const room = new StoresInStep([g]);
    const held = Array.from({ length: 60 }, (_, k) => hold(r, room, [g], k));
    room.frame(r, 0);
    // The frame above copied what sixty arrivals asked for: all of it. A second growth, looked at half way.
    settle(r, room, Infinity);
    while (held.length < 75) held.push(hold(r, room, [g], held.length));
    room.frame(r, 0);
    settle(r, room, Infinity);
    while (held.length < 94) held.push(hold(r, room, [g], held.length));
    expect(room.changing).toBe(false);
    r.copied.length = 0;
    g.beginGrow();
    g.fill(r, 2 * layerBytes(g));
    const passed = held.filter((h) => h.at.z < 2 * SIDE);
    const ahead = held.filter((h) => h.at.z >= 2 * SIDE);
    expect(passed.length).toBeGreaterThan(0);
    expect(ahead.length).toBeGreaterThan(0);
    for (const h of passed) expect(g.placesOf(h.at).length).toBe(2);
    for (const h of ahead) expect(g.placesOf(h.at).length).toBe(1);
    // Every region rewritten while the copy is half way, those behind it and those ahead of it.
    const writes = r.writes;
    for (const [i, h] of held.entries()) {
      h.entries = entriesOf(1000 + i);
      g.upload(r, h.at, h.entries);
    }
    expect(r.writes - writes).toBe(2 * passed.length + ahead.length);
    expectTexels(r, g, held);
    settle(r, room, 1);
    expectTexels(r, g, held);
  });

  it('keeps ahead of the regions handed out, however small the budget: none is copied in the frame that runs out', () => {
    const r = cpuRenderer(false, 2);
    const g = new VoxelShaderGrids({ side: SIDE });
    const room = new StoresInStep([g]);
    const held: Held[] = [];
    // Three regions a frame until 600 are held, with next to no budget.
    let whole = 0;
    while (held.length < 600) {
      const grown = g.grown;
      for (let i = 0; i < 3; i++) held.push(hold(r, room, [g], held.length));
      if (g.grown > grown && grown > 0) whole++;
      room.frame(r, 1);
    }
    expect(g.grown).toBeGreaterThan(6);
    expect(whole).toBe(0);
    expectTexels(r, g, held);
  });

  it('finishes at once when a burst takes the last region, with nothing lost', () => {
    const r = cpuRenderer(false, 2);
    const g = new VoxelShaderGrids({ side: SIDE });
    const room = new StoresInStep([g]);
    const held = Array.from({ length: 61 }, (_, k) => hold(r, room, [g], k));
    g.beginGrow();
    g.fill(r, 1);
    // Two hundred regions in one frame: over the end of the texture several times.
    while (held.length < 261) held.push(hold(r, room, [g], held.length));
    expect(g.capacity).toBeGreaterThanOrEqual(261);
    expectTexels(r, g, held);
  });
});

describe('a store gives its end back beside the frames', () => {
  for (const webgl of [false, true]) {
    it(`keeps every region's texels through its growths and a trim (${webgl ? 'WebGL 2' : 'WebGPU'})`, () => {
      const r = cpuRenderer(webgl, 2);
      const g = new VoxelShaderGrids({ side: SIDE });
      const room = new StoresInStep([g]);
      const held = Array.from({ length: 200 }, (_, k) => hold(r, room, [g], k));
      expect(g.grown).toBeGreaterThan(2);
      expectTexels(r, g, held);
      // Everything added after the first size let go: it comes back to it, the first ones where they were.
      for (const h of held.splice(40)) room.release(h.at);
      expect(room.beginTrim(false)).toBe(true);
      const cap = g.capacity;
      const steps = settle(r, room, 1);
      expect(steps.length).toBe(4);
      expect(steps.map((s) => s.trimmed)).toEqual([null, null, null, []]);
      expect([cap > 200, g.capacity, g.shrunk]).toEqual([true, 64, 1]);
      expectTexels(r, g, held);
      expect(g.uploadedBytes).toBe(200 * REGION_BYTES);
    });

    it(`moves the regions held past the smaller size into its free ones, a few a frame, on ${webgl ? 'WebGL 2' : 'WebGPU'}`, () => {
      const r = cpuRenderer(webgl, 2);
      const g = new VoxelShaderGrids({ side: SIDE });
      const room = new StoresInStep([g]);
      const held = Array.from({ length: 200 }, (_, k) => hold(r, room, [g], k));
      // A jump: of the 200, ten in the first size and the last ten (at the grown end) kept.
      for (const h of held.splice(10, 180)) room.release(h.at);
      const cap = g.capacity;
      // Without moving, the ten at the end keep its size.
      expect(room.beginTrim(false)).toBe(false);
      expect(room.beginTrim(true)).toBe(true);
      const steps = settle(r, room, 3 * REGION_BYTES);
      // Four layers of the kept part, then three moved regions a frame.
      expect(steps.map((s) => s.bytes / REGION_BYTES)).toEqual([16, 16, 16, 16, 3, 3, 3, 1]);
      const moves = steps.at(-1)!.trimmed!;
      expect([moves.length, g.capacity]).toEqual([10, 64]);
      expect(g.capacity).toBeLessThan(cap / 2);
      const to = new Map(moves.map((m) => [m.from.toArray().join(), m.to]));
      for (const h of held) h.at = to.get(h.at.toArray().join()) ?? h.at;
      expectTexels(r, g, held);
      // The moved regions are in use where they went: the next 44 handed out fill the rest, none of the twenty's.
      const taken = new Set(held.map((h) => h.at.toArray().join()));
      for (let k = 0; k < 64 - 20; k++) expect(taken.has(room.allocate(r).toArray().join())).toBe(false);
      expect(g.count).toBe(64);
    });
  }

  it('writes a moved region where it is and where it goes, once it is copied', () => {
    const r = cpuRenderer(false, 2);
    const g = new VoxelShaderGrids({ side: SIDE });
    const room = new StoresInStep([g]);
    const held = Array.from({ length: 200 }, (_, k) => hold(r, room, [g], k));
    for (const h of held.splice(10, 180)) room.release(h.at);
    room.beginTrim(true);
    for (let i = 0; i < 5; i++) room.frame(r, 4 * REGION_BYTES);
    // The kept part and four of the ten moves are copied: every region rewritten now lands where it is read next.
    expect(held.map((h) => g.placesOf(h.at).length).sort().join('')).toBe('1'.repeat(6) + '2'.repeat(14));
    for (const [i, h] of held.entries()) {
      h.entries = entriesOf(1000 + i);
      g.upload(r, h.at, h.entries);
    }
    const moves = settle(r, room, 1).at(-1)!.trimmed!;
    const to = new Map(moves.map((m) => [m.from.toArray().join(), m.to]));
    for (const h of held) h.at = to.get(h.at.toArray().join()) ?? h.at;
    expectTexels(r, g, held);
  });

  it('gives a trim up when a region is handed out or given back before it is whole, its places free again', () => {
    for (const change of ['allocate', 'release'] as const) {
      const r = cpuRenderer(false, 2);
      const g = new VoxelShaderGrids({ side: SIDE });
      const room = new StoresInStep([g]);
      const held = Array.from({ length: 200 }, (_, k) => hold(r, room, [g], k));
      for (const h of held.splice(10, 180)) room.release(h.at);
      const cap = g.capacity;
      const free = cap - g.count;
      room.beginTrim(true);
      room.frame(r, 1);
      if (change === 'allocate') held.push(hold(r, room, [g], 500));
      else room.release(held.pop()!.at);
      expect([room.changing, g.capacity, g.shrunk]).toEqual([false, cap, 0]);
      expectTexels(r, g, held);
      // Every free region is handed out once: none was lost to the moves given up, none twice.
      const others = new Set(held.map((h) => h.at.toArray().join()));
      const left = change === 'allocate' ? free - 1 : free + 1;
      for (let i = 0; i < left; i++) {
        const at = room.allocate(r).toArray().join();
        expect(others.has(at)).toBe(false);
        others.add(at);
      }
      expect([others.size, g.capacity]).toEqual([cap, cap]);
    }
  });

  it('hands out its oldest part first and shrinks only past regions in use, keeping each one where it was', () => {
    const r = cpuRenderer(false, 2);
    const g = new VoxelShaderGrids({ side: SIDE });
    const room = new StoresInStep([g]);
    const held = Array.from({ length: 200 }, (_, k) => hold(r, room, [g], k));
    const cap = g.capacity;
    // Every region but the first 10 and the last one handed out given back: the last keeps the grown end in use.
    const last = held.pop()!;
    for (const h of held.splice(10)) room.release(h.at);
    expect(room.beginTrim(false)).toBe(false);
    // Freed regions go out again from the first size on, not from the end.
    const again = room.allocate(r);
    expect(Math.max(again.x, again.y, again.z)).toBeLessThan(4 * SIDE);
    room.release(again);
    room.release(last.at);
    expect(room.beginTrim(false)).toBe(true);
    settle(r, room, Infinity);
    expect(g.count).toBe(10);
    expect(g.capacity).toBeLessThan(cap);
    expect(g.count).toBeLessThanOrEqual(g.capacity * (1 - GRID_TRIM_SLACK));
    expectTexels(r, g, held);
    // And it grows again from there.
    for (let k = 0; k < 300; k++) held.push(hold(r, room, [g], 1000 + k));
    expect(g.count).toBe(310);
    expectTexels(r, g, held);
  });

  it('leaves a share of the smaller size free, and does not grow again from there', () => {
    const r = cpuRenderer(false, 2);
    const g = new VoxelShaderGrids({ side: SIDE });
    const room = new StoresInStep([g]);
    const held = Array.from({ length: 81 }, (_, k) => hold(r, room, [g], k));
    settle(r, room, Infinity);
    // 71 of 80 would leave less than an eighth free: 70 do not.
    while (held.length > 71) room.release(held.pop()!.at);
    const size = g.capacity;
    expect(size).toBe(100);
    expect(room.beginTrim(true)).toBe(false);
    room.release(held.pop()!.at);
    expect(70).toBeLessThanOrEqual(80 * (1 - GRID_TRIM_SLACK));
    expect(room.beginTrim(true)).toBe(true);
    settle(r, room, Infinity);
    expect(g.capacity).toBe(80);
    room.frame(r, 1);
    expect(room.changing).toBe(false);
    expectTexels(r, g, held);
  });
});

describe('stores in step', () => {
  it('hand out one origin, change their size in one frame and make one texture a frame', () => {
    const r = cpuRenderer(false, 2);
    const stores = [0, 1, 2].map(() => new VoxelShaderGrids({ side: SIDE }));
    const room = new StoresInStep(stores);
    const held = Array.from({ length: 60 }, (_, k) => hold(r, room, stores, k));
    // What came before the first frame is not a rate to keep up with: as if they had come long ago.
    settle(r, room, Infinity);
    const made: number[] = [];
    const init = r.initTexture;
    let n = 0;
    r.initTexture = (t) => {
      n++;
      init(t);
    };
    while (held.length < 75) held.push(hold(r, room, stores, held.length));
    r.copied.length = 0;
    // 75 arrivals between two frames ask for all of it at once; from the next on, a layer a frame.
    const textures = stores.map((s) => s.texture);
    const at: number[][] = [];
    room.frame(r, 1);
    while (room.changing) {
      n = 0;
      room.frame(r, 1);
      made.push(n);
      at.push(stores.map((s) => s.capacity));
    }
    for (const s of stores) expectTexels(r, s, held);
    expect(Math.max(0, ...made)).toBeLessThanOrEqual(1);
    // Never one store ahead of the others.
    for (const c of at) expect(new Set(c).size).toBe(1);
    expect(stores.every((s, i) => s.texture !== textures[i])).toBe(true);
  });

  it('says so when they part', () => {
    const r = cpuRenderer(false, 2);
    const stores = [new VoxelShaderGrids({ side: SIDE }), new VoxelShaderGrids({ side: SIDE })];
    const room = new StoresInStep(stores);
    room.allocate(r);
    stores[1]!.allocate(r);
    expect(() => room.allocate(r)).toThrow(/parted/);
  });
});

describe('regions uploaded together', () => {
  it('land where one upload each puts them, side by side ones in one write', () => {
    const r = cpuRenderer(false, 2);
    const g = new VoxelShaderGrids({ side: SIDE });
    const room = new StoresInStep([g]);
    const some = (n: number, k: number): Held[] => Array.from({ length: n }, (_, i) => ({ at: room.allocate(r), entries: entriesOf(k + i) }));
    const upload = (held: readonly Held[]): void => {
      const all = new Uint16Array(held.length * SIDE ** 3);
      held.forEach((h, i) => all.set(h.entries, i * SIDE ** 3));
      g.uploadAll(r, held.map((h) => h.at), new Uint8Array(all.buffer));
    };
    // Part of a row, then rows and layers beyond it, then regions out of order.
    const held = [...some(3, 0)];
    upload(held);
    const next = some(40, 100);
    upload(next);
    held.push(...next);
    const mixed = some(6, 300).reverse();
    upload(mixed);
    held.push(...mixed);
    expect(g.uploads).toBe(49);
    expectTexels(r, g, held);
  });

  it('are written into the texture being filled as well where the copy has passed', () => {
    const r = cpuRenderer(false, 2);
    const g = new VoxelShaderGrids({ side: SIDE });
    const room = new StoresInStep([g]);
    const held = Array.from({ length: 60 }, (_, k) => hold(r, room, [g], k));
    g.beginGrow();
    g.fill(r, 2 * layerBytes(g));
    expect(new Set(held.map((h) => g.placesOf(h.at).length))).toEqual(new Set([1, 2]));
    const again = held.map((h, k) => ({ at: h.at, entries: entriesOf(k + 500) }));
    const all = new Uint16Array(again.length * SIDE ** 3);
    again.forEach((h, i) => all.set(h.entries, i * SIDE ** 3));
    g.uploadAll(r, again.map((h) => h.at), new Uint8Array(all.buffer));
    expectTexels(r, g, again);
    settle(r, room, Infinity);
    expectTexels(r, g, again);
  });
});
