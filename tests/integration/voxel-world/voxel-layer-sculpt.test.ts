/**
 * Strokes into a layered world's sculpt layers, against a real backend over HTTP with its world on disk: flat ground,
 * made a stack by `addVoxelLayer` (a height layer, over the Hand edits layers the stack is made with). A dig into the
 * Hand edits layer under a height raise lands in the layer's dug store, never in the world grid, and shows in the
 * compiled grid only where the raise does not fill it back; undo and redo give the layer's and the grid's bytes back;
 * a generated layer is refused; a body is written over the compiled grid; a stroke the compile writes in
 * batches leaves the next command free of `world_changed`. A heightmap imported makes a heightmap layer above the base,
 * and the compile follows it into the grid; its undo gives both back.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createWorldStore, encodeColumnGrid, HEIGHT_GRID, LAYER_DUG_VALUE, LAYER_HEIGHT_STEPS, valueMaterial, valueOf, VOXEL_ROLE, type VoxelRecord, type VoxelStoreCandidate } from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { readCompiledKeys, readVoxelWorldManifest, RegionWorld, writeVoxelWorld, zstdCompress, type VoxelLayer } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8551';
const TOKEN = 'layer-sculpt-token';
const ADMIN = 'layer-sculpt-admin-token';
const PROJECT = 'sculpted';
const WORLD = 'dale';
const WORLD_ID = '4b5c6d7e8f90a1b2c3d4e5f60718293a';
const PAINT = 9;
const WATER = 5;
const GROUND = 6;
const grid = chunkGrid(32);
const air: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
const opts = { grid, worldId: hexToBytes(WORLD_ID), layout: 'stacked' as const, footprint: 512 as const, gridId: 0 };

let backend: Backend;
let teardown: () => Promise<void>;
let root = '';
let worldDir = '';

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
const cmd = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), args, null));
const voxel = (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post({ op, projectId: PROJECT, requestId: `req-${randomBytes(16).toString('hex')}`, args: { world: WORLD, ...args } });
const edit = (command: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => voxel('editVoxels', { command: { v: 8, grid: 0, ...command } });
const code = (r: { json: Record<string, unknown> }): unknown => (r.json['error'] as { code?: unknown } | undefined)?.code;

/** Every file of a folder of the world, by path: its bytes. */
function folderBytes(folder: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const dir = join(worldDir, folder);
  if (!existsSync(dir)) return out;
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.set(relative(worldDir, p), readFileSync(p));
    }
  };
  walk(dir);
  return out;
}

const storeOf = async (folder: string, files: readonly string[], prefix: 'r' | 'd' = 'r'): Promise<VoxelStoreCandidate> => (await RegionWorld.open(join(worldDir, folder), { ...opts, prefix }, files.filter((f) => f.startsWith(`${prefix}.`)))).world.store;
const at = (s: VoxelStoreCandidate, x: number, y: number, z: number): number => valueOf(s.voxelAt(x, y, z, { ...air }));
const compiled = async (): Promise<VoxelStoreCandidate> => storeOf('grid-0', readVoxelWorldManifest(worldDir).regions);
const layerOf = (id: number): VoxelLayer => readVoxelWorldManifest(worldDir).layers!.find((l) => l.id === id)!;
/** Cells of a box (inclusive) that are not air in a store. */
function solid(s: VoxelStoreCandidate, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): number {
  let n = 0;
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) if (at(s, x, y, z) !== 0) n++;
  return n;
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-layer-sculpt-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8552', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }, { token: ADMIN, scope: 'admin' }], exportRoot: join(root, 'exports'), engineRoot: REPO });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Sculpted').ok).toBe(true);
  worldDir = join(backend._test.service.projectDir(PROJECT)!, 'voxels', WORLD);
  // Flat ground 6 m deep, its top cell at y -1, over x [-320, 320) z [-64, 64) cells.
  const s = createWorldStore(grid);
  flatGround(s as never, -320, 320, -64, 64, 12, 0);
  writeVoxelWorld(worldDir, { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s as never);
  const water = await cmd('setMaterial', { material: { materialId: 'mat-water', name: 'Water', shader: 'standard', params: {}, textures: {}, voxel: { id: WATER, use: 'liquid' } } });
  expect(water.status, JSON.stringify(water.json)).toBe(200);
  // A water table 3 m down (under rows -7 and -8): a shaft dug with its preview seeps full there.
  const made = await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Dale', components: { voxelWorld: { world: WORLD, waterTable: { level: -3, material: WATER } } } });
  expect(made.status, JSON.stringify(made.json)).toBe(200);
}, 60_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('strokes into a layered world', () => {
  it('lands in the sculpt layer, shows through a raise only where it does not cover, undoes and redoes both stores and the grid', async () => {
    const grid0 = folderBytes('grid-0');
    // A height layer added: the world becomes a stack first, its Hand edits layers with it; no compiled cell moves.
    const added = await voxel('addVoxelLayer', { kind: 'height', name: 'Hills' });
    expect(added.status, JSON.stringify(added.json)).toBe(200);
    const hills = (added.json['layers'] as { layer: number }).layer;
    const m0 = readVoxelWorldManifest(worldDir);
    expect(m0.layers!.map((l) => [l.kind, l.name])).toEqual([
      ['base', 'Base'],
      ['sculpt', 'Hand edits'],
      ['paint', 'Hand paint'],
      ['height', 'Hills'],
      ['props', 'Props'],
    ]);
    const hand = m0.layers![1]!.id;
    expect(folderBytes('grid-0')).toEqual(grid0);
    expect([...readCompiledKeys(worldDir)!.keys()].sort()).toEqual([...m0.regions].sort());
    let settled = await backend._test.voxelWorlds.layers.settled(PROJECT, WORLD);
    expect(settled!.pending).toEqual({ columns: 0, regions: 0 });
    expect(settled!.stats?.columns ?? 0).toBe(0);

    // The raise: 3 cells over x [0, 5) z [0, 10), a column grid of the Hills layer (the column stroke comes with editLayer).
    const delta = new Int16Array(32 * 32);
    for (let x = 0; x < 5; x++) for (let z = 0; z < 10; z++) delta[x + z * 32] = 3 * LAYER_HEIGHT_STEPS;
    const tile = { tx: 0, tz: 0, tile: { kind: 'samples' as const, channels: [delta, new Int32Array(32 * 32), new Uint8Array(32 * 32)] } };
    const bytes = encodeColumnGrid({ worldId: hexToBytes(WORLD_ID), layerId: hills, rx: 0, rz: 0, edge: 32, footprint: 512, form: HEIGHT_GRID }, [tile], zstdCompress)!;
    const layers = m0.layers!.map((l) => (l.id === hills ? ({ ...l, files: ['c.0.0.vxc'] } as VoxelLayer) : l));
    const raised = await backend._test.voxelWorlds.layers.change(PROJECT, WORLD, { layers, files: [{ layer: hills, name: 'c.0.0.vxc', bytes }], from: 3, boxes: [{ minX: 0, minY: -16, minZ: 0, maxX: 4, maxY: 16, maxZ: 9 }] });
    expect(raised.ok, JSON.stringify(raised)).toBe(true);
    expect(solid(await compiled(), 0, 4, 0, 2, 0, 9)).toBe(150);

    // A pit dug 3 cells deep over x [-5, 5) z [0, 10) into the Hand edits layer, under the raise.
    const beforeStroke = { grid: folderBytes('grid-0'), layer: folderBytes(`layers/${hand}`) };
    const dug = await edit({ kind: 'fill', min: [-5, -3, 0], max: [4, -1, 9], mode: 'dig' });
    expect(dug.status, JSON.stringify(dug.json)).toBe(200);
    expect(dug.json['cells']).toBe(300);
    // The answer names Hills: it lies over the Hand edits and writes where the pit is.
    expect((dug.json['layers'] as { layer: number; queued: number })).toEqual({ layer: hand, queued: 0, over: [hills] });
    expect((dug.json['chunks'] as unknown[]).length).toBeGreaterThan(0);
    // The layer holds the dig as dug cells (none in its cells store); the base is as it was.
    const handLayer = layerOf(hand);
    expect(handLayer.files.some((f) => f.startsWith('d.'))).toBe(true);
    const dugStore = await storeOf(`layers/${hand}`, handLayer.files, 'd');
    let dugCells = 0;
    for (let x = -8; x < 8; x++) for (let y = -6; y < 2; y++) for (let z = -2; z < 12; z++) if (at(dugStore, x, y, z) === LAYER_DUG_VALUE) dugCells++;
    expect(dugCells).toBe(300);
    expect(solid(await storeOf(`layers/${hand}`, handLayer.files), -8, 8, -6, 2, -2, 12)).toBe(0);
    expect(solid(await storeOf('layers/0', layerOf(0).files), -5, 4, -3, -1, 0, 9)).toBe(300);
    // The compiled grid: the pit where the raise does not cover it, the ground back at its old height where it does.
    const after = await compiled();
    expect(solid(after, -5, -1, -3, -1, 0, 9)).toBe(0);
    expect(solid(after, 0, 4, -3, -1, 0, 9)).toBe(150);
    expect(solid(after, 0, 4, 0, 2, 0, 9)).toBe(0);
    const afterStroke = { grid: folderBytes('grid-0'), layer: folderBytes(`layers/${hand}`) };

    // Refused: a stroke naming the base or a height layer; nothing written.
    const onBase = await edit({ kind: 'fill', min: [10, -1, 0], max: [10, -1, 0], mode: 'dig', layer: 0 });
    expect(code(onBase)).toBe('layer_not_manual');
    const onHills = await edit({ kind: 'fill', min: [10, -1, 0], max: [10, -1, 0], mode: 'dig', layer: hills });
    expect(code(onHills)).toBe('layer_wrong_kind');
    expect(folderBytes('grid-0')).toEqual(afterStroke.grid);

    // Undo gives back both stores and the grid, byte for byte; redo the stroke again.
    const undone = await post(commandEnvelope('undo', PROJECT, await revision(), {}, null));
    expect(undone.status, JSON.stringify(undone.json)).toBe(200);
    expect(folderBytes('grid-0')).toEqual(beforeStroke.grid);
    expect(folderBytes(`layers/${hand}`)).toEqual(beforeStroke.layer);
    expect(layerOf(hand).files).toEqual([]);
    const redone = await post(commandEnvelope('redo', PROJECT, await revision(), {}, null));
    expect(redone.status, JSON.stringify(redone.json)).toBe(200);
    expect(folderBytes('grid-0')).toEqual(afterStroke.grid);
    expect(folderBytes(`layers/${hand}`)).toEqual(afterStroke.layer);

    // A water body in the pit: its water written over the compiled grid (the compile's media tail), the layers untouched.
    const lake = await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Pond', transform: { position: [-1.25, -1, 2.5] }, components: { waterBody: { world: WORLD, level: -0.75, material: WATER, reach: 6 } } });
    expect(lake.status, JSON.stringify(lake.json).slice(0, 400)).toBe(200);
    expect(valueMaterial(at(await compiled(), -3, -3, 5))).toBe(WATER);
    expect(folderBytes(`layers/${hand}`)).toEqual(afterStroke.layer);

    // A paint over 40 chunk columns compiles in batches after its answer; the next command is not refused world_changed.
    const wide = await edit({ kind: 'fill', min: [-320, -1, -64], max: [319, -1, -1], mode: 'paint', voxel: { material: PAINT, role: VOXEL_ROLE.terrain, wetness: 0 } });
    expect(wide.status, JSON.stringify(wide.json)).toBe(200);
    expect((wide.json['layers'] as { queued: number }).queued).toBe(40);
    settled = await backend._test.voxelWorlds.layers.settled(PROJECT, WORLD);
    expect(settled!.pending).toEqual({ columns: 0, regions: 0 });
    expect(settled!.stats!.batches).toBeGreaterThan(0);
    const painted = await compiled();
    let n = 0;
    for (let x = -320; x < 320; x += 7) for (let z = -64; z < 0; z += 5) if (valueMaterial(at(painted, x, -1, z)) === PAINT) n++;
    expect(n).toBe(Math.ceil(640 / 7) * Math.ceil(64 / 5));
    const next = await edit({ kind: 'fill', min: [100, -1, 20], max: [101, -1, 21], mode: 'dig' });
    expect(next.status, JSON.stringify(next.json)).toBe(200);
    // The water table's preview: a shaft dug with it seeps full under the table, in the layer with the dig.
    const shaft = await edit({ kind: 'fill', min: [200, -8, 30], max: [201, -1, 31], mode: 'dig', waterTable: true });
    expect(shaft.status, JSON.stringify(shaft.json)).toBe(200);
    expect(shaft.json['cells']).toBe(32);
    const files = layerOf(hand).files;
    expect(valueMaterial(at(await storeOf(`layers/${hand}`, files), 200, -8, 30))).toBe(WATER);
    expect(at(await storeOf(`layers/${hand}`, files, 'd'), 200, -2, 30)).toBe(LAYER_DUG_VALUE);
    const wet = await compiled();
    expect(valueMaterial(at(wet, 201, -7, 31))).toBe(WATER);
    expect(at(wet, 201, -6, 31)).toBe(0);
    // The kit test scene lands in the Hand edits layer too.
    const kit = await voxel('writeKitTestScene', { origin: [-300, 0, 2], material: PAINT });
    expect(kit.status, JSON.stringify(kit.json).slice(0, 300)).toBe(200);
    expect(kit.json['scene']).toBeDefined();
    expect((kit.json['layers'] as { layer: number }).layer).toBe(hand);
    await backend._test.voxelWorlds.layers.settled(PROJECT, WORLD);
    const built = solid(await storeOf(`layers/${hand}`, layerOf(hand).files), -300, -200, 0, 40, 2, 60);
    expect(built).toBeGreaterThan(0);
    expect(solid(await compiled(), -300, -200, 0, 40, 2, 60)).toBe(built);
    // Every compiled file keyed: a reopen compiles nothing.
    expect([...readCompiledKeys(worldDir)!.keys()].sort()).toEqual([...readVoxelWorldManifest(worldDir).regions].sort());
  }, 240_000);

  it('imports a heightmap into a heightmap layer above the base, the compile following; its undo takes it out', async () => {
    const mat = await cmd('setMaterial', { material: { materialId: 'turf', name: 'turf', shader: 'standard', params: {}, textures: {}, voxel: { id: GROUND, use: 'terrain' } } });
    expect(mat.status, JSON.stringify(mat.json)).toBe(200);
    // A 16 m square at 1 m a pixel, 2 … 4 m high, over x [80, 112) z [-40, -8) cells.
    const n = 16;
    const px = Buffer.alloc(n * n * 2);
    for (let i = 0; i < n * n; i++) px.writeUInt16LE(32768 + (i % 7) * 1000, i * 2);
    const projectDir = backend._test.service.projectDir(PROJECT)!;
    mkdirSync(join(projectDir, 'maps'), { recursive: true });
    writeFileSync(join(projectDir, 'maps', 'knoll.r16'), px);
    const grid0 = folderBytes('grid-0');
    const base0 = folderBytes('layers/0');
    const imported = await voxel('importHeightmap', { image: 'maps/knoll.r16', size: [n, n], metresPerPixel: 1, heights: { black: 0, white: 4 }, origin: [40, -20], material: GROUND });
    expect(imported.status, JSON.stringify(imported.json).slice(0, 400)).toBe(200);
    // A heightmap layer took the image, above the base (unchanged); the world grid only what its compile wrote after.
    const stack = readVoxelWorldManifest(worldDir).layers!;
    expect(stack.map((l) => l.kind)).toEqual(['base', 'heightmap', 'sculpt', 'paint', 'height', 'props']);
    expect(stack[1]!.files.length).toBeGreaterThan(0);
    expect(folderBytes('layers/0')).toEqual(base0);
    let settled = await backend._test.voxelWorlds.layers.settled(PROJECT, WORLD);
    expect(settled!.pending).toEqual({ columns: 0, regions: 0 });
    expect(valueMaterial(at(await compiled(), 90, 3, -30))).toBe(GROUND);
    expect(folderBytes('grid-0')).not.toEqual(grid0);
    const undone = await post(commandEnvelope('undo', PROJECT, await revision(), {}, null));
    expect(undone.status, JSON.stringify(undone.json).slice(0, 400)).toBe(200);
    expect(readVoxelWorldManifest(worldDir).layers!.map((l) => l.kind)).toEqual(['base', 'sculpt', 'paint', 'height', 'props']);
    expect(folderBytes('layers/0')).toEqual(base0);
    settled = await backend._test.voxelWorlds.layers.settled(PROJECT, WORLD);
    expect(settled!.pending).toEqual({ columns: 0, regions: 0 });
    expect(folderBytes('grid-0')).toEqual(grid0);
  }, 240_000);

  it("serves the Layers panel: the stack and its compile's progress, the brush's selected layer, a move and a delete over the command route", async () => {
    const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
    const url = `${base()}/api/v1/projects/${PROJECT}/voxels/${WORLD}/layers`;
    const read = async (): Promise<{ layers: VoxelLayer[]; pending: { columns: number; regions: number; ring: number } }> => {
      const r = await fetch(url, { headers });
      expect(r.status).toBe(200);
      return (await r.json()) as { layers: VoxelLayer[]; pending: { columns: number; regions: number; ring: number } };
    };
    await backend._test.voxelWorlds.layers.settled(PROJECT, WORLD);
    const stack = await read();
    expect(stack.layers.map((l) => l.kind)).toEqual(['base', 'sculpt', 'paint', 'height', 'props']);
    expect(stack.pending).toEqual({ columns: 0, regions: 0, ring: 0 });
    const hills = stack.layers[3]!.id;
    const paint = stack.layers[2]!.id;
    const sel = await fetch(`${url}/select`, { method: 'POST', headers, body: JSON.stringify({ layer: hills }) });
    expect(sel.status).toBe(200);
    expect((await fetch(`${url}/select`, { method: 'POST', headers, body: JSON.stringify({ layer: 'Hills' }) })).status).toBe(400);
    expect((await fetch(url, { headers: { 'content-type': 'application/json' } })).status).toBe(401);
    // Hills moved under Hand paint, then Hand paint deleted (its folder aside), each one command; undone in turn.
    const moved = await voxel('moveVoxelLayer', { layer: hills, below: paint });
    expect(moved.status, JSON.stringify(moved.json)).toBe(200);
    expect((await read()).layers.map((l) => l.kind)).toEqual(['base', 'sculpt', 'height', 'paint', 'props']);
    const gone = await voxel('deleteVoxelLayer', { layer: paint });
    expect(gone.status, JSON.stringify(gone.json)).toBe(200);
    expect((await read()).layers.map((l) => l.kind)).toEqual(['base', 'sculpt', 'height', 'props']);
    for (let i = 0; i < 2; i++) expect((await post(commandEnvelope('undo', PROJECT, await revision(), {}, null))).status).toBe(200);
    expect((await read()).layers.map((l) => l.kind)).toEqual(['base', 'sculpt', 'paint', 'height', 'props']);
    await backend._test.voxelWorlds.layers.settled(PROJECT, WORLD);
  }, 240_000);
});
