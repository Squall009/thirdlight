/**
 * An existing world made a layer stack, against a real backend with its world on disk: a road over flat ground with a
 * cell painted by hand on it, a lake in a pit and a fog body. Made a stack, the world grid's files are the same bytes
 * (nothing to compile: the open finds every key current), the base layer holds what deleting the road, the lake and
 * the fog through their commands gives (the ground back under the road, the pit dry, the air clear), the files the
 * removals did not touch are links to the world grid's, the road's record is gone, and the painted cell is a misfit
 * in Problems. Then the road is the spline layer's: moved, it gives the ground back where it was (no record kept), a
 * cell painted by hand over it in the Hand edits layer stays as painted, and the move's undo brings the road back.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createWorldStore, valueMaterial, valueOf, VOXEL_ROLE, type VoxelRecord, type VoxelStoreCandidate } from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { readCompiledKeys, readVoxelWorldManifest, RegionWorld, writeVoxelWorld, type LayerAdopted } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8541';
const TOKEN = 'layer-base-token';
const ADMIN = 'layer-base-admin-token';
const PROJECT = 'stacked';
const WORLD = 'vale';
const WORLD_ID = '3a4b5c6d7e8f90a1b2c3d4e5f6071829';
const ROCK = 1;
const ROAD = 7;
const PAINT = 9;
const WATER = 5;
const MIST = 20;
const grid = chunkGrid(32);
const air: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
const ROAD_VOXELS = { kind: 'road', material: ROAD, bed: { material: ROCK, depth: 1 }, shoulder: { width: 2, slope: 1 }, clear: 3 };

let backend: Backend;
let teardown: () => Promise<void>;
let root = '';
let worldDir = '';
let road = '';
let lake = '';
let mist = '';

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
const cmd = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), args, null));
const made = async (args: Record<string, unknown>): Promise<string> => {
  const r = await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', ...args });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json['createdId'] as string;
};

/** Every file of the world folder but the manifest, by path: its bytes. */
function folderBytes(): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name !== 'world.json') out.set(relative(worldDir, p), readFileSync(p));
    }
  };
  walk(worldDir);
  return out;
}

const opts = { grid, worldId: hexToBytes(WORLD_ID), layout: 'stacked' as const, footprint: 512 as const, gridId: 0 };
const storeOf = async (folder: string, files: readonly string[]): Promise<VoxelStoreCandidate> => (await RegionWorld.open(join(worldDir, folder), opts, files)).world.store;
const at = (s: VoxelStoreCandidate, x: number, y: number, z: number): number => valueOf(s.voxelAt(x, y, z, { ...air }));

/** Cells where two stores differ over the test's ground (y -16 … 16). */
function differences(a: VoxelStoreCandidate, b: VoxelStoreCandidate): string[] {
  const out: string[] = [];
  for (let x = -128; x < 128; x++) for (let z = -64; z < 64; z++) for (let y = -16; y < 16; y++) if (at(a, x, y, z) !== at(b, x, y, z)) out.push(`${x},${y},${z}: ${at(a, x, y, z)} / ${at(b, x, y, z)}`);
  return out;
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-layer-base-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8542', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }, { token: ADMIN, scope: 'admin' }], exportRoot: join(root, 'exports'), engineRoot: REPO });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Stacked').ok).toBe(true);
  worldDir = join(backend._test.service.projectDir(PROJECT)!, 'voxels', WORLD);
  // Flat ground 6 m deep over x [-64, 64) m, z [-32, 32) m, a pit 3 m deep for the lake.
  const s = createWorldStore(grid);
  flatGround(s as never, -128, 128, -64, 64, 12, 0);
  for (let x = -80; x < -40; x++) for (let z = -20; z < 20; z++) for (let y = -6; y < 0; y++) s.setVoxel(x, y, z, air);
  // A field in a region of its own, far from the road and the bodies.
  flatGround(s as never, 600, 640, 0, 40, 12, 0);
  writeVoxelWorld(worldDir, { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s as never);
  await made({ name: 'Vale', components: { voxelWorld: { world: WORLD } } });
  road = await made({ name: 'Road', transform: { position: [0, 0, 0] }, components: { spline: { points: [{ at: [-10, 0, -10] }, { at: [12, 0, 0] }, { at: [34, 0, 10] }], width: 6, voxels: ROAD_VOXELS } } });
  lake = await made({ name: 'Lake', transform: { position: [-30, -1.75, 0.25] }, components: { waterBody: { world: WORLD, level: -1, material: WATER, reach: 15 } } });
  mist = await made({ name: 'Mist', transform: { position: [20, 0, 20] }, components: { fogBody: { world: WORLD, size: [8, 2, 8], material: MIST, density: 10, fade: 1 } } });
  // A cell of the road painted by hand.
  const painted = await post({ op: 'editVoxels', projectId: PROJECT, requestId: `req-${randomBytes(16).toString('hex')}`, args: { world: WORLD, command: { v: 2, grid: 0, kind: 'fill', min: [-14, -1, -20], max: [-14, -1, -20], mode: 'paint', voxel: { material: PAINT, role: VOXEL_ROLE.terrain, wetness: 0 } } } });
  expect(painted.status, JSON.stringify(painted.json)).toBe(200);
}, 60_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('an existing world made a layer stack', () => {
  it('keeps the world grid byte for byte, its base the ground the removal paths give, the painted road cell a misfit', async () => {
    const m0 = readVoxelWorldManifest(worldDir);
    const before = folderBytes();
    const recordPath = join(worldDir, 'structures', `${road}.tlvo`);
    expect(existsSync(recordPath)).toBe(true);
    // What deleting the road, the lake and the fog gives today, then taken back by undo, byte for byte.
    for (const id of [road, lake, mist]) expect((await cmd('deleteEntity', { entityId: id })).status).toBe(200);
    const removed = await storeOf('grid-0', readVoxelWorldManifest(worldDir).regions);
    for (let k = 0; k < 3; k++) expect((await post(commandEnvelope('undo', PROJECT, await revision(), {}, null))).status).toBe(200);
    expect(folderBytes()).toEqual(before);

    const out = (await backend._test.voxelWorlds.layers.adopt(PROJECT, WORLD)) as LayerAdopted;
    expect(out.ok, JSON.stringify(out)).toBe(true);
    expect(out).toMatchObject({ splines: 1, water: 1, fog: 1 });
    expect(out.cells).toBeGreaterThan(1000);
    console.info(`[layer base] made a stack: ${out.cells} cells taken out of the base, ${out.links} files linked, ${out.own} of their own, ${out.misfits.length} misfit(s)`);
    expect(out.layers.map((l) => l.kind)).toEqual(['base', 'spline', 'sculpt', 'paint', 'props']);
    // The world grid: the same files, the same bytes.
    const m = readVoxelWorldManifest(worldDir);
    expect(m.regions).toEqual(m0.regions);
    for (const f of m0.regions) expect(readFileSync(join(worldDir, 'grid-0', f)).equals(before.get(join('grid-0', f))!), f).toBe(true);
    // The base: the ground the three removals give, cell for cell; the road's surface is ground there, not in the grid.
    const baseFiles = m.layers![0]!.files;
    const baseStore = await storeOf('layers/0', baseFiles);
    expect(differences(baseStore, removed)).toEqual([]);
    expect(valueMaterial(at(baseStore, 0, -1, -10))).not.toBe(ROAD);
    expect(valueMaterial(at(await storeOf('grid-0', m.regions), 0, -1, -10))).toBe(ROAD);
    // Files the removals did not touch are links to the world grid's.
    expect(out.links + out.own).toBe(baseFiles.length);
    for (const f of baseFiles) {
      const linked = statSync(join(worldDir, 'layers', '0', f)).ino === statSync(join(worldDir, 'grid-0', f)).ino;
      expect(linked, f).toBe(readFileSync(join(worldDir, 'layers', '0', f)).equals(readFileSync(join(worldDir, 'grid-0', f))));
    }
    expect(out.own).toBeGreaterThan(0);
    expect(out.links).toBeGreaterThan(0);
    // Every compiled file has its key: an open finds nothing to compile.
    expect([...readCompiledKeys(worldDir)!.keys()].sort()).toEqual([...m.regions].sort());
    const settled = await backend._test.voxelWorlds.layers.settled(PROJECT, WORLD);
    expect(settled!.pending).toEqual({ columns: 0, regions: 0 });
    expect(settled!.stats?.columns ?? 0).toBe(0);
    // The record goes; the painted cell stays in the base as it was, and is named.
    expect(existsSync(recordPath)).toBe(false);
    expect(valueMaterial(at(baseStore, -14, -1, -20))).toBe(PAINT);
    expect(out.misfits).toEqual(expect.arrayContaining([{ entityId: road, x: -14, y: -1, z: -20 }]));
    const problems = ((await (await fetch(`${base()}/api/v1/projects/${PROJECT}/problems`, { headers: { authorization: `Bearer ${TOKEN}` } })).json()) as { problems: Array<{ code: string; message: string }> }).problems;
    expect(problems.filter((p) => p.code === 'layer_base_misfits').map((p) => p.message)).toEqual([expect.stringContaining(`voxel world ${WORLD} became a layer stack with ${out.misfits.length} cell(s) changed by hand over spline(s) ${road}`)]);
    // A second time is refused.
    const again = await backend._test.voxelWorlds.layers.adopt(PROJECT, WORLD);
    expect(again.ok ? null : again.error.code).toBe('layers_exist');
  }, 120_000);

  it('moves the road on the spline layer: the ground comes back where it was, a hand edit over it stays', async () => {
    const grid = async (): Promise<VoxelStoreCandidate> => storeOf('grid-0', readVoxelWorldManifest(worldDir).regions);
    const baseStore = await storeOf('layers/0', readVoxelWorldManifest(worldDir).layers![0]!.files);
    /** Cells where the compiled grid differs from the base over the strip the road leaves (z [16, 30], clear of the lake's bank and the fog). */
    const leftStrip = (g: VoxelStoreCandidate): number => {
      let n = 0;
      for (let x = -30; x < 90; x++) for (let z = 16; z <= 30; z++) for (let y = -16; y < 16; y++) if (at(g, x, y, z) !== at(baseStore, x, y, z)) n++;
      return n;
    };
    expect(leftStrip(await grid())).toBeGreaterThan(0);
    // A cell of the road painted by hand: it lands in the Hand edits layer, over the spline layer.
    const hand = readVoxelWorldManifest(worldDir).layers!.find((l) => l.name === 'Hand edits')!.id;
    const painted = await post({ op: 'editVoxels', projectId: PROJECT, requestId: `req-${randomBytes(16).toString('hex')}`, args: { world: WORLD, command: { v: 8, grid: 0, kind: 'fill', min: [24, -1, 0], max: [24, -1, 0], mode: 'paint', voxel: { material: PAINT, role: VOXEL_ROLE.terrain, wetness: 0 } } } });
    expect(painted.status, JSON.stringify(painted.json)).toBe(200);
    expect((painted.json['layers'] as { layer: number }).layer).toBe(hand);
    expect(valueMaterial(at(await grid(), 24, -1, 0))).toBe(PAINT);
    expect(valueMaterial(at(await grid(), 0, -1, -10))).toBe(ROAD);

    // The road moved 8 m toward −z: one command; the spline layer compiles the boxes it leaves and takes.
    const moved = await cmd('setComponent', { entityId: road, component: 'spline', value: { points: [{ at: [-10, 0, -18] }, { at: [12, 0, -8] }, { at: [34, 0, 2] }], width: 6, voxels: ROAD_VOXELS } });
    expect(moved.status, JSON.stringify(moved.json)).toBe(200);
    await backend._test.voxelWorlds.layers.settled(PROJECT, WORLD);
    let g = await grid();
    // The ground is back where the road was: the compiled grid equals the base over the strip it left.
    expect(leftStrip(g)).toBe(0);
    expect(at(g, 0, -1, -10)).toBe(at(baseStore, 0, -1, -10));
    expect(valueMaterial(at(g, 24, -1, -16))).toBe(ROAD);
    // The hand edit stays as painted where the road left; the misfit kept in the base shows as the base holds it.
    expect(valueMaterial(at(g, 24, -1, 0))).toBe(PAINT);
    expect(at(g, -14, -1, -20)).toBe(at(baseStore, -14, -1, -20));
    // No record of what the road replaced is kept.
    expect(existsSync(join(worldDir, 'structures', `${road}.tlvo`))).toBe(false);

    // The move undone (the project's one undo): the road back over its old course.
    const undo = await post(commandEnvelope('undo', PROJECT, await revision(), {}, null));
    expect(undo.status, JSON.stringify(undo.json)).toBe(200);
    await backend._test.voxelWorlds.layers.settled(PROJECT, WORLD);
    g = await grid();
    expect(valueMaterial(at(g, 0, -1, -10))).toBe(ROAD);
    expect(leftStrip(g)).toBeGreaterThan(0);
    expect(at(g, 24, -1, -16)).toBe(at(baseStore, 24, -1, -16));
    expect(valueMaterial(at(g, 24, -1, 0))).toBe(PAINT);
  }, 120_000);
});
