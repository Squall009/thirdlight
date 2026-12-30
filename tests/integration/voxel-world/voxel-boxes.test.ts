/**
 * Finished blocks written over a world from one file (`importVoxels`), against a real backend over HTTP: the cells
 * read back are the ones the boxes say, whatever region files and chunks they cross, later boxes over earlier ones,
 * partial shapes and air among them, and cells no box holds are untouched. One undo gives every file's bytes back and
 * one redo the import's. A layered world takes the same boxes into its Hand edits layer and compiles to the same
 * cells. A file that is not one, a box that is none, a material the project lacks and a file that changes nothing are
 * refused with the world as it was.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, VOXEL_ROLE, type VoxelRecord } from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { encodeVoxelBoxes, readVoxelWorldManifest, RegionWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandEnvelope } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8573';
const TOKEN = 'boxes-token';
const PROJECT = 'boxes';
const grid = chunkGrid(32);
const [LOAM, BRICK, FELT] = [3, 20, 22];

let backend: Backend;
let teardown: () => Promise<void>;
let root = '';
let projectDir = '';
let gameDir = '';

const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`http://127.0.0.1:${backend.portAuthoring}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
const cmd = async (op: string, args: Record<string, unknown>) => post(commandEnvelope(op, PROJECT, await revision(), args, null));
const voxel = (op: string, args: Record<string, unknown>) => post({ op, projectId: PROJECT, requestId: `req-${randomBytes(16).toString('hex')}`, args });
const fault = (r: { json: Record<string, unknown> }) => r.json['error'] as { code: string; message: string; path?: string };
const worldDir = (world: string): string => join(projectDir, 'voxels', world);

type Box = Parameters<typeof encodeVoxelBoxes>[0][number];
/** Across the corner where four region tiles and two stacks meet, and one far off by itself. */
const BOXES: Box[] = [
  { min: [-40, -3, -40], max: [39, 70, 39], material: BRICK, role: VOXEL_ROLE.wall },
  { min: [-38, 0, -38], max: [37, 68, 37], material: 0 },
  { min: [-38, 30, -38], max: [37, 30, 37], material: BRICK, role: VOXEL_ROLE.floor },
  { min: [5, 31, 5], max: [5, 31, 5], material: FELT, role: VOXEL_ROLE.wall, shape: 6 },
  { min: [-2, 1, -40], max: [1, 5, -39], material: 0 },
  { min: [-60, 9, 0], max: [-55, 9, 3], material: LOAM, role: VOXEL_ROLE.terrain, shape: 7, wetness: 4 },
  { min: [900, 100, -700], max: [900, 100, -700], material: FELT, role: VOXEL_ROLE.roof },
];
type Cell = readonly [number, number, number, number];
const GROUND = 10;
/** What a cell holds after the boxes: the last that holds it, else the flat ground there was. */
function expected(x: number, y: number, z: number): Cell {
  for (const b of [...BOXES].reverse()) if ([x, y, z].every((v, i) => v >= b.min[i]! && v <= b.max[i]!)) return b.material === 0 ? [0, 0, 0, 0] : [b.material, b.role!, b.shape ?? 15, b.wetness ?? 0];
  const ground = x >= -96 && x < 96 && z >= -96 && z < 96 && y < GROUND && y >= -64;
  return ground ? [LOAM, VOXEL_ROLE.terrain, 15, 0] : [0, 0, 0, 0];
}
/** The cells of a world that are not what the boxes say (each named), over every box's surroundings. */
async function wrong(world: string): Promise<string[]> {
  await backend._test.voxelWorlds.layers.settled(PROJECT, world);
  const m = readVoxelWorldManifest(worldDir(world));
  const w = (await RegionWorld.open(join(worldDir(world), 'grid-0'), { grid, worldId: hexToBytes(m.worldId), layout: m.layout, footprint: m.footprint }, m.regions)).world;
  const rec: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  const out: string[] = [];
  const look = (x: number, y: number, z: number): void => {
    w.store.voxelAt(x, y, z, rec);
    const [is, should] = [[rec.material, rec.role, rec.shape, rec.wetness].join(), expected(x, y, z).join()];
    if (is !== should && out.length < 5) out.push(`${x},${y},${z}: ${is}, not ${should}`);
  };
  for (let x = -62; x <= 42; x++) for (let z = -42; z <= 42; z++) for (let y = -5; y <= 72; y++) look(x, y, z);
  for (let x = 898; x <= 902; x++) for (let z = -702; z <= -698; z++) for (let y = 98; y <= 102; y++) look(x, y, z);
  return out;
}
const write = (name: string, bytes: Uint8Array): string => {
  mkdirSync(join(gameDir, 'maps'), { recursive: true });
  writeFileSync(join(gameDir, 'maps', name), bytes);
  return `maps/${name}`;
};
const files = (dir: string): Record<string, string> => Object.fromEntries(readdirSync(dir).sort().map((n) => [n, readFileSync(join(dir, n)).toString('base64')]));
const flat = { kind: 'flat', height: GROUND / 2, material: LOAM, min: [-48, -48], max: [48, 48] };

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-boxes-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8574', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }], exportRoot: join(root, 'exports'), engineRoot: REPO });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Boxes').ok).toBe(true);
  projectDir = backend._test.service.projectDir(PROJECT)!;
  gameDir = backend._test.service.gameDir(PROJECT)!;
  for (const [materialId, id, use] of [['loam', LOAM, 'terrain'], ['brick', BRICK, 'construction'], ['felt', FELT, 'construction']] as const) {
    const r = await cmd('setMaterial', { material: { materialId, name: materialId, shader: 'standard', params: {}, textures: {}, voxel: { id, use } } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  }
  write('level.boxes', encodeVoxelBoxes(BOXES));
}, 60_000);
afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('finished blocks imported from a file', () => {
  it('writes every box over the world, the last one winning; one undo and one redo give the bytes back', async () => {
    expect((await voxel('createVoxelWorld', { world: 'town', start: flat })).status).toBe(200);
    const grid0 = join(worldDir('town'), 'grid-0');
    const before = files(grid0);
    const r = await voxel('importVoxels', { world: 'town', file: 'maps/level.boxes' });
    expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
    expect(r.json).toMatchObject({ imported: { boxes: BOXES.length }, before: 0, revision: 1, box: { minX: -60, minY: -3, minZ: -700, maxX: 900, maxY: 100, maxZ: 39 } });
    expect(await wrong('town')).toEqual([]);
    const after = files(grid0);
    expect(after).not.toEqual(before);

    const again = await voxel('importVoxels', { world: 'town', file: 'maps/level.boxes' });
    expect(fault(again).code).toBe('no_change');
    expect(files(grid0)).toEqual(after);

    expect((await cmd('undo', {})).status).toBe(200);
    expect(files(grid0)).toEqual(before);
    expect((await cmd('redo', {})).status).toBe(200);
    expect(files(grid0)).toEqual(after);
  }, 120_000);

  it('a layered world takes them into its Hand edits layer and compiles to the same cells; undo empties the layer', async () => {
    expect((await voxel('createVoxelWorld', { world: 'stack', start: flat })).status).toBe(200);
    expect((await voxel('addVoxelLayer', { world: 'stack', kind: 'height' })).status).toBe(200);
    // Dug and built by hand before: the boxes go over both.
    expect((await voxel('editVoxels', { world: 'stack', command: { v: 8, grid: 0, kind: 'dig', cells: [-40, 5, -40] } })).status).toBe(200);
    expect((await voxel('editVoxels', { world: 'stack', command: { v: 8, grid: 0, kind: 'set', cells: [0, 20, 0], voxel: { material: FELT, role: VOXEL_ROLE.wall, shape: 15, wetness: 0 } } })).status).toBe(200);
    const r = await voxel('importVoxels', { world: 'stack', file: 'maps/level.boxes' });
    expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
    const hand = readVoxelWorldManifest(worldDir('stack')).layers!.find((l) => l.kind === 'sculpt')!;
    expect(r.json['layers']).toMatchObject({ layer: hand.id });
    expect(await wrong('stack')).toEqual([]);
    expect((await cmd('undo', {})).status).toBe(200);
    await backend._test.voxelWorlds.layers.settled(PROJECT, 'stack');
    expect((await wrong('stack')).length).toBeGreaterThan(0);
    const ground = readVoxelWorldManifest(worldDir('stack')).layers!.find((l) => l.kind === 'height')!;
    expect(fault(await voxel('importVoxels', { world: 'stack', layer: ground.id, file: 'maps/level.boxes' })).code).toBe('layer_wrong_kind');
  }, 120_000);

  it('refuses what is no file of boxes, naming why, and leaves the world as it was', async () => {
    expect((await voxel('createVoxelWorld', { world: 'plot', start: flat })).status).toBe(200);
    const before = files(join(worldDir('plot'), 'grid-0'));
    const good = encodeVoxelBoxes(BOXES);
    const upside = encodeVoxelBoxes([{ min: [0, 5, 0], max: [0, 4, 0], material: BRICK, role: VOXEL_ROLE.wall }]);
    const cases: Array<[string, Uint8Array, string, RegExp]> = [
      ['text.boxes', new TextEncoder().encode('a list of boxes, in words'), 'boxes_unreadable', /begins with TLVOXELBOXES/],
      ['short.boxes', good.subarray(0, good.length - 20), 'boxes_unreadable', /counts 7 boxes/],
      ['upside.boxes', upside, 'boxes_unreadable', /box 0 has a highest cell under its lowest/],
      ['shape.boxes', encodeVoxelBoxes([{ min: [0, 0, 0], max: [0, 0, 0], material: BRICK, role: VOXEL_ROLE.wall, shape: 0 }]), 'boxes_unreadable', /shape 0/],
      ['strange.boxes', encodeVoxelBoxes([...BOXES, { min: [0, 0, 0], max: [0, 0, 0], material: 77, role: VOXEL_ROLE.wall }]), 'material_not_found', /voxel id 77/],
      ['none.boxes', encodeVoxelBoxes([]), 'no_change', /holds no box/],
    ];
    for (const [name, bytes, code, why] of cases) {
      const e = fault(await voxel('importVoxels', { world: 'plot', file: write(name, bytes) }));
      expect([name, e.code]).toEqual([name, code]);
      expect(e.message).toMatch(why);
    }
    expect(fault(await voxel('importVoxels', { world: 'plot', file: '../level.boxes' })).code).toBe('invalid_request');
    expect(fault(await voxel('importVoxels', { world: 'plot', file: 'maps/absent.boxes' })).code).toBe('boxes_unreadable');
    expect(files(join(worldDir('plot'), 'grid-0'))).toEqual(before);
    expect(readVoxelWorldManifest(worldDir('plot')).revision).toBe(0);
  }, 60_000);
});
