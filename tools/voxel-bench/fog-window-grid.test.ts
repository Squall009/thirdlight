/**
 * A structure grid's own fog in the world's density window, fed as a page feeds it: the world's lot with a bank of
 * mist and a turned house grid holding a second gas, each streamed from its own region files by real derive
 * workers, batched by the voxel package's batcher and drawn by a chunk view each (the grid's view telling the
 * world's of its gas, as the page's draws wire them), the window's uploads written to a recorder in place of the GPU.
 *
 * The reference reads the voxels, never the gas parts: a texel whose middle, moved into the grid's frame, lies in the
 * grid's box holds the grid's gas (each of its k³ world-cell middles taking the grid cell it falls in, air outside the
 * box; density their mean, material the densest's), the world's gas giving way; every other texel the world's.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIGHTING_TIER_SETTINGS } from '@thirdlight/project-model';
import {
  canonicalEditCommand,
  applyEdit,
  ChunkDrawBatcher,
  chunkGrid,
  createWorldStore,
  FloatingOrigin,
  GAS_WINDOW_TEXEL_BYTES,
  gasBoxMeet,
  gasWindowBoxTexels,
  GridFrame,
  gridWindowBox,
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
  type CellBox,
  type ChunkDrawBatch,
  type GasWindowBox,
  type GridPlacement,
  type PaletteStore,
} from '@thirdlight/voxel';
import { applyChunkDrawBatch, createVoxelSurface, FOG_WINDOW_STEP_TEXELS, VoxelChunkView, voxelRecordLooks, voxelStandInLook, type FogDensityWindow, type FogWindowGrid, type FogWindowRenderer, type VoxelGridRenderer } from '@thirdlight/three-adapter';
import { BENCH_FOG_MATERIAL } from './bench-fog';
import { RegionSet } from './regions';
import { bundleWorker, DiskRegions, nodePoolWorker, REPO } from './stream-node';
import { TEST_WORLD_ID } from './test-world-id';

/** A frame's one picture, seen from `eye`. */
function seenFrom(eye: THREE.Vector3): THREE.Camera[] {
  const camera = new THREE.Camera();
  camera.position.copy(eye);
  camera.updateMatrixWorld();
  return [camera];
}

const grid = chunkGrid(32);
const E = grid.edge;
const M = VOXEL_SIZE_M;
const MIST = BENCH_FOG_MATERIAL.voxel.id;
/** The house's own gas: another material, so a texel's gas names whose it is. */
const SMOKE = MIST + 1;
const GRID_ID = 1;
/** The house's box (its cells, inclusive): 10 × 6 × 8 m. */
const BOX: CellBox = { minX: 0, minY: 0, minZ: 0, maxX: 19, maxY: 11, maxZ: 15 };
const SHAPE = LIGHTING_TIER_SETTINGS.low.fog;
/** A grid's box as the window reads it: whole steps of the window, which its empty air is counted in. */
const wholeSteps = (b: GasWindowBox): GasWindowBox => {
  const [lo, hi] = [Math.floor, Math.ceil].map((to, i) => (i === 0 ? b.lo : b.hi).map((v) => to(v / FOG_WINDOW_STEP_TEXELS) * FOG_WINDOW_STEP_TEXELS) as [number, number, number]);
  return { lo: lo!, hi: hi! };
};

/** The lot: ground under y 0, and a bank of mist (density 8) over it round where the house stands, within the near ring of the eye. */
function worldCells(): PaletteStore {
  const s = createWorldStore(grid);
  for (let x = -64; x < 32; x++) for (let z = -32; z < 48; z++) {
    for (let y = -16; y < 0; y++) s.setVoxel(x, y, z, { material: 2, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 });
    if (x >= -48 && x < 8 && z >= -14 && z < 36) for (let y = 0; y < 10; y++) s.setVoxel(x, y, z, { material: MIST, role: VOXEL_ROLE.gas, shape: 8, wetness: 0 });
  }
  return s;
}

/** The house's cells: a floor, and smoke of varied densities in part of its box (none past it). */
function houseCells(): PaletteStore {
  const s = createWorldStore(grid);
  for (let x = BOX.minX; x <= BOX.maxX; x++) for (let z = BOX.minZ; z <= BOX.maxZ; z++) s.setVoxel(x, 0, z, { material: 3, role: VOXEL_ROLE.floor, shape: 15, wetness: 0 });
  for (let x = 2; x < 14; x++) for (let z = 3; z < 12; z++) for (let y = 1; y < 7; y++) s.setVoxel(x, y, z, { material: SMOKE, role: VOXEL_ROLE.gas, shape: 1 + ((x * 3 + y * 5 + z) % 15), wetness: 0 });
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

/** A gas cell's density and material in a store (0, 0: none). */
function gasAt(s: PaletteStore, x: number, y: number, z: number): [number, number] {
  const v = s.voxelAt(x, y, z, { material: 0, role: 0, shape: 0, wetness: 0 });
  return v.role === VOXEL_ROLE.gas && v.material !== 0 ? [v.shape, v.material] : [0, 0];
}

/** Whether a world point (metres) lies in the house's box where it stands, and the grid cell it falls in. */
function houseCell(frame: GridFrame, p: readonly number[]): [number, number, number] | null {
  const q = frame.toGrid(p[0]!, p[1]!, p[2]!).map((v) => Math.floor(v / M));
  return q[0]! >= BOX.minX && q[0]! <= BOX.maxX && q[1]! >= BOX.minY && q[1]! <= BOX.maxY && q[2]! >= BOX.minZ && q[2]! <= BOX.maxZ ? (q as [number, number, number]) : null;
}

/** The reference texel: (density 0 … 255, material) by the rule above; `inBox` whether the house took it. */
function referenceTexel(world: PaletteStore, house: PaletteStore, frame: GridFrame, t: readonly number[], k: number): { d: number; m: number; inBox: boolean } {
  const inBox = houseCell(frame, t.map((v) => (v + 0.5) * k * M)) !== null;
  let sum = 0;
  let best = 0;
  let m = 0;
  for (let z = 0; z < k; z++) for (let y = 0; y < k; y++) for (let x = 0; x < k; x++) {
    const c = [t[0]! * k + x, t[1]! * k + y, t[2]! * k + z];
    let g: [number, number];
    if (inBox) {
      const h = houseCell(frame, c.map((v) => (v + 0.5) * M));
      g = h === null ? [0, 0] : gasAt(house, h[0], h[1], h[2]);
    } else g = gasAt(world, c[0]!, c[1]!, c[2]!);
    sum += g[0];
    if (g[0] > best) [best, m] = g;
  }
  return { d: Math.round((sum * 255) / (15 * k * k * k)), m, inBox };
}

/** The window's texels against the reference; returns counts of the box's texels, those with smoke, and the box's texels where the world holds mist. */
function expectReference(w: FogDensityWindow, rec: Recorder, world: PaletteStore, house: PaletteStore, frame: GridFrame, what: string): { box: number; smoke: number; mistCut: number; mist: number } {
  const m = rec.textures.get(w.texture!) ?? new Uint8Array(w.size[0] * w.size[1] * w.size[2] * GAS_WINDOW_TEXEL_BYTES);
  const b = w.windowBox();
  const n = { box: 0, smoke: 0, mistCut: 0, mist: 0 };
  let wrong = 0;
  const first: string[] = [];
  for (let z = b.lo[2]; z < b.hi[2]; z++) for (let y = b.lo[1]; y < b.hi[1]; y++) for (let x = b.lo[0]; x < b.hi[0]; x++) {
    const at = [x, y, z].map((t, a) => ((t % w.size[a]!) + w.size[a]!) % w.size[a]!);
    const i = (at[0]! + w.size[0] * (at[1]! + w.size[1] * at[2]!)) * GAS_WINDOW_TEXEL_BYTES;
    const got = [m[i]!, w.slotMaterials[m[i + 1]!]!];
    const want = referenceTexel(world, house, frame, [x, y, z], w.k);
    if (want.inBox) {
      n.box++;
      if (want.m === SMOKE && want.d > 0) n.smoke++;
      if (gasAt(world, x * w.k, y * w.k, z * w.k)[1] === MIST) n.mistCut++;
    } else if (got[1] === MIST && got[0]! > 0) n.mist++;
    if (got[0] !== want.d || (want.d > 0 && got[1] !== want.m)) {
      wrong++;
      if (first.length < 4) first.push(`${x},${y},${z}: ${got.join('/')} want ${want.d}/${want.m}${want.inBox ? ' (box)' : ''}`);
    }
  }
  expect(wrong, `${what}: ${first.join('; ')}`).toBe(0);
  return n;
}

describe('a structure grid\'s own fog in the world\'s density window, from real derive workers', () => {
  let dir = '';
  let workerFile = '';
  let pool: WorkerPool | null = null;
  const disks: DiskRegions[] = [];
  let ws: VoxelStreamer;
  let gs: VoxelStreamer;
  let worldView: VoxelChunkView;
  let houseView: VoxelChunkView;
  const world = worldCells();
  const house = houseCells();
  const rec = new Recorder();
  // Turned by 30° (no multiple of 90°), standing in the bank.
  let place: GridPlacement = { gridId: GRID_ID, position: [-14.3, 0, 1.7], yawRad: Math.PI / 6 };
  const eye = new THREE.Vector3(-10, 2, 6);
  const grids = (): FogWindowGrid[] => [{ id: GRID_ID, frame: new GridFrame(place), box: BOX, part: (cx, cy, cz) => houseView.gases.part(cx, cy, cz), gasChunks: () => houseView.gases.gasChunks() }];
  const gridBatches: ChunkDrawBatch[] = [];
  const settle = async (): Promise<void> => {
    await ws.settle();
    await gs.settle();
    await Promise.resolve();
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tl-fog-window-grid-'));
    workerFile = await bundleWorker('stream-worker-node', join(REPO, 'dist', 'voxel-bench', `stream-worker-fog-grid-${process.pid}.mjs`));
    for (const [folder, store, id] of [['world', world, 0], ['grid-1', house, GRID_ID]] as const) {
      mkdirSync(join(dir, folder), { recursive: true });
      for (const [name, b] of new RegionSet(store, 'stacked', 512, TEST_WORLD_ID, id).allFiles()) writeFileSync(join(dir, folder, name), b);
    }
    pool = new WorkerPool({ size: 2, create: () => nodePoolWorker(workerFile), timeoutMs: 10_000, maxQueued: 256 });
    const ring = { loadRadius: 64, unloadRadius: 96, loadHeight: 48, unloadHeight: 80, nearRadius: 48 };
    const streamer = (folder: string, gridId: number): VoxelStreamer => {
      const d = new DiskRegions(join(dir, folder));
      disks.push(d);
      return new VoxelStreamer({ store: createWorldStore(grid), source: d.source(grid, 'stacked', 512, 64, gridId), pool: pool!, gridId, ring, budgetBytes: 256 * 1024 * 1024, dependencyRadius: jobRadius(WORLD_RULES), derive: true, rules: WORLD_RULES, deriveMsPerUpdate: 10_000 });
    };
    ws = streamer('world', 0);
    gs = streamer('grid-1', GRID_ID);
    const surface = createVoxelSurface({ cellMetres: M, side: shaderGridSide(E), border: SHADER_BORDER_CELLS, materialBits: MATERIAL_BITS, wetnessMax: WETNESS_MAX, readDepthCells: SHADER_READ_DEPTH_CELLS }, { look: voxelRecordLooks([BENCH_FOG_MATERIAL as never], voxelStandInLook), blendMetres: 0.25 });
    const gridRenderer: VoxelGridRenderer = { backend: { isWebGLBackend: true, get: () => ({}), copyTextureToTexture: () => undefined }, initTexture: () => undefined, copyTextureToTexture: () => undefined };
    const origin = (): FloatingOrigin => new FloatingOrigin({ grid, rebaseDistanceM: 512, origin: { x: 0, y: 0, z: 0 } });
    worldView = new VoxelChunkView({ grid, origin: origin(), surface, renderer: gridRenderer });
    worldView.gases.setGrids(grids);
    houseView = new VoxelChunkView({ grid, origin: origin(), surface, renderer: gridRenderer, gasChanged: () => worldView.gases.gridChanged(GRID_ID) });
    const wb = new ChunkDrawBatcher('w', ws, 16, (b) => {
      const done = applyChunkDrawBatch(worldView, b);
      wb.drawn(done.chunkBytes, done.coarseBytes);
    });
    const gb: ChunkDrawBatcher = new ChunkDrawBatcher('w#1', gs, 16, (b) => {
      gridBatches.push(b);
      const done = applyChunkDrawBatch(houseView, b);
      gb.drawn(done.chunkBytes, done.coarseBytes);
    }, { place: { world: 'w', grid: GRID_ID, position: place.position, yawRad: place.yawRad, box: BOX } });
    const f = [eye.x / M, eye.y / M, eye.z / M].map(Math.floor) as [number, number, number];
    ws.setFocus(...f);
    const g = new GridFrame(place).toGrid(eye.x, eye.y, eye.z).map((v) => Math.floor(v / M)) as [number, number, number];
    gs.setFocus(...g);
    await settle();
  }, 180_000);

  afterAll(async () => {
    worldView?.dispose();
    houseView?.dispose();
    pool?.close();
    for (const d of disks) await d.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(workerFile, { force: true });
  });

  it('sends the grid\'s place and box with its first batch, before any of its chunks', () => {
    expect(gridBatches.length).toBeGreaterThan(1);
    expect(gridBatches[0]!.chunks.length).toBe(0);
    expect(gridBatches[0]!.place?.box).toEqual(BOX);
    expect(gridBatches.every((b) => b.place?.box !== undefined)).toBe(true);
  });

  it('gives the turned grid\'s box texels its own gas resampled in its frame, cuts the world\'s mist inside the box and keeps it outside', () => {
    worldView.gases.windowFrame(rec.renderer, seenFrom(eye), SHAPE);
    const w = worldView.gases.window!;
    expect(w.k).toBe(2);
    const n = expectReference(w, rec, world, house, new GridFrame(place), 'placed');
    // The box holds texels, the house's smoke in some, the world's mist under every one of them cut; mist stands outside.
    expect(n.box).toBeGreaterThan(200);
    expect(n.smoke).toBeGreaterThan(50);
    expect(n.mistCut).toBeGreaterThan(100);
    expect(n.mist).toBeGreaterThan(1000);
    expect(houseView.gases.window).toBeNull();
  });

  it('reads only the grid\'s box again when its gas changes (no world chunk read)', { timeout: 120_000 }, async () => {
    const w = worldView.gases.window!;
    const before = { ...w.stats };
    const cells: number[] = [];
    for (let x = 4; x < 8; x++) for (let z = 4; z < 8; z++) cells.push(x, 3, z);
    const cmd = canonicalEditCommand({ v: 2, grid: GRID_ID, kind: 'set', cells, voxel: { material: SMOKE, role: VOXEL_ROLE.gas, shape: 15, wetness: 0 } });
    gs.edit(cmd);
    applyEdit({ store: () => house }, cmd);
    await settle();
    worldView.gases.windowFrame(rec.renderer, seenFrom(eye), SHAPE);
    const texels = gasWindowBoxTexels(gasBoxMeet(wholeSteps(gridWindowBox(BOX, new GridFrame(place), w.k, M)), w.windowBox()));
    expect(w.stats.chunkReads - before.chunkReads).toBe(0);
    expect(w.stats.slabs - before.slabs).toBe(0);
    expect(w.stats.gridReads - before.gridReads).toBe(1);
    expect(w.stats.texels - before.texels).toBe(texels);
    expect(texels).toBeLessThan((w.size[0] * w.size[1] * w.size[2]) / 10);
    expectReference(w, rec, world, house, new GridFrame(place), 'after the grid\'s edit');
  });

  it('reads the old and the new box when the grid is moved and turned', () => {
    const w = worldView.gases.window!;
    const before = { ...w.stats };
    const was = gridWindowBox(BOX, new GridFrame(place), w.k, M);
    place = { gridId: GRID_ID, position: [-20.6, 0.5, 6.2], yawRad: (50 * Math.PI) / 180 };
    worldView.gases.gridChanged(GRID_ID);
    worldView.gases.windowFrame(rec.renderer, seenFrom(eye), SHAPE);
    const now = gridWindowBox(BOX, new GridFrame(place), w.k, M);
    const texels = [was, now].reduce((t, b) => t + gasWindowBoxTexels(gasBoxMeet(wholeSteps(b), w.windowBox())), 0);
    expect(w.stats.gridReads - before.gridReads).toBe(2);
    expect(w.stats.chunkReads - before.chunkReads).toBe(0);
    expect(w.stats.texels - before.texels).toBe(texels);
    const n = expectReference(w, rec, world, house, new GridFrame(place), 'moved');
    expect(n.smoke).toBeGreaterThan(50);
    expect(n.mistCut).toBeGreaterThan(100);
  });
});
