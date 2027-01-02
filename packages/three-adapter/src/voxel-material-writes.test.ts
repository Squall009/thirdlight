/**
 * The voxel material pool's writes land on frames by class and need, in row
 * bands within the frame's bytes: every set's tail before any larger level,
 * the nearest first, a 4K level spread over frames, and the table never
 * pointing at a level with a band missing. An array grows over frames, the
 * old one drawn until the copy is whole; where the textures are known first
 * (Play) it is made once. A counting renderer stands for the
 * GPU (the writes and copies it is asked for, counted); no clock. Two slot
 * classes for the albedo: every set a quarter slot, the nearest that fit the
 * memory promoted to full slots, moved once as they pass each other, the
 * table switching to a full slot only whole, never a copy and never past the
 * memory.
 */
import { describe, expect, it } from 'vitest';
import { VOXEL_ARRAY_MAX_BYTES, VOXEL_MATERIAL_POOL_BYTES_BY_TIER, voxelArrayLayers, voxelPoolSlots, type VoxelMaterialFaces } from '@thirdlight/project-model';
import { frameArbiter } from '@thirdlight/shared';

import * as THREE from 'three';

import { VOXEL_POOL_GROW_LAYERS_A_FRAME, VoxelMapPool } from './voxel-map-pool';
import { fullClassReach, MaterialClasses, slotBytesAt, VOXEL_LEVEL_HYSTERESIS, VOXEL_POOL_NEAR_METRES, VOXEL_QUARTER_LEVELS, type ClassRoom, type ClassSet, type SlotClass } from './voxel-material-levels';
import { VoxelMaterialPool, type VoxelMaterialPoolOptions, type VoxelMaterialPoolSource } from './voxel-material-pool';
import { DRAWN_NO_MORE_METRES } from './voxel-material-residency';
import { MaterialWrites, type MaterialWrite } from './voxel-material-writes';
import { BC7_BYTES, countingRenderer, rgba, testDecode, testSource, type CountedWrite } from './voxel-pool-fixture';
import { VOXEL_SLOT_STRIDE } from './voxel-surface-sets';

const MIB = 1024 * 1024;

/** A pool over test files of `edgeOf(texture)` texels, BC7, albedo only. */
function testPool(edgeOf: (texture: string) => number, opts: Partial<VoxelMaterialPoolOptions> & Pick<VoxelMaterialPoolOptions, 'slotEdge'>): VoxelMaterialPool {
  const source: VoxelMaterialPoolSource = { file: (_map, t) => Promise.resolve(testSource(edgeOf(t))), decode: testDecode, decodeRgba: rgba };
  return new VoxelMaterialPool(source, { slotsAt: () => 64, nearMetres: 64, inFlight: 64, ...opts });
}

const albedoFaces = (ids: readonly number[]): Map<number, VoxelMaterialFaces> => new Map(ids.map((m) => [m, [{ albedo: `t${m}` }, null, null] as VoxelMaterialFaces]));

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** The slot and detail limit the table holds for a material's wall albedo's full slot (null: none). */
function tableSlot(pool: VoxelMaterialPool, m: number): { slot: number; limit: number } | null {
  return slotOf(pool.values(m)!.layers.albedo[0]);
}

/** The same for its quarter slot. */
function quarterSlot(pool: VoxelMaterialPool, m: number): { slot: number; limit: number } | null {
  return slotOf(pool.values(m)!.quarter[0]);
}

/** Whether a counted write went into one of a pool's albedo arrays, a grown one's earlier array too (`albedo`: the full slots'; `quarter`: the quarter ones', a quarter of their edge). */
const inArray = (pool: VoxelMaterialPool, id: 'albedo' | 'quarter') => (w: CountedWrite): boolean => ((w.texture as { of: THREE.Texture }).of.image as { width: number }).width === pool.stats.slotEdge >>> (id === 'quarter' ? VOXEL_QUARTER_LEVELS : 0);

function slotOf(v: number): { slot: number; limit: number } | null {
  if (v < 0) return null;
  const whole = Math.floor(v);
  return { slot: whole % VOXEL_SLOT_STRIDE, limit: Math.floor(whole / VOXEL_SLOT_STRIDE) };
}

describe('the material pool writes by class and need, in row bands', () => {
  it('writes every level of 128² or less of all 10 sets before any larger level, the nearest set first among the larger', async () => {
    const pool = testPool(() => 512, { slotEdge: 512 });
    const ids = Array.from({ length: 10 }, (_, i) => i + 1);
    pool.setFaces(albedoFaces(ids));
    // Nearest last in the list: the order of the uses is not the order of need. All within the near distance (each
    // set wants its finest level).
    const uses = ids.map((m) => ({ x: (11 - m) * 5, y: 0, z: 0, radius: 1, materials: [m] }));
    for (let i = 0; i < 6; i++) {
      pool.frame(null, [0, 0, 0], [0, 0, 0], uses, i * 33, 4 * MIB);
      await settle();
    }
    const { renderer, writes } = countingRenderer();
    for (let i = 6; i < 40 && pool.stats.resident < 10; i++) {
      pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, i * 33, 4 * MIB);
      await settle();
    }
    expect(pool.stats.resident).toBe(10);
    const edgeOf = (w: CountedWrite): number => Math.max(1, 512 >>> w.level);
    // The full albedo array's writes (the quarter slots' 128² levels and less are all tails, written with them).
    const full = writes.filter(inArray(pool, 'albedo'));
    expect(writes.filter(inArray(pool, 'quarter'))).toHaveLength(80);
    const tail = full.filter((w) => edgeOf(w) <= 128);
    const larger = full.filter((w) => edgeOf(w) > 128);
    // 512² has 10 levels: 8 of 128² or less, 2 larger; each level here fits a frame whole (one band).
    expect(tail).toHaveLength(80);
    expect(larger).toHaveLength(20);
    expect(writes.indexOf(tail[tail.length - 1]!)).toBeLessThan(writes.indexOf(larger[0]!));
    expect(Math.max(...writes.filter(inArray(pool, 'quarter')).map((w) => writes.indexOf(w)))).toBeLessThan(writes.indexOf(larger[0]!));
    // Material 10 is used nearest: its 256² level is the first larger write, its 512² the next.
    const nearest = tableSlot(pool, 10)!.slot;
    expect(larger.slice(0, 2).map((w) => [w.z, edgeOf(w)])).toEqual([
      [nearest, 256],
      [nearest, 512],
    ]);
  });

  it('writes a 4096² level as 4 bands or more at a 4 MiB frame, and the table never points at a level with a band missing', async () => {
    const pool = testPool(() => 4096, { slotEdge: 4096, slotsAt: () => 2 });
    pool.setFaces(albedoFaces([1]));
    const uses = [{ x: 0, y: 0, z: 0, radius: 4, materials: [1] }];
    const { renderer, writes } = countingRenderer();
    // Rows written by (slot, level).
    const rows = new Map<string, number>();
    let counted = 0;
    let limits = 0;
    for (let i = 0; i < 60 && !(pool.stats.resident === 1 && pool.stats.uploads === 24); i++) {
      pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, i * 33, 4 * MIB);
      await settle();
      for (; counted < writes.length; counted++) {
        const w = writes[counted]!;
        if (!inArray(pool, 'albedo')(w)) continue;
        const k = `${w.z}:${w.level}`;
        rows.set(k, (rows.get(k) ?? 0) + Math.ceil(w.height / 4));
      }
      const t = tableSlot(pool, 1);
      if (t === null) continue;
      limits++;
      for (let level = t.limit; level <= 12; level++) expect(rows.get(`${t.slot}:${level}`), `level ${level} whole once the table points at ${t.limit}`).toBe(Math.ceil(Math.max(1, 4096 >>> level) / 4));
    }
    // The quarter slot's 11 levels and the full slot's 13.
    expect(pool.stats.uploads).toBe(11 + 13);
    expect(tableSlot(pool, 1)!.limit).toBe(0);
    // The full slot is pointed at whole (at once at level 0); the quarter one sharpened as its levels came.
    expect(limits).toBeGreaterThan(0);
    const top = writes.filter((w) => w.level === 0 && inArray(pool, 'albedo')(w));
    expect(top.length).toBeGreaterThanOrEqual(4);
    for (const w of top) expect(w.bytes).toBeLessThanOrEqual(4 * MIB);
    expect(top.reduce((n, w) => n + w.bytes, 0)).toBe(BC7_BYTES(4096));
    // No frame wrote more than its bytes (a band never passes what is left of the frame).
    expect(Math.max(...writes.map((w) => w.bytes))).toBeLessThanOrEqual(4 * MIB);
    expect(pool.stats.bands).toBe(writes.length);
    expect(pool.stats.bands).toBeGreaterThanOrEqual(24 + 3);
  });
});

describe('the bytes of the written levels', () => {
  const ROWS = 4;
  const ROW_BYTES = 16;
  const write = (slot: number, data = new Uint8Array(ROWS * ROW_BYTES)): MaterialWrite => ({ map: 'albedo', key: slot, slot, ask: 1, level: 0, edge: 256, rows: ROWS, rowBytes: ROW_BYTES, data, place: [slot, 0, 0] });
  const kept = (ws: readonly MaterialWrite[]): number[] => ws.map((w) => w.data.byteLength);

  it('are given back with the last band of each, not before', () => {
    const writes = new MaterialWrites();
    const ws = [write(1), write(2)];
    for (const w of ws) writes.push(w);
    const seen: number[] = [];
    const drain = (bytes: number): number => writes.drain(bytes, (w, _row, rows) => (seen.push(w.data.byteLength), rows * ROW_BYTES));
    drain(3 * ROW_BYTES);
    expect(kept(ws)).toEqual([64, 64]);
    drain(3 * ROW_BYTES);
    expect(kept(ws)).toEqual([0, 64]);
    drain(ROWS * ROW_BYTES);
    expect(kept(ws)).toEqual([0, 0]);
    expect(seen).toEqual([64, 64, 64, 64]);
  });

  it('tracks queued bytes across push, drain, dropSlot, and clear', () => {
    const writes = new MaterialWrites();
    expect(writes.bytes).toBe(0);
    const a = write(1);
    const b = write(2);
    const c = write(3);
    writes.push(a);
    writes.push(b);
    writes.push(c);
    expect(writes.bytes).toBe(3 * ROWS * ROW_BYTES);
    writes.drain(2 * ROW_BYTES, (_w, _row, rows) => rows * ROW_BYTES);
    // Partial band drain keeps the in-progress level counted until its last band completes.
    expect(writes.bytes).toBe(3 * ROWS * ROW_BYTES);
    writes.drain(2 * ROW_BYTES, (_w, _row, rows) => rows * ROW_BYTES);
    expect(writes.bytes).toBe(2 * ROWS * ROW_BYTES);
    writes.dropSlot('albedo', 2);
    expect(writes.bytes).toBe(ROWS * ROW_BYTES);
    writes.clear('albedo');
    expect(writes.bytes).toBe(0);
  });

  it('go with the last of the levels that lie in one piece of memory', () => {
    const writes = new MaterialWrites();
    const buffer = new ArrayBuffer(2 * ROWS * ROW_BYTES);
    const ws = [0, 1].map((k) => write(k + 1, new Uint8Array(buffer, k * ROWS * ROW_BYTES, ROWS * ROW_BYTES)));
    for (const w of ws) writes.push(w);
    writes.drain(ROWS * ROW_BYTES, (_w, _row, rows) => rows * ROW_BYTES);
    expect(kept(ws)).toEqual([64, 64]);
    writes.drain(ROWS * ROW_BYTES, (_w, _row, rows) => rows * ROW_BYTES);
    expect(kept(ws)).toEqual([0, 0]);
  });

  it('go with a load that was let go, whether its slot was dropped or its turn came too late, and stay for a slot the array has yet to grow to', () => {
    const writes = new MaterialWrites();
    const ws = [write(1), write(2), write(3), write(4)];
    for (const w of ws) writes.push(w);
    // The first is begun, then its slot goes.
    writes.drain(ROW_BYTES, (_w, _row, rows) => rows * ROW_BYTES);
    writes.dropSlot('albedo', 1);
    writes.dropSlot('albedo', 2);
    expect(kept(ws)).toEqual([0, 0, 64, 64]);
    writes.drain(ROW_BYTES, (w) => (w.slot === 3 ? 'stale' : 'blocked'));
    expect(kept(ws)).toEqual([0, 0, 0, 64]);
    expect(writes.size).toBe(1);
  });
});

describe('the material pool grows its arrays over frames', () => {
  /** Bytes of one 16² BC7 slot with its chain (16², 8², 4², 2², 1²: 16 + 4 + 1 + 1 + 1 blocks). */
  const SLOT_BYTES = (16 + 4 + 1 + 1 + 1) * 16;

  it('grows 64 → 128 layers in 8 frames of 8 layers, the old array drawn until the swap, both counted meanwhile', () => {
    const { renderer, writes, copies } = countingRenderer();
    const pool = new VoxelMapPool('albedo', 16, 128, { firstLayers: 64 });
    expect(pool.accepts(THREE.RGBA_BPTC_Format, THREE.UnsignedByteType)).toBe(true);
    pool.writeRows(renderer, 0, 4, new Uint8Array(16), 0, 1);
    const old = pool.texture!;
    expect(pool.layers).toBe(64);
    expect(pool.bytes).toBe(64 * SLOT_BYTES);
    // 47 of 64 slots in use: under three quarters, nothing grows.
    expect(pool.step(renderer, 46)).toBe('idle');
    const steps: string[] = [];
    for (let frame = 0; frame < 20; frame++) {
      const before = copies.length;
      const step = pool.step(renderer, 47);
      steps.push(step);
      if (step === 'idle') break;
      // Every level of 8 layers a frame, each its own range of the old array.
      expect(copies.length - before).toBe(pool.levels);
      for (const c of copies.slice(before)) expect(c.z1 - c.z0).toBe(VOXEL_POOL_GROW_LAYERS_A_FRAME);
      if (step === 'copied') {
        expect(pool.texture).toBe(old);
        expect(pool.layers).toBe(64);
        // The old and the new array held at once, both counted.
        expect(pool.bytes).toBe((64 + 128) * SLOT_BYTES);
      }
      if (frame === 0) {
        // Slot 70 is past the old array: it waits for the swap. Slot 3 is copied: a write goes into both.
        expect(pool.writable(70)).toBe(false);
        const n = writes.length;
        pool.writeRows(renderer, 3, 4, new Uint8Array(16), 0, 1);
        expect(writes.length - n).toBe(2);
        expect(new Set(writes.slice(n).map((w) => w.texture)).size).toBe(2);
      }
    }
    expect(steps.filter((s) => s === 'copied')).toHaveLength(7);
    expect(steps.indexOf('swapped')).toBe(7);
    expect(new Set(copies.map((c) => c.z0))).toEqual(new Set([0, 8, 16, 24, 32, 40, 48, 56]));
    expect(pool.texture).not.toBe(old);
    expect(pool.layers).toBe(128);
    expect(pool.bytes).toBe(128 * SLOT_BYTES);
    expect(pool.writable(70)).toBe(true);
    expect(pool.made).toBe(2);
  });

  it('a pool over known edges (Play) makes one array at the count named for 41 sets of 2048² and grows 0 times', async () => {
    const slotsAt = (e: number): number => voxelPoolSlots(1024 * MIB, e, 1, 256);
    expect(slotsAt(2048)).toBeGreaterThan(41);
    const pool = testPool(() => 2048, { slotEdge: 2048, slotsAt, edgeOf: () => 2048, remakeAfterWrite: false, inFlight: 4 });
    const ids = Array.from({ length: 41 }, (_, i) => i + 1);
    pool.setFaces(albedoFaces(ids));
    const uses = ids.map((m) => ({ x: m, y: 0, z: 0, radius: 1, materials: [m] }));
    const { renderer, writes, copies } = countingRenderer();
    for (let i = 0; i < 400 && pool.stats.resident < 41; i++) {
      pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, i * 33, 64 * MIB);
      await settle();
    }
    expect(pool.stats.resident).toBe(41);
    expect(pool.stats.slotEdge).toBe(2048);
    expect(pool.stats.growSteps).toBe(0);
    expect(copies).toHaveLength(0);
    // One array a class, each made once at the count named.
    expect(new Set(writes.map((w) => w.texture)).size).toBe(2);
    expect((pool.textures.albedo!.image as { depth: number }).depth).toBe(41);
    expect((pool.textures.quarter!.image as { depth: number }).depth).toBe(41);
  });

  it('the editor\'s pool grows ahead over frames and every set ends drawn from the grown array', async () => {
    const pool = testPool(() => 256, { slotEdge: 256, inFlight: 4 });
    const ids = Array.from({ length: 20 }, (_, i) => i + 1);
    pool.setFaces(albedoFaces(ids));
    const uses = ids.map((m) => ({ x: m, y: 0, z: 0, radius: 1, materials: [m] }));
    const { renderer, writes } = countingRenderer();
    let bytesWhileGrowing = 0;
    for (let i = 0; i < 200 && pool.stats.resident < 20; i++) {
      const before = pool.stats.growSteps;
      pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, i * 33, 4 * MIB);
      await settle();
      if (pool.stats.growSteps > before) bytesWhileGrowing = Math.max(bytesWhileGrowing, pool.stats.bytes);
    }
    expect(pool.stats.resident).toBe(20);
    // 4 → 8 → 16 → 20 layers (the 20 planned: a class grows no further), each a copy spread over frames of 8 layers
    // (1 + 1 + 2 frames), the full and the quarter array alike.
    expect(pool.stats.growSteps).toBe(2 * 4);
    const array = pool.textures.albedo!;
    expect((array.image as { depth: number }).depth).toBe(20);
    expect((pool.textures.quarter!.image as { depth: number }).depth).toBe(20);
    // The transient arrays were counted: more than the final arrays' bytes at some grow's frame (16 + 20 layers).
    expect(bytesWhileGrowing).toBe((pool.stats.bytes / 20) * 36);
    // Every slot's last write went into the array drawn now or one copied into it; the table points at a slot whole.
    for (const m of ids) expect(tableSlot(pool, m)?.limit).toBe(0);
    expect(writes.length).toBeGreaterThan(0);
  });
});

describe('the material pool holds two slot classes for the albedo (quarter the base, full a promotion)', () => {
  const HIGH = VOXEL_MATERIAL_POOL_BYTES_BY_TIER.high;
  const QUARTER = slotBytesAt(4096 >>> VOXEL_QUARTER_LEVELS);
  const FULL = 3 * slotBytesAt(4096);
  const room = (o: Partial<ClassRoom> = {}): ClassRoom => ({ budgetBytes: HIGH, quarterBytes: QUARTER, fullBytes: FULL, maxLayers: 2048, quarterLayers: 0, fullLayers: 0, ...o });
  const ranked = (n: number, step = 4): ClassSet[] => Array.from({ length: n }, (_, i) => ({ key: i + 1, distance: i * step }));
  const count = (c: MaterialClasses, n: number, k: SlotClass): number => Array.from({ length: n }, (_, i) => c.classOf(i + 1)).filter((x) => x === k).length;

  it('2 GiB, 4096² files, 300 ranked sets: every one a quarter slot and the nearest that fit (25) promoted, none on its mean until the layer cap', () => {
    expect(HIGH).toBe(2 * 1024 * MIB);
    const c = new MaterialClasses();
    c.plan(ranked(300), room());
    const full = Math.floor((HIGH - 300 * QUARTER) / FULL);
    expect(full).toBe(25);
    expect([c.quarterCount, c.fullCount]).toEqual([300, full]);
    expect(count(c, 300, 'mean')).toBe(0);
    // The promoted are the nearest.
    for (let k = 1; k <= 300; k++) expect(c.classOf(k)).toBe(k <= full ? 'full' : 'quarter');
    // The device's default 256 layers: 256 quarter slots, the 44 furthest on their means, one more promoted in the room.
    const capped = new MaterialClasses();
    capped.plan(ranked(300), room({ maxLayers: 256 }));
    expect([capped.quarterCount, capped.fullCount, count(capped, 300, 'mean')]).toEqual([256, Math.floor((HIGH - 256 * QUARTER) / FULL), 44]);
    for (let k = 257; k <= 300; k++) expect(capped.classOf(k)).toBe('mean');
  });

  it('one array holds only so many full slots, whatever the memory: the nearest 191 at 4096² promoted, the others on their quarter', () => {
    const most = voxelArrayLayers(slotBytesAt(4096));
    expect(most).toBe(191);
    // No array the size of the one a 32 GB card refused (192 layers, 4 GiB).
    expect(most * slotBytesAt(4096)).toBeLessThanOrEqual(VOXEL_ARRAY_MAX_BYTES);
    expect(voxelPoolSlots(64 * 1024 * MIB, 4096, 1, 2048)).toBe(191);
    const c = new MaterialClasses();
    c.plan(ranked(300), room({ budgetBytes: 14 * 1024 * MIB, fullMaxLayers: most }));
    expect([c.quarterCount, c.fullCount]).toEqual([300, 191]);
    for (let k = 1; k <= 300; k++) expect(c.classOf(k)).toBe(k <= 191 ? 'full' : 'quarter');
  });

  it('a pool given 14 GiB of memory never makes an array past what one may hold', async () => {
    const pool = testPool(() => 4096, { slotEdge: 4096, slotsAt: (e) => voxelPoolSlots(14 * 1024 * MIB, e, 1, 2048), budgetBytes: 14 * 1024 * MIB, maxLayers: 2048, edgeOf: () => 4096, remakeAfterWrite: false, inFlight: 16 });
    const ids = Array.from({ length: 230 }, (_, i) => i + 1);
    pool.setFaces(albedoFaces(ids));
    const uses = ids.map((m) => ({ x: m * 0.5, y: 0, z: 0, radius: 0, materials: [m] }));
    const { renderer } = countingRenderer();
    for (let i = 0; i < 900 && pool.stats.maps.albedo.resident < 191; i++) {
      pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, i * 33, 512 * MIB);
      await settle();
    }
    expect(pool.stats.maps.albedo.resident).toBe(191);
    expect(pool.stats.maps.albedo.bytes).toBeLessThanOrEqual(VOXEL_ARRAY_MAX_BYTES);
    pool.dispose();
  }, 60_000);

  it('moves a set walking away out of the full class once (it ranks the hysteresis nearer while it holds it), and never plans past the arrays already held', () => {
    const c = new MaterialClasses();
    const at = (d1: number): ClassSet[] => [{ key: 1, distance: d1 }, ...Array.from({ length: 60 }, (_, i) => ({ key: i + 2, distance: 10 + i * 4 }))];
    const promoted = Math.floor((HIGH - 61 * QUARTER) / FULL);
    // The nearest other left out while set 1 holds a full slot.
    const line = 10 + (promoted - 1) * 4;
    c.plan(at(0), room());
    expect([c.classOf(1), c.fullCount]).toEqual(['full', promoted]);
    // Past the line but within the hysteresis: it keeps the class.
    c.plan(at(line * 1.2), room());
    expect(c.classOf(1)).toBe('full');
    // Past it by the hysteresis: it leaves, the next other promoted.
    c.plan(at(line * VOXEL_LEVEL_HYSTERESIS + 2), room());
    expect([c.classOf(1), c.classOf(promoted + 1), c.fullCount]).toEqual(['quarter', 'full', promoted]);
    // Back within the hysteresis of the line, not nearer than the set holding the class now: it stays quarter.
    c.plan(at(line * 1.2), room());
    expect(c.classOf(1)).toBe('quarter');
    // Arrays grown for another plan stay reserved: with 40 full layers held, the quarters only fit what is left.
    const held = new MaterialClasses();
    held.plan(ranked(300), room({ fullLayers: 30 }));
    expect(held.fullCount).toBeLessThanOrEqual(30);
    expect(held.quarterCount * QUARTER + 30 * FULL).toBeLessThanOrEqual(HIGH);
  });

  it('a 300-set pool at 4096² under 2 GiB: 300 quarter slots and 25 full albedo slots, the full one pointed at only whole, the arrays never past the memory', async () => {
    const pool = testPool(() => 4096, { slotEdge: 4096, slotsAt: (e) => voxelPoolSlots(HIGH, e, 1, 2048), budgetBytes: HIGH, maxLayers: 2048, edgeOf: () => 4096, remakeAfterWrite: false, inFlight: 16 });
    const ids = Array.from({ length: 300 }, (_, i) => i + 1);
    pool.setFaces(albedoFaces(ids));
    const uses = ids.map((m) => ({ x: m * 2, y: 0, z: 0, radius: 0, materials: [m] }));
    const { renderer, copies } = countingRenderer();
    let most = 0;
    for (let i = 0; i < 600 && !(pool.ready() && pool.stats.quarter.resident === 300 && pool.stats.maps.albedo.resident === 25); i++) {
      pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, i * 33, 512 * MIB);
      await settle();
      most = Math.max(most, pool.stats.bytes);
      for (const m of ids.slice(0, 30)) {
        const t = tableSlot(pool, m);
        if (t !== null) expect(t.limit, `set ${m}'s full albedo pointed at before it is whole`).toBe(0);
      }
    }
    expect(pool.ready()).toBe(true);
    expect([pool.stats.quarterPlanned, pool.stats.fullPlanned]).toEqual([300, 25]);
    expect(pool.stats.quarter.resident).toBe(300);
    expect(pool.stats.maps.albedo.resident).toBe(25);
    expect(pool.stats.overflow).toBe(0);
    for (const m of ids) expect(quarterSlot(pool, m)?.limit, `set ${m}`).toBe(0);
    expect(ids.filter((m) => tableSlot(pool, m) !== null)).toEqual(ids.slice(0, 25));
    expect(most).toBeLessThanOrEqual(HIGH);
    expect(copies).toHaveLength(0);
    expect(pool.stats.promotions).toBe(25);
  });

  it('promotes a set walking near and demotes the one it passes: no copy, the memory never passed, the table switching to the full slot after its last band', async () => {
    // Room for 300 quarter slots of 256² and two full sets (the budget's own count, Play's known edges).
    const q = slotBytesAt(256 >>> VOXEL_QUARTER_LEVELS);
    const budget = 10 * q + 2 * 3 * slotBytesAt(256);
    const pool = testPool(() => 256, { slotEdge: 256, slotsAt: () => 2, budgetBytes: budget, maxLayers: 256, edgeOf: () => 256, remakeAfterWrite: false, inFlight: 8 });
    pool.setFaces(albedoFaces([1, 2, 3]));
    const uses = [1, 2, 3].map((m) => ({ x: m * 10, y: 0, z: 0, radius: 0, materials: [m] }));
    const { renderer, writes, copies } = countingRenderer();
    let t = 0;
    let most = 0;
    const seen: (number | null)[] = [];
    const walk = async (x: number, frames: number): Promise<void> => {
      for (let i = 0; i < frames; i++) {
        pool.frame(renderer, [x, 0, 0], [0, 0, 0], uses, (t += 33), MIB / 4);
        await settle();
        most = Math.max(most, pool.stats.bytes);
        const s = tableSlot(pool, 3)?.limit ?? null;
        if (s !== seen[seen.length - 1]) seen.push(s);
      }
    };
    await walk(0, 60);
    expect(pool.ready()).toBe(true);
    expect([tableSlot(pool, 1)?.limit, tableSlot(pool, 2)?.limit, tableSlot(pool, 3)]).toEqual([0, 0, null]);
    expect(quarterSlot(pool, 3)?.limit).toBe(0);
    expect([pool.stats.promotions, pool.stats.demotions]).toEqual([2, 0]);
    // To x = 40: set 3 is nearest, set 1 furthest (30 m: past 20 m × the hysteresis of set 2's 20 m? set 1 at 30 m, set 3 at 10 m).
    const before = writes.length;
    await walk(40, 60);
    expect([pool.stats.promotions, pool.stats.demotions]).toEqual([3, 1]);
    expect(tableSlot(pool, 1)).toBeNull();
    expect(quarterSlot(pool, 1)?.limit).toBe(0);
    expect(tableSlot(pool, 3)?.limit).toBe(0);
    // The table went from no full slot straight to the whole one: never a partial level.
    expect(seen).toEqual([null, 0]);
    // The promotion loaded its levels into its full slot (written, never copied), within the memory every frame.
    expect(writes.length - before).toBe(9);
    expect(copies).toHaveLength(0);
    expect(most).toBeLessThanOrEqual(budget);
  });
});

describe('the material pool asks for full slots only where they are read', () => {
  const QUARTER = slotBytesAt(4096 >>> VOXEL_QUARTER_LEVELS);
  const FULL = 3 * slotBytesAt(4096);
  const room = (o: Partial<ClassRoom> = {}): ClassRoom => ({ budgetBytes: 64 * 1024 * MIB, quarterBytes: QUARTER, fullBytes: FULL, maxLayers: 2048, quarterLayers: 0, fullLayers: 0, reachMetres: 100, ...o });

  it('whatever the memory: past the reach a set has its quarter slot alone, a slot asked for before it left is let go, one that is filled stays', () => {
    const c = new MaterialClasses();
    const at = (near: number, far: number, filled = false): ClassSet[] => [{ key: 1, distance: near, filled }, { key: 2, distance: far, filled }];
    c.plan(at(99, 101), room());
    expect([c.classOf(1), c.classOf(2)]).toEqual(['full', 'quarter']);
    // A little farther it still comes in; past the hysteresis nobody will read it soon.
    c.plan(at(100 * VOXEL_LEVEL_HYSTERESIS - 1, 101), room());
    expect(c.classOf(1)).toBe('full');
    c.plan(at(100 * VOXEL_LEVEL_HYSTERESIS + 1, 101), room());
    expect(c.classOf(1)).toBe('quarter');
    c.plan(at(50, 60), room());
    c.plan(at(900, 901, true), room());
    expect([c.classOf(1), c.classOf(2)]).toEqual(['full', 'full']);
    // Not where one within reach needs the room.
    c.plan([{ key: 1, distance: 900, filled: true }, { key: 2, distance: 901, filled: true }, { key: 3, distance: 10 }], room({ budgetBytes: 3 * QUARTER + 2 * FULL }));
    expect([c.classOf(1), c.classOf(2), c.classOf(3)]).toEqual(['full', 'quarter', 'full']);
  });

  it('every set its quarter slot before the ones within reach a full one', () => {
    const c = new MaterialClasses();
    c.plan([1, 2, 3, 4].map((key) => ({ key, distance: key * 60 })), room({ budgetBytes: 4 * QUARTER + FULL }));
    expect([1, 2, 3, 4].map((k) => c.classOf(k))).toEqual(['full', 'quarter', 'quarter', 'quarter']);
  });

  it('what nothing drawn holds any more keeps what it has while there is room, and asks for nothing', () => {
    const c = new MaterialClasses();
    c.plan([{ key: 1, distance: 10 }, { key: 2, distance: 300 }], room());
    const gone = [{ key: 1, distance: DRAWN_NO_MORE_METRES + 1, filled: true }, { key: 2, distance: DRAWN_NO_MORE_METRES + 2 }];
    c.plan([...gone, { key: 3, distance: DRAWN_NO_MORE_METRES + 3 }], room());
    expect([1, 2, 3].map((k) => c.classOf(k))).toEqual(['full', 'quarter', 'mean']);
    // The same where the slots are handed out however far, as behind a loading screen.
    c.plan([...gone, { key: 3, distance: DRAWN_NO_MORE_METRES + 3 }], room({ reachMetres: Infinity }));
    expect([1, 2, 3].map((k) => c.classOf(k))).toEqual(['full', 'quarter', 'mean']);
    // The longest gone goes first.
    c.plan([{ key: 4, distance: 5 }, ...gone], room({ budgetBytes: 2 * QUARTER + FULL }));
    expect([4, 1, 2].map((k) => c.classOf(k))).toEqual(['full', 'quarter', 'mean']);
  });

  it('the faster the eye goes the farther ahead, and one put somewhere else no farther than the fastest', () => {
    expect(fullClassReach(0)).toBeGreaterThan(VOXEL_POOL_NEAR_METRES * VOXEL_LEVEL_HYSTERESIS);
    expect(fullClassReach(50) - fullClassReach(40)).toBeGreaterThan(20);
    expect(fullClassReach(90_000)).toBe(fullClassReach(60));
  });

  /** A pool over files counted as they are opened, and `look(x, uses)`: a few frames seen from there. */
  function counted(ids: readonly number[]): { pool: VoxelMaterialPool; opened: string[]; look(x: number, uses: readonly { x: number; m: number }[], frames?: number): Promise<void> } {
    const opened: string[] = [];
    const source: VoxelMaterialPoolSource = { file: (map, t) => (opened.push(`${map} ${t}`), Promise.resolve(testSource(256))), decode: testDecode, decodeRgba: rgba };
    const pool = new VoxelMaterialPool(source, { slotEdge: 256, slotsAt: () => 64, nearMetres: 64, inFlight: 64, edgeOf: () => 256, remakeAfterWrite: false });
    pool.setFaces(albedoFaces(ids));
    const { renderer } = countingRenderer();
    let t = 0;
    return {
      pool,
      opened,
      async look(x, uses, frames = 12) {
        for (let i = 0; i < frames; i++) {
          pool.frame(renderer, [x, 0, 0], [0, 0, 0], uses.map((u) => ({ x: u.x, y: 0, z: 0, radius: 0, materials: [u.m] })), (t += 1000), 512 * MIB);
          await settle();
        }
      },
    };
  }

  it('an eye that rises over a city and comes down again finds its textures: none is let go, none read again', async () => {
    const p = counted([1, 2, 3]);
    const city = [{ x: 0, m: 1 }, { x: 20, m: 2 }];
    await p.look(0, city);
    expect(p.pool.stats.maps.albedo.resident).toBe(2);
    const opened = p.opened.length;
    // From up there another material alone is drawn, far off.
    await p.look(0, [{ x: 900, m: 3 }]);
    expect(p.opened.slice(opened)).toHaveLength(1);
    expect(p.pool.stats.maps.albedo).toMatchObject({ resident: 2, evictions: 0, used: 0 });
    expect(p.pool.stats.quarter).toMatchObject({ resident: 3, used: 1 });
    await p.look(0, city);
    expect(p.opened).toHaveLength(opened + 1);
    expect(tableSlot(p.pool, 1)?.limit).toBe(0);
  });

  it('behind a loading screen what lies farther comes too, once what the start waits for is in; what is still to come when it is seen is not waited for', async () => {
    frameArbiter.cover(true);
    try {
      const p = counted([1, 2]);
      const far = [{ x: 10, m: 1 }, { x: 900, m: 2 }];
      await p.look(0, far, 1);
      expect(p.pool.stats.fullPlanned).toBe(1);
      await p.look(0, far);
      expect(p.pool.ready()).toBe(true);
      expect(p.pool.stats.maps.albedo.resident).toBe(2);
      const q = counted([1, 2]);
      await q.look(0, [{ x: 10, m: 1 }]);
      await q.look(0, far, 1);
      expect(q.pool.stats.fullPlanned).toBe(2);
      frameArbiter.cover(false);
      await q.look(0, far);
      expect(q.pool.stats.fullPlanned).toBe(1);
      expect(q.pool.stats.maps.albedo.resident).toBe(1);
    } finally {
      frameArbiter.cover(false);
    }
  });
});
