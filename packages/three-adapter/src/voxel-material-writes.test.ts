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
import { planKtx2Parts, readKtx2Layout, VOXEL_MATERIAL_POOL_BYTES_BY_TIER, voxelPoolSlots, type VoxelMaterialFaces } from '@thirdlight/project-model';

import * as THREE from 'three';

import type { LevelCopyRenderer } from './region-texture';
import { VOXEL_POOL_GROW_LAYERS_A_FRAME, VoxelMapPool } from './voxel-map-pool';
import { MaterialClasses, slotBytesAt, VOXEL_LEVEL_HYSTERESIS, VOXEL_QUARTER_LEVELS, type ClassRoom, type ClassSet, type SlotClass } from './voxel-material-levels';
import { VoxelMaterialPool, type VoxelMaterialPoolOptions, type VoxelMaterialPoolSource } from './voxel-material-pool';
import { VOXEL_TAIL_EDGE } from './voxel-material-writes';
import type { DecodedLevels, VoxelMapFile } from './voxel-slot-files';
import { VOXEL_SLOT_STRIDE } from './voxel-surface-sets';

const MIB = 1024 * 1024;
/** BC7: 4 × 4 texels a block, 16 bytes. */
const BC7_BYTES = (edge: number): number => Math.ceil(edge / 4) ** 2 * 16;

/** A KTX2 of a square `edge` with its whole chain, each level's stored bytes a token (the decoder below makes the real size). */
function testKtx2(edge: number): Uint8Array {
  const levels = Math.round(Math.log2(edge)) + 1;
  const indexEnd = 80 + levels * 24;
  const out = new Uint8Array(indexEnd + levels * 16);
  out.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const v = new DataView(out.buffer);
  v.setUint32(12, 145, true);
  v.setUint32(16, 1, true);
  v.setUint32(20, edge, true);
  v.setUint32(24, edge, true);
  v.setUint32(36, 1, true);
  v.setUint32(40, levels, true);
  // Smallest first after the index, 16 bytes a level.
  for (let k = 0; k < levels; k++) {
    const at = indexEnd + (levels - 1 - k) * 16;
    v.setUint32(80 + k * 24, at, true);
    v.setUint32(80 + k * 24 + 8, 16, true);
    v.setUint32(80 + k * 24 + 16, 16, true);
  }
  return out;
}

/** The file as stored: a head with the tail, then a part a larger level. */
function testSource(edge: number): VoxelMapFile {
  const bytes = testKtx2(edge);
  const r = readKtx2Layout(bytes);
  if (!r.ok) throw new Error(r.message);
  const parts = planKtx2Parts(r.layout, bytes.length, VOXEL_TAIL_EDGE)!;
  return { parts: parts.map((p) => ({ offset: p.offset, byteLength: p.length, levels: p.levels })), read: (i) => Promise.resolve(bytes.subarray(parts[i]!.offset, parts[i]!.offset + parts[i]!.length)) };
}

/** A transcoder standing for the page's: each level of the subset as BC7 blocks of its size. */
function testDecode(ktx2: Uint8Array): Promise<DecodedLevels> {
  const r = readKtx2Layout(ktx2);
  if (!r.ok) return Promise.reject(new Error(r.message));
  const w = r.layout.width;
  const mipmaps = r.layout.levels.map((_, k) => {
    const e = Math.max(1, w >>> k);
    return { data: new Uint8Array(BC7_BYTES(e)), width: e, height: e };
  });
  return Promise.resolve({ mipmaps, format: THREE.RGBA_BPTC_Format, type: THREE.UnsignedByteType, dispose: () => undefined });
}

const rgba = (): Promise<DecodedLevels> => Promise.resolve({ mipmaps: [{ data: new Uint8Array([128, 128, 128, 255]), width: 1, height: 1 }], format: THREE.RGBAFormat, type: THREE.UnsignedByteType, dispose: () => undefined });

interface CountedWrite {
  readonly texture: unknown;
  readonly level: number;
  readonly z: number;
  readonly y: number;
  readonly height: number;
  readonly bytes: number;
}

interface CountedCopy {
  readonly from: THREE.Texture;
  readonly to: THREE.Texture;
  readonly level: number;
  readonly z0: number;
  readonly z1: number;
}

/** A renderer that counts what it is asked to write and copy (the GPU textures are stand-ins keyed by three's texture). */
function countingRenderer(): { renderer: LevelCopyRenderer; writes: CountedWrite[]; copies: CountedCopy[]; gpu: (t: THREE.Texture) => object } {
  const writes: CountedWrite[] = [];
  const copies: CountedCopy[] = [];
  const made = new Map<object, object>();
  const gpu = (t: object): object => {
    let g = made.get(t);
    if (g === undefined) made.set(t, (g = { of: t }));
    return g;
  };
  const queue = {
    writeTexture: (dst: { texture: unknown; mipLevel?: number; origin: { x: number; y: number; z: number } }, data: ArrayBufferView, _l: unknown, size: { height: number }) => writes.push({ texture: dst.texture, level: dst.mipLevel ?? 0, z: dst.origin.z, y: dst.origin.y, height: size.height, bytes: data.byteLength }),
  };
  const renderer: LevelCopyRenderer = {
    backend: { device: { queue }, get: (o: object) => ({ texture: gpu(o) }), copyTextureToTexture: () => undefined },
    initTexture: (t: THREE.Texture) => void gpu(t),
    copyTextureToTexture: (from: THREE.Texture, to: THREE.Texture, box: THREE.Box3 | null, _at: THREE.Vector3 | null, level = 0) => copies.push({ from, to, level, z0: box?.min.z ?? 0, z1: box?.max.z ?? 0 }),
  };
  return { renderer, writes, copies, gpu };
}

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
