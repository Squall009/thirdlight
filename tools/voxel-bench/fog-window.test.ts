/**
 * Fog's density window fed the way a page feeds it: the bench fog's lot (its hollow dug, then the mist flooded in as
 * a gas-only edit) streamed from region files by real derive workers, joined and batched by the voxel package's
 * draw batcher, drawn by a chunk view whose gas draws make the window, its uploads written to a recorder in place
 * of the GPU. The window's bytes are the voxels' densities and gases at each tier's cell (low's 1 m texel the mean
 * of 2 × 2 × 2 cells); a world without gas makes nothing; a gas-only edit sends only its chunks' boxes; a move reads
 * only the slabs it entered; the chunks' order does not change the bytes.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIGHTING_TIER_SETTINGS, type LightingTier } from '@thirdlight/project-model';
import { residentBytes } from '@thirdlight/shared';
import {
  applyEdit,
  canonicalEditCommand,
  ChunkDrawBatcher,
  chunkGrid,
  createWorldStore,
  DERIVED_PART,
  FloatingOrigin,
  GAS_WINDOW_TEXEL_BYTES,
  gasBoxMeet,
  gasChunkBox,
  gasWindowBoxTexels,
  jobRadius,
  MATERIAL_BITS,
  SHADER_BORDER_CELLS,
  SHADER_READ_DEPTH_CELLS,
  shaderGridSide,
  VOXEL_ROLE,
  VOXEL_SIZE_M,
  VoxelStreamer,
  WETNESS_MAX,
  WORLD_RULES,
  WorkerPool,
  type ChunkDrawBatch,
  type GasWindowBox,
  type PaletteStore,
} from '@thirdlight/voxel';
import { applyChunkDrawBatch, createVoxelSurface, FOG_WINDOW_STEP_TEXELS, FogDensityWindow, fogWindowTexel, VoxelChunkView, voxelRecordLooks, voxelStandInLook, type FogWindowRenderer, type FogWindowShape, type VoxelGridRenderer } from '@thirdlight/three-adapter';
import { BENCH_FOG_MATERIAL, fogFloodCommand, fogHollowStroke } from './bench-fog';
import { FOG_HOLLOW } from './lighting-cameras';
import { RegionSet } from './regions';
import { bundleWorker, DiskRegions, nodePoolWorker, REPO } from './stream-node';
import { TEST_WORLD_ID } from './test-world-id';

const grid = chunkGrid(32);
const E = grid.edge;
const MIST = BENCH_FOG_MATERIAL.voxel.id;
const TIERS: LightingTier[] = ['low', 'medium', 'high'];
const shapeOf = (tier: LightingTier): FogWindowShape => LIGHTING_TIER_SETTINGS[tier].fog;

/** A frame's one picture, seen from `eye`. */
function seenFrom(eye: THREE.Vector3): THREE.Camera[] {
  const camera = new THREE.Camera();
  camera.position.copy(eye);
  camera.updateMatrixWorld();
  return [camera];
}

/** The lot's ground (cells): grass to the surface at y 0, 8 m deep, round the bench hollow. */
function lotGround(): PaletteStore {
  const s = createWorldStore(grid);
  for (let x = -64; x < -8; x++) for (let z = -24; z < 32; z++) for (let y = -16; y < 0; y++) s.setVoxel(x, y, z, { material: 2, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 });
  return s;
}

/** Uploads written into one array a texture, as the GPU would hold them. */
class Recorder {
  readonly textures = new Map<object, Uint8Array>();
  readonly renderer: FogWindowRenderer;
  constructor() {
    const self = this;
    this.renderer = {
      initTexture: () => undefined,
      backend: {
        get: (t: object) => ({ texture: t }),
        copyTextureToTexture: () => undefined,
        device: {
          queue: {
            writeTexture(dst: { texture: THREE.Data3DTexture; origin: { x: number; y: number; z: number } }, data: Uint8Array, layout: { bytesPerRow: number; rowsPerImage: number }, size: { width: number; height: number; depthOrArrayLayers: number }): void {
              const t = dst.texture;
              const { width: W, height: H, depth: D } = t.image as { width: number; height: number; depth: number };
              let m = self.textures.get(t);
              if (m === undefined) self.textures.set(t, (m = new Uint8Array(W * H * D * GAS_WINDOW_TEXEL_BYTES)));
              for (let z = 0; z < size.depthOrArrayLayers; z++) for (let y = 0; y < size.height; y++) {
                const from = (z * layout.rowsPerImage + y) * layout.bytesPerRow;
                const to = (dst.origin.x + W * (dst.origin.y + y + H * (dst.origin.z + z))) * GAS_WINDOW_TEXEL_BYTES;
                m.set(data.subarray(from, from + size.width * GAS_WINDOW_TEXEL_BYTES), to);
              }
            },
          },
        },
      },
    } as unknown as FogWindowRenderer;
  }
}

/** The reference texel of the voxels: the mean density (0 … 255) and the densest gas (first in x, z, y order). */
function referenceTexel(s: PaletteStore, t: readonly number[], k: number): [number, number] {
  const v = { material: 0, role: 0, shape: 0, wetness: 0 };
  let sum = 0;
  let best = 0;
  let m = 0;
  for (let x = t[0]! * k; x < t[0]! * k + k; x++) for (let z = t[2]! * k; z < t[2]! * k + k; z++) for (let y = t[1]! * k; y < t[1]! * k + k; y++) {
    s.voxelAt(x, y, z, v);
    if (v.material === 0 || v.role !== VOXEL_ROLE.gas || v.shape === 0) continue;
    sum += v.shape;
    if (v.shape > best) [best, m] = [v.shape, v.material];
  }
  return [Math.round((sum * 255) / (15 * k * k * k)), m];
}

/** Every texel of the window as the GPU holds it (density, the slot's material), in the window's own order. */
function windowTexels(w: FogDensityWindow, rec: Recorder): Array<[number, number]> {
  const m = rec.textures.get(w.texture!) ?? new Uint8Array(w.size[0] * w.size[1] * w.size[2] * GAS_WINDOW_TEXEL_BYTES);
  const box = w.windowBox();
  const out: Array<[number, number]> = [];
  for (let z = box.lo[2]; z < box.hi[2]; z++) for (let y = box.lo[1]; y < box.hi[1]; y++) for (let x = box.lo[0]; x < box.hi[0]; x++) {
    const at = [x, y, z].map((t, a) => ((t % w.size[a]!) + w.size[a]!) % w.size[a]!);
    const i = (at[0]! + w.size[0] * (at[1]! + w.size[1] * at[2]!)) * GAS_WINDOW_TEXEL_BYTES;
    out.push([m[i]!, w.slotMaterials[m[i + 1]!]!]);
  }
  return out;
}

/** The window's texels compared with the voxels'; returns the gas texels (density above 0). */
function expectVoxels(w: FogDensityWindow, rec: Recorder, truth: PaletteStore, what: string): number {
  const got = windowTexels(w, rec);
  const box = w.windowBox();
  let i = 0;
  let gas = 0;
  let wrong = 0;
  const first: string[] = [];
  for (let z = box.lo[2]; z < box.hi[2]; z++) for (let y = box.lo[1]; y < box.hi[1]; y++) for (let x = box.lo[0]; x < box.hi[0]; x++, i++) {
    const want = referenceTexel(truth, [x, y, z], w.k);
    const [d, m] = got[i]!;
    if (d > 0) gas++;
    if (d !== want[0] || (want[0] > 0 && m !== want[1])) {
      wrong++;
      if (first.length < 4) first.push(`${x},${y},${z}: ${d}/${m} want ${want[0]}/${want[1]}`);
    }
  }
  expect(wrong, `${what}: ${first.join('; ')}`).toBe(0);
  return gas;
}

describe('fog\'s density window from real derive workers', () => {
  let dir = '';
  let workerFile = '';
  let pool: WorkerPool | null = null;
  let disk: DiskRegions | null = null;
  let s: VoxelStreamer;
  let view: VoxelChunkView;
  const truth = lotGround();
  const batches: ChunkDrawBatch[] = [];
  const rec = new Recorder();
  // The view's metres are cells × 0.5 (origin at 0): the eye stands over the bank.
  const eye = new THREE.Vector3(FOG_HOLLOW.seed[0], 1, FOG_HOLLOW.seed[2]);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tl-fog-window-'));
    workerFile = await bundleWorker('stream-worker-node', join(REPO, 'dist', 'voxel-bench', `stream-worker-fog-${process.pid}.mjs`));
    // The hollow dug, no gas yet: the world as written to its region files.
    applyEdit({ store: () => truth }, canonicalEditCommand(fogHollowStroke()));
    mkdirSync(join(dir, 'world'), { recursive: true });
    for (const [name, b] of new RegionSet(truth, 'stacked', 512, TEST_WORLD_ID).allFiles()) writeFileSync(join(dir, 'world', name), b);
    pool = new WorkerPool({ size: 2, create: () => nodePoolWorker(workerFile), timeoutMs: 10_000, maxQueued: 256 });
    disk = new DiskRegions(join(dir, 'world'));
    s = new VoxelStreamer({ store: createWorldStore(grid), source: disk.source(grid, 'stacked', 512), pool, ring: { loadRadius: 64, unloadRadius: 96, loadHeight: 48, unloadHeight: 80, nearRadius: 48 }, budgetBytes: 256 * 1024 * 1024, dependencyRadius: jobRadius(WORLD_RULES), derive: true, rules: WORLD_RULES, deriveMsPerUpdate: 10_000 });
    const surface = createVoxelSurface({ cellMetres: VOXEL_SIZE_M, side: shaderGridSide(E), border: SHADER_BORDER_CELLS, materialBits: MATERIAL_BITS, wetnessMax: WETNESS_MAX, readDepthCells: SHADER_READ_DEPTH_CELLS }, { look: voxelRecordLooks([BENCH_FOG_MATERIAL as never], voxelStandInLook), blendMetres: 0.25 });
    const gridRenderer: VoxelGridRenderer = { backend: { isWebGLBackend: true, get: () => ({}), copyTextureToTexture: () => undefined }, initTexture: () => undefined, copyTextureToTexture: () => undefined };
    view = new VoxelChunkView({ grid, origin: new FloatingOrigin({ grid, rebaseDistanceM: 512, origin: { x: 0, y: 0, z: 0 } }), surface, renderer: gridRenderer });
    const batcher = new ChunkDrawBatcher('w', s, 16, (b) => {
      batches.push(b);
      const done = applyChunkDrawBatch(view, b);
      batcher.drawn(done.chunkBytes, done.coarseBytes);
    });
    s.setFocus(Math.floor(eye.x / VOXEL_SIZE_M), Math.floor(eye.y / VOXEL_SIZE_M), Math.floor(eye.z / VOXEL_SIZE_M));
    await s.settle();
    await Promise.resolve();
  }, 180_000);

  afterAll(async () => {
    view?.dispose();
    pool?.close();
    await disk?.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(workerFile, { force: true });
  });

  it('makes nothing for a world without gas: no window, no texture, no bytes counted', () => {
    expect(batches.flatMap((b) => b.chunks).filter((c) => c.kind === 'draw').length).toBeGreaterThan(8);
    for (const tier of TIERS) view.gases.windowFrame(rec.renderer, seenFrom(eye), shapeOf(tier));
    expect(view.gases.window).toBeNull();
    expect(rec.textures.size).toBe(0);
    expect(residentBytes.read().fogWindow).toBeUndefined();
  });

  it('holds the voxels\' densities and gases at each tier\'s cell once the mist floods in as a gas-only edit', { timeout: 120_000 }, async () => {
    const flood = canonicalEditCommand(fogFloodCommand() as never);
    const done = s.edit(flood);
    applyEdit({ store: () => truth }, flood);
    expect(done.parts).toBe(DERIVED_PART.gas);
    await s.settle();
    await Promise.resolve();
    // The page was sent the chunks' gas alone.
    expect(batches.flatMap((b) => b.chunks).filter((c) => c.kind === 'gas' && c.gas !== undefined).length).toBeGreaterThan(2);
    const sizes: Record<string, number> = {};
    for (const tier of TIERS) {
      view.gases.windowFrame(rec.renderer, seenFrom(eye), shapeOf(tier));
      const w = view.gases.window!;
      expect(w.k).toBe(tier === 'low' ? 2 : 1);
      expect(w.size).toEqual(shapeOf(tier).windowCells);
      expect(w.gasChunks).toBeGreaterThan(2);
      const gas = expectVoxels(w, rec, truth, tier);
      expect(gas).toBeGreaterThan(tier === 'low' ? 300 : 2000);
      sizes[tier] = w.bytes();
      expect(residentBytes.read().fogWindow).toBe(w.bytes());
      expect(w.slotMaterials[1]).toBe(MIST);
      // A point in the bank reads the texel the voxels' cell lies in.
      const p = [FOG_HOLLOW.seed[0], FOG_HOLLOW.seed[1], FOG_HOLLOW.seed[2]];
      const box = w.box.value as THREE.Vector4;
      const phase = w.phase.value as THREE.Vector4;
      const t = fogWindowTexel(p, [box.x, box.y, box.z], [phase.x, phase.y, phase.z], w.texelM, w.size)!;
      const m = rec.textures.get(w.texture!)!;
      const want = referenceTexel(truth, [Math.floor(p[0]! / w.texelM), Math.floor(p[1]! / w.texelM), Math.floor(p[2]! / w.texelM)], w.k);
      expect(want[0]).toBeGreaterThan(200);
      expect(m[(t.texture[0] + w.size[0] * (t.texture[1] + w.size[1] * t.texture[2])) * GAS_WINDOW_TEXEL_BYTES]).toBe(want[0]);
      expect([box.w, phase.w]).toEqual([1, w.texelM]);
    }
    // Two bytes a texel, and one for every 8 × 8 × 8 of them: how far it is to the nearest gas.
    expect(sizes).toEqual({ low: 64 * 32 * 64 * 2 + 8 * 4 * 8, medium: 128 * 64 * 128 * 2 + 16 * 8 * 16, high: 256 * 64 * 256 * 2 + 32 * 8 * 32 });
  });

  it('sends only the boxes of the chunks a gas-only edit changed, and holds the voxels after it', { timeout: 120_000 }, async () => {
    view.gases.windowFrame(rec.renderer, seenFrom(eye), shapeOf('medium'));
    const w = view.gases.window!;
    const before = { ...w.stats };
    // A smoke of thinner mist laid over the bank's middle.
    const cells: number[] = [];
    for (let x = -38; x < -35; x++) for (let z = 1; z < 4; z++) cells.push(x, -4, z);
    const thin = canonicalEditCommand({ v: 2, grid: 0, kind: 'set', cells, voxel: { material: MIST, role: VOXEL_ROLE.gas, shape: 1, wetness: 0 } });
    const from = batches.length;
    expect(s.edit(thin).parts).toBe(DERIVED_PART.gas);
    applyEdit({ store: () => truth }, thin);
    await s.settle();
    await Promise.resolve();
    const changed = new Set(batches.slice(from).flatMap((b) => b.chunks).filter((c) => c.kind === 'gas').map((c) => `${c.cx},${c.cy},${c.cz}`));
    expect(changed.size).toBeGreaterThan(0);
    view.gases.windowFrame(rec.renderer, seenFrom(eye), shapeOf('medium'));
    let texels = 0;
    for (const key of changed) {
      const [cx, cy, cz] = key.split(',').map(Number) as [number, number, number];
      texels += gasWindowBoxTexels(gasBoxMeet(gasChunkBox(cx, cy, cz, E, w.k), w.windowBox()));
    }
    expect(w.stats.chunkReads - before.chunkReads).toBe(changed.size);
    expect(w.stats.texels - before.texels).toBe(texels);
    expect(w.stats.bytes - before.bytes).toBe(texels * GAS_WINDOW_TEXEL_BYTES);
    expect(w.stats.regions - before.regions).toBeGreaterThanOrEqual(changed.size);
    expect(w.stats.slabs - before.slabs).toBe(0);
    expect(texels).toBeLessThan((128 * 64 * 128) / 8);
    expectVoxels(w, rec, truth, 'after the edit');
  });

  it('reads only the slabs a move entered, across the texture\'s wrap, and holds the voxels after each', () => {
    for (const tier of ['low', 'medium'] as const) {
      view.gases.windowFrame(rec.renderer, seenFrom(eye), shapeOf(tier));
      const w = view.gases.window!;
      const [nx, ny, nz] = w.size;
      // A step along x, then along x and z at once, then up (the window holds the bank and stays), then all three: each a whole number of the window's steps.
      const stepM = FOG_WINDOW_STEP_TEXELS * w.texelM;
      const moves: Array<[number, number, number]> = [[stepM, 0, 0], [-2 * stepM, 0, stepM], [0, stepM, 0], [3 * stepM, -stepM, -stepM]];
      const at = eye.clone();
      for (const [dx, dy, dz] of moves) {
        const before = { ...w.stats };
        at.add(new THREE.Vector3(dx, dy, dz));
        view.gases.windowFrame(rec.renderer, seenFrom(at), shapeOf(tier));
        // Across the ground the window follows the eye; up and down only as far as the gas under it lets it (the bank
        // here fits the window's height, so it stays): the slabs are the window's own move.
        const m = [Math.abs(w.place.moved[0]), Math.abs(w.place.movedY), Math.abs(w.place.moved[1])];
        expect([m[0], m[2]], `${tier} ${dx},${dy},${dz}`).toEqual([Math.abs(dx), Math.abs(dz)].map((v) => Math.round(v / w.texelM)));
        // The entered texels: the union of the three slabs, none read twice.
        const entered = nx * ny * nz - (nx - m[0]!) * (ny - m[1]!) * (nz - m[2]!);
        expect(w.stats.texels - before.texels, `${tier} ${dx},${dy},${dz}`).toBe(entered);
        expect(w.stats.slabs - before.slabs).toBe(m.filter((v) => v > 0).length);
        expect(w.stats.chunkReads - before.chunkReads).toBe(0);
        expect(w.stats.clears - before.clears).toBe(0);
        expectVoxels(w, rec, truth, `${tier} after ${dx},${dy},${dz}`);
      }
      // A jump past the window's size: one clear, every gas chunk read again.
      const before = { ...w.stats };
      view.gases.windowFrame(rec.renderer, seenFrom(at.clone().add(new THREE.Vector3(300, 0, 0))), shapeOf(tier));
      expect(w.stats.clears - before.clears).toBe(1);
      expect(w.stats.slabs - before.slabs).toBe(0);
      view.gases.windowFrame(rec.renderer, seenFrom(eye), shapeOf(tier));
      expectVoxels(w, rec, truth, `${tier} back`);
    }
  });

  it('gives the same bytes whatever order the chunks are read in', () => {
    const shape = shapeOf('low');
    // The workers' sections joined as the batcher joins a chunk's draw.
    const cells = new Uint16Array(shaderGridSide(E) ** 3);
    const part = (cx: number, cy: number, cz: number) => s.joinedChunk(cx, cy, cz, undefined, cells)?.gas ?? null;
    const known = [...view.gases.window!.known()];
    expect(known.length).toBeGreaterThan(2);
    const out: Array<Array<[number, number]>> = [];
    for (const order of [known, [...known].reverse(), [...known.slice(1), known[0]!]]) {
      const r = new Recorder();
      const w = new FogDensityWindow(shape, { chunkEdge: E, part });
      for (const c of order) w.touch(c[0], c[1], c[2]);
      try {
        w.frame(r.renderer, [eye.x / VOXEL_SIZE_M, eye.y / VOXEL_SIZE_M, eye.z / VOXEL_SIZE_M], [0, 0, 0]);
        expectVoxels(w, r, truth, 'an order');
        out.push(windowTexels(w, r));
      } finally {
        w.dispose();
      }
    }
    expect(out[1]).toEqual(out[0]);
    expect(out[2]).toEqual(out[0]);
  });

  it('lets the window go when the last gas leaves', { timeout: 120_000 }, async () => {
    const drain = canonicalEditCommand(fogFloodCommand(true) as never);
    s.edit(drain);
    applyEdit({ store: () => truth }, drain);
    const v = { material: 0, role: 0, shape: 0, wetness: 0 };
    const left: GasWindowBox = { lo: [-64, -16, -24], hi: [-8, 8, 32] };
    let gas = 0;
    for (let x = left.lo[0]; x < left.hi[0]; x++) for (let y = left.lo[1]; y < left.hi[1]; y++) for (let z = left.lo[2]; z < left.hi[2]; z++) if (truth.voxelAt(x, y, z, v).role === VOXEL_ROLE.gas) gas++;
    // The thinner smoke laid over the bank's middle stands above the flood's level: take it out too.
    const cells: number[] = [];
    for (let x = -38; x < -35; x++) for (let z = 1; z < 4; z++) cells.push(x, -4, z);
    if (gas > 0) {
      const clear = canonicalEditCommand({ v: 2, grid: 0, kind: 'set', cells, voxel: { material: 0, role: 0, shape: 0, wetness: 0 } });
      s.edit(clear);
      applyEdit({ store: () => truth }, clear);
    }
    await s.settle();
    await Promise.resolve();
    view.gases.windowFrame(rec.renderer, seenFrom(eye), shapeOf('medium'));
    expect(view.gases.window).toBeNull();
    expect(residentBytes.read().fogWindow).toBeUndefined();
  });
});
