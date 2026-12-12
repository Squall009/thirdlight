/**
 * A layered world's plant tiles follow its compile by batch, against a real backend over HTTP with its project, tree
 * model and world on disk: stone ground three plant tiles long, a paint layer turned to grass over the whole world
 * with the camera at its +x end. The compile writes the ring round the camera first, and the plant tiles follow in
 * that order: the camera's tile is written first and the far end's last; no plant run takes more than its bound of
 * the batches' chunk columns, so none holds the world's list; when all is in, every tile holds plants. Counts and
 * order, never time.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { decodePlantTile } from '@thirdlight/project-model';
import { chunkGrid, createWorldStore, encodeColumnGrid, PAINT_GRID, VOXEL_ROLE } from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { layerFolder, manifestBytes, parseVoxelWorldManifest, PLANT_RUN_BATCH_COLUMNS, readVoxelWorldManifest, VOXEL_WORLD_MANIFEST, writeVoxelWorld, zstdCompress, type VoxelLayer } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testTreeGlb } from '../../../tools/voxel-bench/prop-stamp-models';
import { putVoxel } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope } from '../../support/commands';

const ORIGIN = 'http://127.0.0.1:8591';
const TOKEN = 'layer-plants-token';
const REPO = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const PROJECT = 'layerplants';
const WORLD = 'meadow';
const WORLD_ID = '3a4b5c6d7e8f90a1b2c3d4e5f6071829';
const grid = chunkGrid(32);
const GRASS = 3;
const STONE = 10;
/** The ground: 48 × 8 chunk columns (three 256 m plant tiles along x, 128 m along z), 4 cells deep. */
const COLS_X = 48;
const COLS_Z = 8;
const ROWS = 4;
const WOODS = { dressingFormat: 1, dressingId: 'woods', name: 'Woods', species: [{ model: '', class: 'large', density: 0.02, spacing: 6, scale: [0.5, 1.5] }] };

let root = '';
let backend: Backend;
let teardown: () => Promise<void>;
let worldDir = '';

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
const ok = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const r = await post(commandEnvelope(op, PROJECT, await revision(), args, null));
  expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
  return r.json;
};

/** The paint layer's grid of region column `rx` (16 chunk columns of x): grass at full weight over all of it. */
function grassGrid(rx: number, rz: number): Uint8Array {
  const tiles = Array.from({ length: 16 * 8 }, (_, i) => ({ tx: i % 16, tz: Math.floor(i / 16), tile: { kind: 'uniform' as const, values: [GRASS, 255] } }));
  return encodeColumnGrid({ worldId: hexToBytes(WORLD_ID), layerId: 1, rx, rz, edge: 32, footprint: 512, form: PAINT_GRID }, tiles, zstdCompress)!;
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-layer-plants-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), exportRoot: join(root, 'exports'), engineRoot: REPO, authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8592', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Layer plants').ok).toBe(true);
  const dir = backend._test.service.projectDir(PROJECT)!;
  worldDir = join(dir, 'voxels', WORLD);
  // Stone ground, made a stack: its base a copy of the grid's files, a paint layer with no file yet.
  const s = createWorldStore(grid);
  for (let x = 0; x < COLS_X * 32; x++) for (let z = 0; z < COLS_Z * 32; z++) for (let y = 0; y < ROWS; y++) putVoxel(s, x, y, z, STONE, VOXEL_ROLE.terrain);
  writeVoxelWorld(worldDir, { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s);
  const m = readVoxelWorldManifest(worldDir);
  mkdirSync(join(worldDir, layerFolder(0)), { recursive: true });
  for (const f of m.regions) copyFileSync(join(worldDir, 'grid-0', f), join(worldDir, 'layers', '0', f));
  const layers = [
    { id: 0, kind: 'base', name: 'Base', on: true, files: [...m.regions], settings: {} },
    { id: 1, kind: 'paint', name: 'Grass', on: true, files: [], settings: { depthM: 1 } },
  ];
  writeFileSync(join(worldDir, VOXEL_WORLD_MANIFEST), manifestBytes(parseVoxelWorldManifest({ ...JSON.parse(new TextDecoder().decode(manifestBytes(m))), layers, nextLayer: 2 })));
  await ok('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Meadow', components: { voxelWorld: { world: WORLD } } });
  mkdirSync(join(dir, 'assets', 'trees'), { recursive: true });
  writeFileSync(join(dir, 'assets', 'trees', 'tree.glb'), testTreeGlb({ kind: 'dense' }));
  await ok('importAssets', { folder: 'assets/trees' });
  await (backend._test as unknown as { modelBricks: { idle(): Promise<void> } }).modelBricks.idle();
  const treeId = ((await post({ op: 'queryAssets', projectId: PROJECT, args: { limit: 50, offset: 0 } })).json['assets'] as Array<{ assetId: string; kind: string }>).find((a) => a.kind === 'model')!.assetId;
  // The world opened (its first compile, of stone, let finish), then grass grows woods: none yet, the ground is stone.
  await backend._test.voxelWorlds.layers.settled(PROJECT, WORLD);
  await ok('setDressing', { dressing: { ...WOODS, species: [{ ...WOODS.species[0]!, model: treeId }] } });
  await ok('setMaterial', { material: { materialId: 'grass', name: 'Grass', shader: 'standard', params: {}, textures: {}, voxel: { id: GRASS, use: 'terrain', dressing: 'woods' } } });
  await backend._test.plantsIdle(PROJECT);
}, 180_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe("a layered world's plant tiles by batch", () => {
  it('writes the camera\'s tile first and the far end\'s last, each run a bounded piece of the batches', async () => {
    const plantsDir = join(worldDir, 'plants');
    const plantsOf = (f: string): number => decodePlantTile(new Uint8Array(readFileSync(join(plantsDir, f)))).plants.length;
    const grown = (): string[] => (existsSync(plantsDir) ? readdirSync(plantsDir).filter((f) => f.startsWith('tile_') && plantsOf(f) > 0) : []);
    expect(grown()).toEqual([]);
    const written0 = backend._test.plantFollowUps(PROJECT)!.written.length;
    const layers = backend._test.voxelWorlds.layers;
    // The camera over the world's +x end, then the paint layer made grass everywhere: compiled in batches after the change.
    await layers.focus(PROJECT, WORLD, [(COLS_X - 1) * 32 + 5, 4 * 32 + 5]);
    const stack = readVoxelWorldManifest(worldDir).layers! as VoxelLayer[];
    const files = [0, 1, 2].map((rx) => ({ layer: 1, name: `c.${rx}.0.vxc`, bytes: grassGrid(rx, 0) }));
    const r = await layers.change(PROJECT, WORLD, { layers: stack.map((l) => (l.id === 1 ? ({ ...l, files: files.map((f) => f.name) } as VoxelLayer) : l)), files, from: 1, boxes: [{ minX: 0, minY: 0, minZ: 0, maxX: COLS_X * 32 - 1, maxY: ROWS - 1, maxZ: COLS_Z * 32 - 1 }] });
    expect(r.ok, JSON.stringify(r).slice(0, 400)).toBe(true);
    expect((r as unknown as { layers: { queued: number } }).layers.queued).toBe(COLS_X * COLS_Z);
    await layers.settled(PROJECT, WORLD);
    const st = (await backend._test.plantsIdle(PROJECT))!;
    expect(st.failed).toBeUndefined();
    // Every tile grew: the batches brought the whole world's.
    expect(grown().sort()).toEqual(['tile_0_0.json', 'tile_1_0.json', 'tile_2_0.json']);
    // In the order the compile went: the camera's tile (x 512–768 m) first, the far end's (0–256 m) last.
    const order = st.written.slice(written0).map((w) => w.slice(WORLD.length + 1));
    const first = (f: string): number => order.indexOf(f);
    console.info(`[layer plants] runs ${st.finished}, written in order ${order.join(' ')}, most batch columns a run ${st.peakBatchColumns}`);
    expect(order[0]).toBe('tile_2_0.json');
    expect(first('tile_1_0.json')).toBeGreaterThan(first('tile_2_0.json'));
    expect(first('tile_0_0.json')).toBeGreaterThan(first('tile_1_0.json'));
    // No run took more than its bound of the batches' chunk columns: never the world's 384.
    expect(st.peakBatchColumns).toBeGreaterThan(0);
    expect(st.peakBatchColumns).toBeLessThanOrEqual(PLANT_RUN_BATCH_COLUMNS);
    expect(st.peakBatchColumns).toBeLessThan(COLS_X * COLS_Z);
  }, 240_000);
});
