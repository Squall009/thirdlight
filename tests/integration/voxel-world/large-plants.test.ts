/**
 * The large-plant set through the commands, against a real backend over
 * HTTP with a project, its tree model and its voxel world on disk: a
 * dressing's large species named by a material grows plants on that ground,
 * a list a 256 m tile, each plant stamped into the world's prop overlay at
 * its own size (a lone plant of each of two sizes, and a tree placed by hand
 * at 0.6, exactly the resampler's cells at its size and turn); a paint under the species' reach makes its tiles again and
 * writes only those whose list changed, a stroke far off moves nothing; a
 * moved plant stays moved after a regeneration elsewhere and its cells go
 * with it; erase, move, add and restore are a step each, their undo and
 * redo giving the files' hashes back; a plant whose candidate is gone is a
 * misfit, kept and reported; no plant is a scene object. What a page
 * draws them from: the plants route of the editor and of Play's locator (the
 * lists with the overrides applied, by tile), the tiles a step changed named
 * in its answer (the change feed's), and an export's world row, which ships
 * them with their model and never the overrides.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { decodePlantTile, plantKey, readRuntimeContentSync, type LargePlant, type ShippedPlant, type ShippedVoxelWorld } from '@thirdlight/project-model';
import { chunkGrid, chunkOfKey, createDenseChunk, createWorldStore, denseValue, exportOrAir, isCoverRole, SHAPE_FULL, valueMaterial, valueRole, valueShape, VOXEL_ROLE } from '@thirdlight/voxel';
import { openPropOverlay, readVoxelWorldManifest, writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testTreeGlb } from '../../../tools/voxel-bench/prop-stamp-models';
import { cellsOf, MATS, placeAt, rotation, stampOf, wholeOf } from '../../../tools/voxel-bench/prop-world';
import { putVoxel } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope } from '../../support/commands';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { BackendClient } from '../../../packages/mcp-adapter/src/backend-client';
import { createMcpServer } from '../../../packages/mcp-adapter/src/server';

const ORIGIN = 'http://127.0.0.1:8531';
const TOKEN = 'plants-token';
const ADMIN = 'plants-admin-token';
const REPO = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const PROJECT = 'plants';
const WORLD = 'forest';
const WORLD_ID = '2a3b4c5d6e7f80918293a4b5c6d7e8f9';
const grid = chunkGrid(32);
const M = 0.5;
const GRASS = 3;
const HEATH = 4;
const STONE = 10;
/** The ground (cells): grass from 216 m to 300 m, stone on to 360 m, 40 m deep along z; its surface at 2 m. */
const GROUND = { x0: 432, grassTo: 600, x1: 720, z0: 0, z1: 80, rows: 4 };
const SURFACE_M = GROUND.rows * M;
const WOODS = { dressingFormat: 1, dressingId: 'woods', name: 'Woods', species: [{ model: '', class: 'large', density: 0.02, spacing: 6, scale: [0.5, 1.5] }] };

let root = '';
let backend: Backend;
let teardown: () => Promise<void>;
let worldDir = '';
let treeId = '';
const TREE_STAMP = stampOf(testTreeGlb({ kind: 'dense' }));

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const auth = { authorization: `Bearer ${TOKEN}` };
const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const query = async (op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => (await post({ op, projectId: PROJECT, args })).json;
const revision = async (): Promise<number> => (await query('queryProject'))['revision'] as number;
/**
 * A step's plant tiles are made after it answers: waited for, and the reports of the run that made them put where
 * the answer had them when the tiles were made inside the step (`plants`; none when no run finished).
 */
const settled = async <T extends { json: Record<string, unknown> }>(send: () => Promise<T>): Promise<T> => {
  const f0 = (await backend._test.plantsIdle(PROJECT))?.finished ?? 0;
  const r = await send();
  const st = await backend._test.plantsIdle(PROJECT);
  return st !== null && st.finished > f0 ? { ...r, json: { ...r.json, plants: st.reports } } : r;
};
const ok = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const rev = await revision();
  const r = await settled(() => post(commandEnvelope(op, PROJECT, rev, args, null)));
  expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
  return r.json;
};
/** A voxel world op (a stroke or a plant override): the world keeps its own revision, none sent. */
const voxel = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => settled(() => post({ op, projectId: PROJECT, requestId: `req-${createHash('sha256').update(`${op}${Math.random()}`).digest('hex').slice(0, 32)}`, args: { world: WORLD, ...args } }));
const voxelOk = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const r = await voxel(op, args);
  expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
  return r.json;
};
const lineStep = async (op: 'undo' | 'redo'): Promise<void> => {
  const rev = await revision();
  const r = await settled(() => post(commandEnvelope(op, PROJECT, rev, {}, null)));
  expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
};
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
/** Every scene's objects as stored. */
const sceneEntities = (): unknown[] => {
  const captured = backend._test.service.readCapturedV3(PROJECT);
  if (!captured.ok) throw new Error(captured.error.code);
  return [captured.read.scene, ...(captured.read.scenes ?? [])].flatMap((sc) => (sc as { entities?: unknown[] }).entities ?? []);
};

/** The world folder's files (the manifest's lists in place of its bytes, whose revision moves with every write). */
function folderState(): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name !== 'world.json') out[relative(worldDir, p)] = sha(readFileSync(p));
    }
  };
  walk(worldDir);
  const m = readVoxelWorldManifest(worldDir);
  out['world.json:lists'] = JSON.stringify({ regions: m.regions, props: m.props ?? null, grids: m.grids });
  return out;
}
const under = (s: Record<string, string>, folder: string): Record<string, string> => Object.fromEntries(Object.entries(s).filter(([k]) => k.startsWith(`${folder}/`)));

/** The tiles' plants as their files hold them. */
function lists(): Map<string, LargePlant[]> {
  const dir = join(worldDir, 'plants');
  const out = new Map<string, LargePlant[]>();
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir)) if (f.startsWith('tile_')) out.set(f, [...decodePlantTile(new Uint8Array(readFileSync(join(dir, f)))).plants]);
  return out;
}
const allPlants = (): LargePlant[] => [...lists().values()].flat();
const keyOf = (p: LargePlant): string => plantKey(p.dressing, p.species, p.key);
const overrides = (): Record<string, unknown> | null => (existsSync(join(worldDir, 'plants', 'overrides.json')) ? (JSON.parse(readFileSync(join(worldDir, 'plants', 'overrides.json'), 'utf8')) as Record<string, unknown>) : null);

/** The world overlay's cells, world cell key → value (non-air only). */
async function overlayCells(): Promise<Map<string, number>> {
  const o = await openPropOverlay(worldDir, readVoxelWorldManifest(worldDir), 0);
  const out = new Map<string, number>();
  if (o === null) return out;
  const cells = createDenseChunk(grid);
  const e = grid.edge;
  for (const key of o.store.chunkKeys()) {
    const c = chunkOfKey(grid, key);
    exportOrAir(o.store, c.cx, c.cy, c.cz, cells);
    for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) for (let y = 0; y < e; y++) {
      const v = denseValue(cells, (((x << grid.shift) | z) << grid.shift) | y);
      if (v !== 0) out.set(`${c.cx * e + x},${c.cy * e + y},${c.cz * e + z}`, v);
    }
  }
  return out;
}
const isWhole = (v: number | undefined): boolean => v !== undefined && isCoverRole(valueRole(v)) && valueShape(v) === SHAPE_FULL;
/** The overlay cell a plant's trunk stands in, a cell over its foot. */
const trunkCell = (at: readonly number[]): string => `${Math.floor(at[0]! / M)},${Math.floor(at[1]! / M) + 1},${Math.floor(at[2]! / M)}`;

/** A paint of the ground's top cells over a square of world metres. */
const paint = (x: number, z: number, half: number, material: number) => voxelOk('editVoxels', { command: { v: 3, grid: 0, kind: 'fill', min: [Math.floor((x - half) / M), GROUND.rows - 1, Math.floor((z - half) / M)], max: [Math.floor((x + half) / M), GROUND.rows - 1, Math.floor((z + half) / M)], mode: 'paint', voxel: { material, wetness: 0 } } });
type Report = { world: string; tiles: number; written: string[]; plants: number; misfits: string[]; ms: number };
const reportOf = (j: Record<string, unknown>): Report => ((j['plants'] as Report[] | undefined) ?? [])[0]!;

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-large-plants-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), exportRoot: join(root, 'exports'), engineRoot: REPO, authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8532', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }, { token: ADMIN, scope: 'admin' }] });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Plants').ok).toBe(true);
  const dir = backend._test.service.projectDir(PROJECT)!;
  worldDir = join(dir, 'voxels', WORLD);
  const s = createWorldStore(grid);
  for (let x = GROUND.x0; x < GROUND.x1; x++) for (let z = GROUND.z0; z < GROUND.z1; z++) for (let y = 0; y < GROUND.rows; y++) putVoxel(s, x, y, z, x < GROUND.grassTo ? GRASS : STONE, VOXEL_ROLE.terrain);
  writeVoxelWorld(worldDir, { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s);
  expect((await post(commandEnvelope('createEntity', PROJECT, await revision(), { sceneId: 'scene-main', kind: 'group', name: 'Forest', components: { voxelWorld: { world: WORLD } } }, null))).status).toBe(200);
  mkdirSync(join(dir, 'assets', 'trees'), { recursive: true });
  writeFileSync(join(dir, 'assets', 'trees', 'tree.glb'), testTreeGlb({ kind: 'dense' }));
  await ok('importAssets', { folder: 'assets/trees' });
  await (backend._test as unknown as { modelBricks: { idle(): Promise<void> } }).modelBricks.idle();
  treeId = ((await query('queryAssets', { limit: 50, offset: 0 }))['assets'] as Array<{ assetId: string; kind: string }>).find((a) => a.kind === 'model')!.assetId;
}, 120_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('the large-plant set through the commands', () => {
  it('grows a material\'s large species as plants, a list a tile, each stamped at its own size; one undo takes them back', async () => {
    await ok('setDressing', { dressing: { ...WOODS, species: [{ ...WOODS.species[0]!, model: treeId }] } });
    // A dressing no material names grows nothing.
    expect(lists().size).toBe(0);
    const before = folderState();
    const entities0 = sceneEntities();
    const t0 = performance.now();
    // Through MCP's tl_command: the material names a dressing whose large species' model is new to the stamps, so the
    // step makes its stamp materials and settings after it, listed in `followed`; the revision to send next is the
    // step's (the undo below is sent at it), and a command sent at the material's own revision is refused.
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const server = createMcpServer({ client: new BackendClient({ authoringOrigin: base(), token: TOKEN }), projectId: PROJECT, clientId: 'plants-test' });
    await server.connect(st);
    const client = new Client({ name: 'plants-test', version: '1' });
    await client.connect(ct);
    const grass = { material: { materialId: 'grass', name: 'Grass', shader: 'standard', params: {}, textures: {}, voxel: { id: GRASS, use: 'terrain', dressing: 'woods' } } };
    const made = JSON.parse(((await client.callTool({ name: 'tl_command', arguments: { op: 'setMaterial', expectedRevision: await revision(), args: grass } })) as { content: Array<{ text: string }> }).content[0]!.text) as Record<string, unknown> & { ok: boolean; revision: number; followed: Array<{ op: string; ok: boolean; revision: number }>; stepRevision: number; nextExpectedRevision: number };
    await client.close();
    // The trees are made after the answer: their run's report once they are in.
    const grown = (await backend._test.plantsIdle(PROJECT))!;
    expect(made.ok, JSON.stringify(made).slice(0, 600)).toBe(true);
    expect(made.followed.map((f) => f.op)).toEqual(['setMaterial', 'setMaterial', 'setAssetOptions']);
    expect(made.stepRevision).toBe(made.followed.at(-1)!.revision);
    expect(made.stepRevision).toBe(made.revision + 3);
    expect(made.nextExpectedRevision).toBe(made.stepRevision);
    expect(await revision()).toBe(made.stepRevision);
    const stale = await post(commandEnvelope('undo', PROJECT, made.revision, {}, null));
    expect(stale.status).toBe(409);
    expect((stale.json['error'] as { code: string }).code).toBe('revision_conflict');
    const r = grown.reports[0]!;
    console.info(`[plants] grown: ${r.plants} plants over ${r.tiles} tiles in ${r.ms.toFixed(0)} ms (command ${(performance.now() - t0).toFixed(0)} ms)`);
    expect(r.written).toEqual(['tile_0_0.json', 'tile_1_0.json']);
    const plants = allPlants();
    expect(plants.length).toBe(r.plants);
    expect(plants.length).toBeGreaterThan(20);
    for (const p of plants) {
      expect(p.at[0] / M).toBeLessThan(GROUND.grassTo);
      expect(p.at[1]).toBe(SURFACE_M);
    }
    // Not scene objects: the scene holds the world's object alone.
    expect(sceneEntities()).toEqual(entities0);
    expect(JSON.stringify(sceneEntities())).not.toContain(treeId);
    // The model's first stamp materials made, and every plant's trunk a whole prop cell of its solid material.
    const stamp = ((await query('queryAssets', { limit: 50, offset: 0 }))['assets'] as Array<{ assetId: string; voxelStamp?: { solid: number } }>).find((a) => a.assetId === treeId)!.voxelStamp!;
    const cells = await overlayCells();
    for (const p of plants) {
      const v = cells.get(trunkCell(p.at));
      expect(isWhole(v), `plant ${keyOf(p)}`).toBe(true);
      expect(valueMaterial(v!)).toBe(stamp.solid);
    }
    // Each at its own size: its whole cells are the stamp's resampled at its own place, turn and size.
    const sizes = plants.map((p) => p.scale);
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeGreaterThan(0.5);
    for (const p of plants.slice(0, 8)) {
      const own = wholeOf(cellsOf(TREE_STAMP, placeAt([p.at[0], p.at[1], p.at[2]], p.yaw, p.scale))).map((w) => w.join(','));
      const unit = wholeOf(cellsOf(TREE_STAMP, placeAt([p.at[0], p.at[1], p.at[2]], p.yaw, 1))).map((w) => w.join(','));
      expect(own.every((k) => isWhole(cells.get(k))), `plant ${keyOf(p)} at ${p.scale}`).toBe(true);
      if (Math.abs(p.scale - 1) > 0.25) expect(own.length === unit.length && own.every((k, i) => k === unit[i])).toBe(false);
    }
    const after = folderState();
    const undone = await settled(() => post(commandEnvelope('undo', PROJECT, made.nextExpectedRevision, {}, null)));
    expect(undone.status, JSON.stringify(undone.json).slice(0, 400)).toBe(200);
    expect(folderState()).toEqual(before);
    await lineStep('redo');
    expect(folderState()).toEqual(after);
  }, 120_000);

  it('stamps a lone plant of each of two sizes, and a hand-placed tree at 0.6, as exactly the resampler\'s cells at its own size and turn', async () => {
    const stamp = ((await query('queryAssets', { limit: 50, offset: 0 }))['assets'] as Array<{ assetId: string; voxelStamp?: { solid: number } }>).find((a) => a.assetId === treeId)!.voxelStamp!;
    // A cell as the overlay holds it and as the resampler makes it: its shape and which of the two materials.
    const fromOverlay = (v: number): string => `${valueShape(v)}:${valueMaterial(v) === stamp.solid ? 'solid' : 'cover'}`;
    const fromResampler = (v: number): string => `${valueShape(v)}:${valueMaterial(v) === MATS.solid ? 'solid' : 'cover'}`;
    const boxOf = (cells: Map<string, number>): { min: number[]; max: number[] } => {
      const ks = [...cells.keys()].map((k) => k.split(',').map(Number));
      return { min: [0, 1, 2].map((i) => Math.min(...ks.map((k) => k[i]!)) - 1), max: [0, 1, 2].map((i) => Math.max(...ks.map((k) => k[i]!)) + 1) };
    };
    const inBox = (k: string, b: { min: number[]; max: number[] }): boolean => k.split(',').map(Number).every((v, i) => v >= b.min[i]! && v <= b.max[i]!);
    /** The overlay's cells in a placement's box (one cell round it) equal the resampler's cells for that placement, cell for cell. */
    const expectExact = async (own: Map<string, number>, what: string): Promise<void> => {
      const b = boxOf(own);
      const held = new Map([...(await overlayCells())].filter(([k]) => inBox(k, b)).map(([k, v]) => [k, fromOverlay(v)]));
      const want = new Map([...own].map(([k, v]) => [k, fromResampler(v)]));
      expect(own.size, what).toBeGreaterThan(0);
      expect([...held.keys()].sort(), what).toEqual([...want.keys()].sort());
      expect(Object.fromEntries(held), what).toEqual(Object.fromEntries(want));
    };
    // Each plant's cells as the resampler makes them; a lone plant: no other plant's cells within its box.
    const plants = allPlants();
    const cellsOfPlant = new Map(plants.map((p) => [keyOf(p), cellsOf(TREE_STAMP, placeAt([p.at[0], p.at[1], p.at[2]], p.yaw, p.scale))] as const));
    const lone = plants.filter((p) => {
      const b = boxOf(cellsOfPlant.get(keyOf(p))!);
      return plants.every((q) => q === p || ![...cellsOfPlant.get(keyOf(q))!.keys()].some((k) => inBox(k, b)));
    });
    const small = lone.find((p) => p.scale < 0.8);
    const large = lone.find((p) => p.scale > 1.2);
    expect(small, `a lone plant under 0.8 of ${lone.length} lone`).toBeDefined();
    expect(large, `a lone plant over 1.2 of ${lone.length} lone`).toBeDefined();
    for (const p of [small!, large!]) await expectExact(cellsOfPlant.get(keyOf(p))!, `plant ${keyOf(p)} at ${p.scale.toFixed(2)}, ${p.yaw.toFixed(0)}°`);
    // A tree placed by hand on the stone (no plant grows there), at 0.6 and turned 30°.
    const at: [number, number, number] = [340, SURFACE_M, 30];
    const made = await ok('createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Sapling', static: true, transform: { position: at, rotation: rotation(30), scale: [0.6, 0.6, 0.6] }, model: { asset: { assetId: treeId } } });
    expect(typeof made['createdId']).toBe('string');
    await expectExact(cellsOf(TREE_STAMP, placeAt(at, 30, 0.6)), 'the hand-placed tree at 0.6');
    await lineStep('undo');
  }, 120_000);

  it('makes again only the tiles a paint under the reach changes, and moves nothing for a stroke far off', async () => {
    const s0 = folderState();
    // Stone at 345 m: the grass ends at 300 m, past the reach (spacing 6 m and the fields' 8 m): tile (1, 0) made again, the same.
    const far = await paint(345, 20, 2, STONE + 1);
    expect(reportOf(far)).toMatchObject({ tiles: 1, written: [] });
    const s1 = folderState();
    expect(under(s1, 'plants')).toEqual(under(s0, 'plants'));
    expect(under(s1, 'props')).toEqual(under(s0, 'props'));
    // Heath over the grass at 225 m: tile (0, 0)'s plants there go, tile (1, 0) is not written.
    const c0 = await overlayCells();
    const near = await paint(225, 20, 4, HEATH);
    expect(reportOf(near).written).toEqual(['tile_0_0.json']);
    const s2 = folderState();
    expect(s2['plants/tile_0_0.json']).not.toBe(s1['plants/tile_0_0.json']);
    expect(s2['plants/tile_1_0.json']).toBe(s1['plants/tile_1_0.json']);
    const c1 = await overlayCells();
    const moved = [...new Set([...c0.keys(), ...c1.keys()])].filter((k) => c0.get(k) !== c1.get(k));
    expect(moved.length).toBeGreaterThan(0);
    // Only cells within the reach of the stroke changed (the reach, and a crown's 2.25 m round a plant).
    for (const k of moved) expect(Math.abs(Number(k.split(',')[0]) * M - 225), k).toBeLessThan(4 + 15 + 3);
    for (const p of lists().get('tile_0_0.json')!) expect(Math.abs(p.at[0] - 225) > 4.2 || Math.abs(p.at[2] - 20) > 4.2, `plant ${keyOf(p)} on the heath`).toBe(true);
    // Its undo makes the tile again as it was.
    for (const want of [s1, s0]) {
      await lineStep('undo');
      expect(under(folderState(), 'plants')).toEqual(under(want, 'plants'));
      expect(under(folderState(), 'props')).toEqual(under(want, 'props'));
    }
  }, 120_000);

  it('keeps a moved plant moved through a regeneration elsewhere, its cells with it; the move a step', async () => {
    const s0 = folderState();
    const p = lists().get('tile_1_0.json')!.find((q) => q.at[0] > 262 && q.at[0] < 294 && q.at[2] > 6 && q.at[2] < 34)!;
    const to: [number, number, number] = [p.at[0] + 1.5, p.at[1], p.at[2] + 0.5];
    await voxelOk('plantsMove', { plant: keyOf(p), at: to, yaw: 30, scale: 1.2 });
    expect(overrides()).toMatchObject({ plantsFormat: 1, erased: [], moved: { [keyOf(p)]: { at: to, yaw: 30, scale: 1.2 } }, added: [] });
    const cells = await overlayCells();
    expect(isWhole(cells.get(trunkCell(to)))).toBe(true);
    expect(cells.get(trunkCell(p.at))).toBeUndefined();
    const s1 = folderState();
    // A paint in the other tile: its list is made again; the moved plant stands where it was moved to.
    const there = lists().get('tile_0_0.json')!.find((q) => q.at[0] < 240)!;
    const elsewhere = await paint(there.at[0], there.at[2], 1, HEATH);
    expect(reportOf(elsewhere).written).toEqual(['tile_0_0.json']);
    const again = await overlayCells();
    expect(isWhole(again.get(trunkCell(to)))).toBe(true);
    expect(again.get(trunkCell(p.at))).toBeUndefined();
    expect(folderState()['plants/overrides.json']).toBe(s1['plants/overrides.json']);
    await lineStep('undo');
    expect(folderState()).toEqual(s1);
    await lineStep('undo');
    expect(folderState()).toEqual(s0);
    await lineStep('redo');
    expect(folderState()).toEqual(s1);
    await lineStep('undo');
    expect(folderState()).toEqual(s0);
  }, 120_000);

  it('erases, adds and restores a plant, a step each, undo and redo giving the files\' hashes back', async () => {
    const s0 = folderState();
    const p = allPlants()[3]!;
    const k = keyOf(p);
    expect((await voxel('plantsErase', { plant: 'woods:0:99999,99999' })).json).toMatchObject({ ok: false, error: { code: 'plant_not_found' } });
    await voxelOk('plantsErase', { plant: k });
    const s1 = folderState();
    expect((await overlayCells()).get(trunkCell(p.at))).toBeUndefined();
    expect((await voxel('plantsErase', { plant: k })).json).toMatchObject({ ok: false, error: { code: 'no_change' } });
    await lineStep('undo');
    expect(folderState()).toEqual(s0);
    await lineStep('redo');
    expect(folderState()).toEqual(s1);
    await voxelOk('plantsRestore', { plant: k });
    expect(folderState()).toEqual(s0);
    expect((await voxel('plantsRestore', { plant: k })).json).toMatchObject({ ok: false, error: { code: 'no_change' } });
    await lineStep('undo');
    expect(folderState()).toEqual(s1);
    await lineStep('undo');
    expect(folderState()).toEqual(s0);
    // An added plant, on the stone where the rules put none.
    const at: [number, number, number] = [330, SURFACE_M, 20];
    await voxelOk('plantsAdd', { dressing: 'woods', species: 0, at, yaw: 90, scale: 1 });
    const s2 = folderState();
    expect(overrides()).toMatchObject({ added: [{ dressing: 'woods', species: 0, at, yaw: 90, scale: 1 }] });
    expect(isWhole((await overlayCells()).get(trunkCell(at)))).toBe(true);
    await voxelOk('plantsMove', { plant: '+0', at: [332, SURFACE_M, 20], yaw: 90, scale: 1 });
    expect(isWhole((await overlayCells()).get(trunkCell([332, SURFACE_M, 20])))).toBe(true);
    await lineStep('undo');
    expect(folderState()).toEqual(s2);
    await lineStep('undo');
    expect(folderState()).toEqual(s0);
    await lineStep('redo');
    expect(folderState()).toEqual(s2);
    await voxelOk('plantsErase', { plant: '+0' });
    expect(folderState()).toEqual(s0);
    await lineStep('undo');
    await lineStep('undo');
    expect(folderState()).toEqual(s0);
  }, 120_000);

  it('adds a list of plants at their exact places in one step, or none of them', async () => {
    const s0 = folderState();
    const plants = [
      { dressing: 'woods', species: 0, at: [330, SURFACE_M, 20], yaw: 90, scale: 1 },
      { dressing: 'woods', species: 0, at: [337.3, SURFACE_M, 26.1], yaw: 12.5, scale: 1.1 },
      { dressing: 'woods', species: 0, at: [330, SURFACE_M, 34], yaw: 0, scale: 0.9 },
    ];
    const bad = async (args: Record<string, unknown>, path: string): Promise<void> => {
      expect((await voxel('plantsAdd', args)).json).toMatchObject({ ok: false, error: { code: 'invalid_args', path } });
      expect(folderState()).toEqual(s0);
    };
    await bad({ plants: [] }, '/args/plants');
    await bad({ plants, yaw: 3 }, '/args/yaw');
    await bad({ plants: [plants[0], { ...plants[1], scale: 0 }] }, '/args/plants/1/scale');
    await bad({ plants: [plants[0], { ...plants[1], radius: 4 }] }, '/args/plants/1');
    await bad({ plants: [{ ...plants[0], species: -1 }] }, '/args/plants/0/species');
    // A species no ground material grows has no stamp to collide with: refused, not drawn without one.
    await bad({ plants: [plants[0], { ...plants[1], dressing: 'nowhere' }] }, '/args/plants/1/species');
    await bad({ plants, file: 'maps/trees.json' }, '/args/plants');
    // The same list from a file of the game folder.
    const maps = join(backend._test.service.gameDir(PROJECT)!, 'maps');
    mkdirSync(maps, { recursive: true });
    writeFileSync(join(maps, 'bad.json'), JSON.stringify([plants[0], { ...plants[1], yaw: 'north' }]));
    writeFileSync(join(maps, 'torn.json'), '[{');
    writeFileSync(join(maps, 'trees.json'), JSON.stringify(plants));
    await bad({ file: 'maps/bad.json' }, '/args/file/1/yaw');
    await bad({ file: 'maps/trees.json', scale: 1 }, '/args/scale');
    for (const file of ['maps/none.json', 'maps/torn.json']) expect((await voxel('plantsAdd', { file })).json).toMatchObject({ ok: false, error: { code: 'plants_unreadable', path: '/args/file' } });
    await voxelOk('plantsAdd', { file: 'maps/trees.json' });
    const read = folderState();
    await lineStep('undo');
    expect(folderState()).toEqual(s0);
    await voxelOk('plantsAdd', { plants });
    const s1 = folderState();
    expect(s1).toEqual(read);
    expect(overrides()).toMatchObject({ added: plants });
    const cells = await overlayCells();
    for (const p of plants) expect(isWhole(cells.get(trunkCell(p.at as [number, number, number])))).toBe(true);
    await lineStep('undo');
    expect(folderState()).toEqual(s0);
    await lineStep('redo');
    expect(folderState()).toEqual(s1);
    await lineStep('undo');
    expect(folderState()).toEqual(s0);
  }, 120_000);

  it('reports a plant whose candidate is gone as a misfit and keeps its override', async () => {
    const s0 = folderState();
    const p = lists().get('tile_0_0.json')!.find((q) => q.at[0] > 240 && q.at[0] < 252)!;
    const k = keyOf(p);
    await voxelOk('plantsErase', { plant: k });
    // Its ground turned to heath: the candidate grows no more.
    const r = reportOf(await paint(p.at[0], p.at[2], 0.25, HEATH));
    expect(r.written).toEqual(['tile_0_0.json']);
    expect(r.misfits).toEqual([k]);
    expect(allPlants().some((q) => keyOf(q) === k)).toBe(false);
    expect((overrides() as { erased: string[] }).erased).toEqual([k]);
    // Kept, not dropped: undone, the candidate stands again under its erase.
    await lineStep('undo');
    expect(allPlants().some((q) => keyOf(q) === k)).toBe(true);
    await lineStep('undo');
    expect(folderState()).toEqual(s0);
  }, 120_000);

  it("answers a page the plants by tile, overrides applied, names a step's changed tiles, and an export ships them with their model and never the overrides", async () => {
    type Tiles = { ok: boolean; tiles: Array<{ tile: [number, number]; plants: ShippedPlant[]; ids?: string[]; moved?: string[]; erased?: Array<{ id: string; at: number[] }> }> };
    /** What a page draws of an answer: the editor's names left out. */
    const drawnOnly = (t: Tiles): Tiles => ({ ...t, tiles: t.tiles.map((x) => ({ tile: x.tile, plants: x.plants })) });
    const route = async (q = ''): Promise<Tiles> => (await (await fetch(`${base()}/api/v1/projects/${PROJECT}/voxels/${WORLD}/plants${q}`, { headers: auth })).json()) as Tiles;
    const drawn = (t: Tiles): ShippedPlant[] => t.tiles.flatMap((x) => x.plants);
    const want = (): ShippedPlant[] => allPlants().map((q) => ({ dressing: q.dressing, species: q.species, at: [...q.at] as [number, number, number], yaw: q.yaw, scale: q.scale }));
    const s0 = folderState();
    // As the lists hold them: every plant, by the tile it stands in.
    const t0 = await route();
    expect(t0.tiles.map((x) => x.tile)).toEqual([[0, 0], [1, 0]]);
    expect(drawn(t0)).toEqual(want());
    expect((await fetch(`${base()}/api/v1/projects/${PROJECT}/voxels/${WORLD}/plants`)).status).toBe(401);
    // An erase and a move across the tiles' edge: the answers name the tiles whose drawn plants they changed.
    const gone = lists().get('tile_0_0.json')![2]!;
    const mover = lists().get('tile_0_0.json')!.find((q) => q.at[0] > 240 && q.at[0] < 255)!;
    const erased = await voxelOk('plantsErase', { plant: keyOf(gone) });
    const tilesOf = (j: Record<string, unknown>): unknown[] => ((j['followed'] as Array<{ plantTiles?: unknown }> | undefined) ?? []).flatMap((f) => (f.plantTiles !== undefined ? [f.plantTiles] : []));
    expect(tilesOf(erased)).toEqual([[[0, 0]]]);
    const to: [number, number, number] = [258, mover.at[1], mover.at[2]];
    const moved = await voxelOk('plantsMove', { plant: keyOf(mover), at: to, yaw: 45, scale: 1.25 });
    expect(tilesOf(moved)).toEqual([[[0, 0], [1, 0]]]);
    // The route answers the plants with the overrides applied; a tile asked alone, and one holding none, empty.
    const t1 = await route();
    const applied = drawn(t1);
    expect(applied.length).toBe(want().length - 1);
    expect(applied).toContainEqual({ dressing: 'woods', species: 0, at: to, yaw: 45, scale: 1.25 });
    expect(applied.some((q) => q.at[0] === gone.at[0] && q.at[2] === gone.at[2])).toBe(false);
    expect(applied.some((q) => q.at[0] === mover.at[0] && q.at[2] === mover.at[2])).toBe(false);
    const one = await route('?tiles=1,0;5,5');
    expect(one.tiles).toEqual([t1.tiles.find((x) => x.tile[0] === 1)!, { tile: [5, 5], plants: [], ids: [], moved: [], erased: [] }]);
    // The editor's read names each drawn plant (its Plants rail picks by them), the moved one, and the erased one where its rules put it.
    const named = t1.tiles.flatMap((x) => x.plants.map((q, i) => ({ q, id: x.ids![i]! })));
    expect(named.find((n) => n.q.at[0] === to[0] && n.q.at[2] === to[2])!.id).toBe(keyOf(mover));
    expect(t1.tiles.find((x) => x.tile[0] === 1)!.moved).toEqual([keyOf(mover)]);
    expect(t1.tiles.find((x) => x.tile[0] === 0)!.erased).toEqual([{ id: keyOf(gone), at: [...gone.at] }]);
    for (const x of t1.tiles) expect(x.ids).toHaveLength(x.plants.length);
    expect((await fetch(`${base()}/api/v1/projects/${PROJECT}/voxels/${WORLD}/plants?tiles=nope`, { headers: auth })).status).toBe(400);
    // Play's locator answers the same.
    const set = backend._test.playContent.publish({ playSessionId: 'play-plants', projectId: PROJECT, revision: await revision(), snapshotId: 'snap', buildId: 'build', contentDigest: 'd', manifestBytes: new Uint8Array(0), artifacts: [], voxelWorlds: [WORLD] });
    expect(set.ok).toBe(true);
    const play = (await (await fetch(`http://127.0.0.1:${backend.portPreview}/play-content/${set.ok ? set.contentId : ''}/voxels/${WORLD}/plants`)).json()) as Tiles;
    // Play's locator is told what a page draws, never the names.
    expect(play).toEqual(drawnOnly(t1));
    expect(play.tiles.every((x) => x.ids === undefined && x.erased === undefined)).toBe(true);

    // An export: the world row's plants are the route's, its tree model ships, and nothing of the overrides does.
    const r = await fetch(`${base()}/api/v1/admin/projects/${PROJECT}/export`, { method: 'POST', headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' }, body: '{}' });
    const exported = (await r.json()) as Record<string, unknown>;
    expect(r.status, JSON.stringify(exported).slice(0, 600)).toBe(200);
    const out = join(root, 'exports', String(exported['outputDir']));
    const content = readRuntimeContentSync(JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')), (path) => {
      try {
        return new Uint8Array(readFileSync(join(out, path)));
      } catch {
        return null;
      }
    }) as unknown as { voxelWorlds?: ShippedVoxelWorld[]; dependencies?: Array<{ assetId: string }> };
    expect(content.voxelWorlds!.map((w) => w.world)).toEqual([WORLD]);
    expect(content.voxelWorlds![0]!.plants).toEqual(applied);
    expect(content.dependencies!.map((d) => d.assetId)).toContain(treeId);
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) (e.isDirectory() ? walk : (f: string) => files.push(f))(join(dir, e.name));
    };
    walk(out);
    const overrideBytes = readFileSync(join(worldDir, 'plants', 'overrides.json'));
    for (const f of files) {
      const b = readFileSync(f);
      expect(b.equals(overrideBytes), relative(out, f)).toBe(false);
      // The data the build ships (its catalog, its content files) names no override; the engine's code may.
      if (!/\.(js|map)$/.test(f)) expect(b.includes('"erased"') || b.includes('"moved"'), relative(out, f)).toBe(false);
    }
    await lineStep('undo');
    await lineStep('undo');
    expect(folderState()).toEqual(s0);
  }, 240_000);

  it('keeps plants out of a species\' area box, a changed box making again only the tiles it meets', async () => {
    const s0 = folderState();
    const woods = (area?: unknown[]): Record<string, unknown> => ({ dressing: { ...WOODS, species: [{ ...WOODS.species[0]!, model: treeId, ...(area !== undefined ? { conditions: { area } } : {}) }] } });
    const inBox = (p: LargePlant, x0: number, x1: number): boolean => p.at[0] >= x0 && p.at[0] <= x1 && p.at[2] >= 16 && p.at[2] <= 24;
    expect(allPlants().some((p) => inBox(p, 220, 240)), 'plants on the board before').toBe(true);
    // A board on tile (0, 0), its reach (spacing 6 m, the fields' 8 m) short of tile (1, 0) at 256 m and of the
    // tiles before z 0.
    const board = { grow: 'outside', min: [220, -10, 16], max: [240, 20, 24] };
    const kept = await ok('setDressing', woods([board]));
    expect(reportOf(kept)).toMatchObject({ tiles: 1, written: ['tile_0_0.json'] });
    const s1 = folderState();
    expect(s1['plants/tile_1_0.json']).toBe(s0['plants/tile_1_0.json']);
    expect(allPlants().filter((p) => inBox(p, 220, 240)).map(keyOf)).toEqual([]);
    // The board made 3 m deeper: tile (0, 0) again, alone; the plants past its reach stand where they stood.
    const far = (): string[] => allPlants().filter((p) => p.at[0] > 262).map((p) => `${keyOf(p)}@${p.at.join(',')}`).sort();
    const beside = far();
    expect(beside.length).toBeGreaterThan(0);
    const wider = await ok('setDressing', woods([{ ...board, max: [240, 20, 27] }]));
    expect(reportOf(wider).tiles).toBe(1);
    expect(allPlants().filter((p) => p.at[0] >= 220 && p.at[0] <= 240 && p.at[2] >= 16 && p.at[2] <= 27).map(keyOf)).toEqual([]);
    expect(far()).toEqual(beside);
    // An inside box (the first) is a change everywhere the material lies: both tiles made again, plants only in it.
    const plot = await ok('setDressing', woods([{ grow: 'inside', min: [260, -10, 16], max: [300, 20, 24] }]));
    expect(reportOf(plot).written).toEqual(['tile_0_0.json', 'tile_1_0.json']);
    expect(allPlants().length).toBeGreaterThan(0);
    for (const p of allPlants()) expect(inBox(p, 260, 300), keyOf(p)).toBe(true);
    for (let k = 0; k < 3; k++) await lineStep('undo');
    expect(folderState()).toEqual(s0);
  }, 240_000);

  it('stamps a species\' piece alone, and refuses a piece the model\'s file does not hold, naming its pieces', async () => {
    const s0 = folderState();
    const species = (piece: string): Record<string, unknown> => ({ dressing: { ...WOODS, species: [{ ...WOODS.species[0]!, model: treeId, piece }] } });
    const bad = await post(commandEnvelope('setDressing', PROJECT, await revision(), species('branch'), null));
    expect(bad.status).not.toBe(200);
    const error = bad.json['error'] as { code: string; path: string; message: string };
    expect(error).toMatchObject({ code: 'reference_missing', path: '/args/dressing/species/0/piece' });
    expect(error.message).toContain('"trunk", "crown"');
    expect(folderState()).toEqual(s0);
    // The whole tree: its crown's middle (5.5 m up at size 1) is a prop cell over every plant.
    const crownCell = (p: LargePlant): string => `${Math.floor(p.at[0] / M)},${Math.floor((p.at[1] + 5.5 * p.scale) / M)},${Math.floor(p.at[2] / M)}`;
    const whole = await overlayCells();
    for (const p of allPlants()) expect(whole.has(crownCell(p)), `crown of ${keyOf(p)}`).toBe(true);
    // The trunk alone: the same plants (a piece changes no candidate), each a trunk with no crown over it.
    const keys = allPlants().map(keyOf).sort();
    const trunk = await ok('setDressing', species('trunk'));
    expect(reportOf(trunk).plants).toBe(keys.length);
    expect(allPlants().map(keyOf).sort()).toEqual(keys);
    const cells = await overlayCells();
    for (const p of allPlants()) {
      expect(isWhole(cells.get(trunkCell(p.at))), `trunk of ${keyOf(p)}`).toBe(true);
      expect(cells.has(crownCell(p)), `crown of ${keyOf(p)}`).toBe(false);
    }
    // Stored as sent, piece and all; its undo takes the trunks back to trees.
    const captured = backend._test.service.readCapturedV3(PROJECT);
    if (!captured.ok) throw new Error(captured.error.code);
    expect((captured.read.content as { dressings: Array<{ species: Array<{ piece?: string }> }> }).dressings[0]!.species[0]!.piece).toBe('trunk');
    await lineStep('undo');
    expect(folderState()).toEqual(s0);
  }, 240_000);

  it('takes a species\' drawing fields, each stored as sent; drawing alone makes no tile again, a sink lowers every foot; the other class\'s refused; undone', async () => {
    const s0 = folderState();
    const plants0 = allPlants();
    const content = (): { dressings: Array<{ species: Array<Record<string, unknown>> }> } => {
      const captured = backend._test.service.readCapturedV3(PROJECT);
      if (!captured.ok) throw new Error(captured.error.code);
      return captured.read.content as never;
    };
    const species0 = content().dressings[0]!.species;
    const tree = { ...WOODS.species[0]!, model: treeId };
    const woods = (...list: Record<string, unknown>[]): Record<string, unknown> => ({ dressing: { ...WOODS, species: list } });
    const refusal = async (args: Record<string, unknown>): Promise<{ code: string; path: string; message: string }> => {
      const r = await post(commandEnvelope('setDressing', PROJECT, await revision(), args, null));
      expect(r.status).not.toBe(200);
      return r.json['error'] as { code: string; path: string; message: string };
    };
    // Every large drawing field, one step: how the plants are drawn changes no plant, so no tile is made again.
    const drawing = { castShadow: true, shadowDistance: 40, blobShadow: 1.5, impostorSize: 0.02, bendAway: 0.5 };
    const drawn = await ok('setDressing', woods({ ...tree, ...drawing }));
    expect(((drawn['plants'] as Report[] | undefined) ?? []).flatMap((r) => r.written)).toEqual([]);
    expect(folderState()).toEqual(s0);
    expect(content().dressings[0]!.species[0]).toEqual({ ...species0[0], ...drawing });
    // A cover species' fields (added after the tree: the tree's place, and its plants, stay).
    const cover = { model: treeId, class: 'cover', density: 1, coverDistance: 20, sink: 0.05, bendAway: 0.3 };
    await ok('setDressing', woods({ ...tree, ...drawing }, cover));
    expect(folderState()).toEqual(s0);
    expect(content().dressings[0]!.species[1]).toEqual({ model: treeId, class: 'cover', density: 1, sink: 0.05, coverDistance: 20, bendAway: 0.3 });
    // Each field of the other class refused with why, and a value out of bounds; nothing written.
    for (const [k, v] of [['castShadow', true], ['shadowDistance', 40], ['blobShadow', 1], ['impostorSize', 0.02]] as const) {
      const e = await refusal(woods({ ...tree, ...drawing }, { ...cover, [k]: v }));
      expect(e, k).toMatchObject({ code: 'field_unexpected', path: `/args/dressing/species/1/${k}` });
      expect(e.message).toContain('large species');
    }
    expect(await refusal(woods({ ...tree, ...drawing, coverDistance: 20 }))).toMatchObject({ code: 'field_unexpected', path: '/args/dressing/species/0/coverDistance' });
    expect(await refusal(woods({ ...tree, castShadow: undefined, shadowDistance: 40 }))).toMatchObject({ code: 'field_unexpected', path: '/args/dressing/species/0/shadowDistance' });
    expect(await refusal(woods({ ...tree, ...drawing, shadowDistance: 0 }))).toMatchObject({ code: 'field_value', path: '/args/dressing/species/0/shadowDistance' });
    expect(folderState()).toEqual(s0);
    // A sink: the same plants, each foot lowered by it (and stamped there), both tiles made again.
    const sunk = await ok('setDressing', woods({ ...tree, ...drawing, sink: 0.25 }, cover));
    expect(reportOf(sunk).written).toEqual(['tile_0_0.json', 'tile_1_0.json']);
    const lowered = new Map(allPlants().map((p) => [keyOf(p), p]));
    expect([...lowered.keys()].sort()).toEqual(plants0.map(keyOf).sort());
    for (const p of plants0) expect(lowered.get(keyOf(p))!.at[1], keyOf(p)).toBeCloseTo(p.at[1] - 0.25, 5);
    for (let k = 0; k < 3; k++) await lineStep('undo');
    expect(folderState()).toEqual(s0);
    expect(content().dressings[0]!.species).toEqual(species0);
  }, 240_000);
  it('a brush erases every plant in it and grows a species in it by its rules, each kept through a regeneration by a rule change; a step each, undone', async () => {
    const s0 = folderState();
    type Tiles = { tiles: Array<{ plants: ShippedPlant[] }> };
    const standing = async (): Promise<ShippedPlant[]> => ((await (await fetch(`${base()}/api/v1/projects/${PROJECT}/voxels/${WORLD}/plants`, { headers: auth })).json()) as Tiles).tiles.flatMap((t) => t.plants);
    const inDisc = (p: { at: readonly number[] }, x: number, z: number, r: number): boolean => (p.at[0]! - x) ** 2 + (p.at[2]! - z) ** 2 <= r * r;
    const [X, Z, R] = [270, 20, 8];
    const there = allPlants().filter((p) => inDisc(p, X, Z, R));
    expect(there.length).toBeGreaterThan(0);
    // Refusals: a brush with a plant's name, a radius past the bound, a brush add with a turn, a species no material grows.
    expect((await voxel('plantsErase', { plant: keyOf(there[0]!), at: [X, SURFACE_M, Z], radius: R })).json).toMatchObject({ ok: false, error: { code: 'invalid_args' } });
    expect((await voxel('plantsErase', { at: [X, SURFACE_M, Z], radius: 1000 })).json).toMatchObject({ ok: false, error: { code: 'invalid_args' } });
    expect((await voxel('plantsAdd', { dressing: 'woods', species: 0, at: [X, SURFACE_M, Z], radius: R, yaw: 0 })).json).toMatchObject({ ok: false, error: { code: 'invalid_args' } });
    expect((await voxel('plantsAdd', { dressing: 'woods', species: 5, at: [X, SURFACE_M, Z], radius: R })).json).toMatchObject({ ok: false, error: { code: 'invalid_args' } });
    // Where the rules' plants stand, a brush add grows nothing more (each spot within the spacing of one).
    expect((await voxel('plantsAdd', { dressing: 'woods', species: 0, at: [X, SURFACE_M, Z], radius: R })).json).toMatchObject({ ok: false, error: { code: 'no_change' } });
    // On stone (no material naming the dressing) it grows nothing either.
    expect((await voxel('plantsAdd', { dressing: 'woods', species: 0, at: [330, SURFACE_M, Z], radius: R })).json).toMatchObject({ ok: false, error: { code: 'no_change' } });
    expect(folderState()).toEqual(s0);
    // The erase brush: every plant in the disc erased by its key, one step; none drawn there.
    await voxelOk('plantsErase', { at: [X, SURFACE_M, Z], radius: R });
    expect((overrides() as { erased: string[] }).erased).toEqual(there.map(keyOf).sort());
    expect((await standing()).filter((p) => inDisc(p, X, Z, R))).toEqual([]);
    expect((await voxel('plantsErase', { at: [X, SURFACE_M, Z], radius: R })).json).toMatchObject({ ok: false, error: { code: 'no_change' } });
    const s1 = folderState();
    // The add brush over half the cleared disc: its plants by the species' own spacing, sizes and turns, on the grass.
    const [AX, AR] = [X + 3, 4];
    await voxelOk('plantsAdd', { dressing: 'woods', species: 0, at: [AX, SURFACE_M, Z], radius: AR });
    const added = (overrides() as { added: Array<{ dressing: string; species: number; at: number[]; yaw: number; scale: number }> }).added;
    expect(added.length).toBeGreaterThan(0);
    for (const p of added) {
      expect(inDisc(p, AX, Z, AR)).toBe(true);
      expect(p.at[1]).toBe(SURFACE_M);
      expect(p.scale).toBeGreaterThanOrEqual(0.5);
      expect(p.scale).toBeLessThanOrEqual(1.5);
    }
    for (let i = 0; i < added.length; i++) for (let j = i + 1; j < added.length; j++) expect(Math.hypot(added[i]!.at[0]! - added[j]!.at[0]!, added[i]!.at[2]! - added[j]!.at[2]!)).toBeGreaterThanOrEqual(6);
    for (const p of added) expect(isWhole((await overlayCells()).get(trunkCell(p.at)))).toBe(true);
    // Brushed again on the same spot: nothing new (each spot within the spacing of a plant now standing).
    expect((await voxel('plantsAdd', { dressing: 'woods', species: 0, at: [AX, SURFACE_M, Z], radius: AR })).json).toMatchObject({ ok: false, error: { code: 'no_change' } });
    const s2 = folderState();
    // A rule change (the species' size range) makes both tiles again: the erased stay erased, the added stay added.
    const changed = await ok('setDressing', { dressing: { ...WOODS, species: [{ ...WOODS.species[0]!, model: treeId, scale: [0.6, 1.4] }] } });
    expect(reportOf(changed).written).toEqual(['tile_0_0.json', 'tile_1_0.json']);
    expect(allPlants().filter((p) => inDisc(p, X, Z, R)).map(keyOf).sort()).toEqual(there.map(keyOf).sort());
    expect(folderState()['plants/overrides.json']).toBe(s2['plants/overrides.json']);
    const now = await standing();
    for (const p of added) expect(now.some((q) => q.at[0] === p.at[0] && q.at[2] === p.at[2] && q.scale === p.scale)).toBe(true);
    expect(now.filter((p) => inDisc(p, X, Z, R)).length).toBe(added.length);
    // The erase brush takes an added plant away too.
    await voxelOk('plantsErase', { at: [AX, SURFACE_M, Z], radius: AR });
    expect((overrides() as { added: unknown[] }).added).toEqual([]);
    // Undone: the erase and the rule change back to the add's files, then the add, then the erase.
    await lineStep('undo');
    await lineStep('undo');
    expect(folderState()).toEqual(s2);
    await lineStep('undo');
    expect(folderState()).toEqual(s1);
    await lineStep('undo');
    expect(folderState()).toEqual(s0);
  }, 240_000);
});
