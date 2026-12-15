/**
 * The voxel material pool's writes land on frames by class and need, in row
 * bands within the frame's bytes: every set's tail before any larger level,
 * the nearest first, a 4K level spread over frames, and the table never
 * pointing at a level with a band missing. An array grows over frames, the
 * old one drawn until the copy is whole; where the textures are known first
 * (Play) it is made once. A counting renderer stands for the
 * GPU (the writes and copies it is asked for, counted); no clock. Levels
 * by need: one slot class a map, the sets within the near distance at
 * their finest level, the further ones read to a quarter of their edge and
 * the rest drawn from their means; a set walking near reads its finer
 * levels once.
 */
import { describe, expect, it } from 'vitest';
import { planKtx2Parts, readKtx2Layout, VOXEL_MATERIAL_POOL_BYTES_BY_TIER, voxelPoolSlots, type VoxelMaterialFaces } from '@thirdlight/project-model';

import * as THREE from 'three';

import type { LevelCopyRenderer } from './region-texture';
import { VOXEL_POOL_GROW_LAYERS_A_FRAME, VoxelMapPool } from './voxel-map-pool';
import { MaterialLevels, VOXEL_FAR_LEVELS, VOXEL_LEVEL_HYSTERESIS } from './voxel-material-levels';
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

/** The slot and detail limit the table holds for a material's wall albedo (null: none). */
function tableSlot(pool: VoxelMaterialPool, m: number): { slot: number; limit: number } | null {
  const v = pool.values(m)!.layers.albedo[0];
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
    const tail = writes.filter((w) => edgeOf(w) <= 128);
    const larger = writes.filter((w) => edgeOf(w) > 128);
    // 512² has 10 levels: 8 of 128² or less, 2 larger; each level here fits a frame whole (one band).
    expect(tail).toHaveLength(80);
    expect(larger).toHaveLength(20);
    expect(writes.indexOf(tail[tail.length - 1]!)).toBeLessThan(writes.indexOf(larger[0]!));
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
    for (let i = 0; i < 60 && !(pool.stats.resident === 1 && pool.stats.uploads === 13); i++) {
      pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, i * 33, 4 * MIB);
      await settle();
      for (; counted < writes.length; counted++) {
        const w = writes[counted]!;
        const k = `${w.z}:${w.level}`;
        rows.set(k, (rows.get(k) ?? 0) + Math.ceil(w.height / 4));
      }
      const t = tableSlot(pool, 1);
      if (t === null) continue;
      limits++;
      for (let level = t.limit; level <= 12; level++) expect(rows.get(`${t.slot}:${level}`), `level ${level} whole once the table points at ${t.limit}`).toBe(Math.ceil(Math.max(1, 4096 >>> level) / 4));
    }
    expect(pool.stats.uploads).toBe(13);
    expect(tableSlot(pool, 1)!.limit).toBe(0);
    expect(limits).toBeGreaterThan(4);
    const top = writes.filter((w) => w.level === 0);
    expect(top.length).toBeGreaterThanOrEqual(4);
    for (const w of top) expect(w.bytes).toBeLessThanOrEqual(4 * MIB);
    expect(top.reduce((n, w) => n + w.bytes, 0)).toBe(BC7_BYTES(4096));
    // No frame wrote more than its bytes (a band never passes what is left of the frame).
    expect(Math.max(...writes.map((w) => w.bytes))).toBeLessThanOrEqual(4 * MIB);
    expect(pool.stats.bands).toBe(writes.length);
    expect(pool.stats.bands).toBeGreaterThanOrEqual(13 + 3);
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
    expect(new Set(writes.map((w) => w.texture)).size).toBe(1);
    expect((pool.textures.albedo!.image as { depth: number }).depth).toBe(41);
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
    // 4 → 8 → 16 → 32 layers, each a copy spread over frames of 8 layers (1 + 1 + 2 frames).
    expect(pool.stats.growSteps).toBe(4);
    const array = pool.textures.albedo!;
    expect((array.image as { depth: number }).depth).toBe(32);
    // The transient arrays were counted: more than the final array's bytes at some grow's frame (16 + 32 layers).
    expect(bytesWhileGrowing).toBe((pool.stats.bytes / 32) * 48);
    // Every slot's last write went into the array drawn now or one copied into it; the table points at a slot whole.
    for (const m of ids) expect(tableSlot(pool, m)?.limit).toBe(0);
    expect(writes.length).toBeGreaterThan(0);
  });
});

describe('the material pool holds levels by need (one slot class a map)', () => {
  const HIGH = VOXEL_MATERIAL_POOL_BYTES_BY_TIER.high;
  const slotsAt = (e: number): number => voxelPoolSlots(HIGH, e, 1, 256);

  it('plans by distance under the map\'s memory: near at the finest level, beyond at a quarter, a set past the slots none; full size kept within the hysteresis', () => {
    const levels = new MaterialLevels();
    const set = (key: number, distance: number, finest = 0): { key: number; distance: number; finest: number; written: number } => ({ key, distance, finest, written: 13 });
    // Two slots of 64 bytes: the third set is planned no slot (its read stays at its asked level).
    levels.plan([set(1, 10), set(2, 100, 1), set(3, 200)], 13, 64, 2, 64);
    expect([levels.levelOf(1, 13), levels.levelOf(2, 13), levels.levelOf(3, 13)]).toEqual([0, 1 + VOXEL_FAR_LEVELS, VOXEL_FAR_LEVELS]);
    expect(levels.isFull(1)).toBe(true);
    // Walking away: full size until past the near distance × the hysteresis, then a quarter.
    levels.plan([set(1, 64 * VOXEL_LEVEL_HYSTERESIS - 1)], 13, 64, 2, 64);
    expect(levels.levelOf(1, 13)).toBe(0);
    levels.plan([set(1, 64 * VOXEL_LEVEL_HYSTERESIS + 1)], 13, 64, 2, 64);
    expect(levels.levelOf(1, 13)).toBe(VOXEL_FAR_LEVELS);
    // Coming back inside the hysteresis but past the near distance: a quarter still (it is full only once near).
    levels.plan([set(1, 70)], 13, 64, 2, 64);
    expect(levels.levelOf(1, 13)).toBe(VOXEL_FAR_LEVELS);
    // Levels written finer than asked are kept (they cost nothing more in their slot).
    levels.plan([{ key: 1, distance: 300, finest: 0, written: 0 }], 13, 64, 2, 64);
    expect(levels.levelOf(1, 13)).toBe(0);
  });

  it('200 sets at 4096² under the high budget: the nearest that fit hold slots, those within the near distance at full edge, the rest of them at a quarter, the others at their means; none near drawn at its mean', async () => {
    expect(slotsAt(4096)).toBe(32);
    const pool = testPool(() => 4096, { slotEdge: 4096, slotsAt, inFlight: 64 });
    const ids = Array.from({ length: 200 }, (_, i) => i + 1);
    pool.setFaces(albedoFaces(ids));
    // A set every 8 m: 8 within the 64 m near distance.
    const uses = ids.map((m) => ({ x: m * 8, y: 0, z: 0, radius: 0, materials: [m] }));
    const { renderer, writes } = countingRenderer();
    for (let i = 0; i < 400 && !pool.ready(); i++) {
      pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, i * 33, 256 * MIB);
      await settle();
    }
    expect(pool.ready()).toBe(true);
    expect(pool.stats.slots).toBe(32);
    expect(pool.stats.resident).toBe(32);
    expect(pool.stats.overflow).toBe(0);
    const limits = ids.map((m) => tableSlot(pool, m)?.limit ?? null);
    expect(limits.slice(0, 8)).toEqual(new Array(8).fill(0));
    expect(limits.slice(8, 32)).toEqual(new Array(24).fill(VOXEL_FAR_LEVELS));
    expect(limits.slice(32).filter((l) => l !== null)).toEqual([]);
    // The far sets' layers took no write finer than a quarter of the edge.
    const farLayers = new Set(ids.slice(8, 32).map((m) => tableSlot(pool, m)!.slot));
    expect(writes.filter((w) => farLayers.has(w.z) && w.level < VOXEL_FAR_LEVELS)).toEqual([]);
    expect(pool.stats.levelRaises).toBe(0);
  });

  it('a set walking near reads its finer levels once, the table switching when they are in; walking away and back keeps them', async () => {
    const pool = testPool(() => 4096, { slotEdge: 4096, slotsAt, inFlight: 4 });
    pool.setFaces(albedoFaces([1]));
    const uses = [{ x: 0, y: 0, z: 0, radius: 0, materials: [1] }];
    const { renderer, writes } = countingRenderer();
    const seen: number[] = [];
    let t = 0;
    const walk = async (x: number, frames: number): Promise<void> => {
      for (let i = 0; i < frames; i++) {
        pool.frame(renderer, [x, 0, 0], [0, 0, 0], uses, (t += 33), 8 * MIB);
        await settle();
        const l = tableSlot(pool, 1)?.limit;
        if (l !== undefined && l !== seen[seen.length - 1]) seen.push(l);
      }
    };
    await walk(200, 40);
    expect(seen[seen.length - 1]).toBe(VOXEL_FAR_LEVELS);
    expect(pool.ready()).toBe(true);
    const farWrites = writes.length;
    expect(writes.filter((w) => w.level < VOXEL_FAR_LEVELS)).toEqual([]);
    // Near: the parked load reads on; the table moves to a level only once its last band is written.
    await walk(10, 40);
    expect(seen[seen.length - 1]).toBe(0);
    expect(pool.stats.levelRaises).toBe(1);
    const nearWrites = writes.length;
    expect(nearWrites).toBeGreaterThan(farWrites);
    for (let i = 1; i < seen.length; i++) expect(seen[i]!).toBeLessThan(seen[i - 1]!);
    // Away inside the hysteresis, past it, and back: no read again, nothing written, the levels kept.
    await walk(64 * VOXEL_LEVEL_HYSTERESIS - 4, 10);
    await walk(400, 10);
    await walk(10, 10);
    expect(pool.stats.levelRaises).toBe(1);
    expect(writes.length).toBe(nearWrites);
    expect(tableSlot(pool, 1)?.limit).toBe(0);
  });
});
