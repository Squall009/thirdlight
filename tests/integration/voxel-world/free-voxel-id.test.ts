/**
 * A new voxel material's id never takes one the project's worlds' cells hold
 * with no record naming it (a deleted material's, a bench's water), against
 * a real backend over HTTP with a world on disk: the backend answers the ids
 * the cells hold (the editor's free id reads it), and a model's first stamp
 * materials, the ids the backend hands out itself, skip them. Those come
 * from the top of the id range down, out of the low ranges a project numbers
 * its own materials in.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { freeVoxelId } from '@thirdlight/project-model';
import { chunkGrid, createWorldStore, VOXEL_ROLE } from '@thirdlight/voxel';
import { writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rockGlb } from '../../../tools/voxel-bench/prop-stamp-models';
import { putVoxel } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope } from '../../support/commands';

const ORIGIN = 'http://127.0.0.1:8541';
const TOKEN = 'free-id-token';
const PROJECT = 'freeid';
const WORLD = 'pond';
const WORLD_ID = '0a1b2c3d4e5f60718293a4b5c6d7e8f9';
/** The ground's three layers and the pond's water: ids no material of the project names. */
const GROUND = [1, 2, 3];
const WATER = 5;
/** An unrecorded id at the top of the range (a cell left by a deleted stamp material). */
const TOP = 4095;

let root = '';
let backend: Backend;
let teardown: () => Promise<void>;

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const auth = { authorization: `Bearer ${TOKEN}` };
const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const query = async (op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => (await post({ op, projectId: PROJECT, args })).json;
const revision = async (): Promise<number> => (await query('queryProject'))['revision'] as number;
const cmd = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), args, null));
const materials = (): Array<{ materialId: string; voxel?: { id: number } }> => {
  const r = backend._test.service.readCapturedV3(PROJECT);
  if (!r.ok) throw new Error(r.error.code);
  return ((r.read.content as { materials?: Array<{ materialId: string; voxel?: { id: number } }> }).materials ?? []);
};
const heldIds = async (): Promise<number[]> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/voxel-ids`, { headers: auth });
  expect(r.status).toBe(200);
  return ((await r.json()) as { ids: number[] }).ids;
};

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-free-voxel-id-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8542', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Free id').ok).toBe(true);
  const dir = backend._test.service.projectDir(PROJECT)!;
  // Ground of three unrecorded ids in layers, a pond of unrecorded water sunk into it across a chunk border.
  const s = createWorldStore(chunkGrid(32));
  for (let x = -40; x < 40; x++) for (let z = -40; z < 40; z++) for (let y = -3; y < 0; y++) putVoxel(s, x, y, z, GROUND[y + 3]!, VOXEL_ROLE.terrain);
  for (let x = -4; x < 4; x++) for (let z = -4; z < 4; z++) putVoxel(s, x, -1, z, WATER, VOXEL_ROLE.liquid);
  putVoxel(s, 30, -1, 30, TOP, VOXEL_ROLE.terrain);
  writeVoxelWorld(join(dir, 'voxels', WORLD), { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s);
  expect((await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Pond', components: { voxelWorld: { world: WORLD } } })).status).toBe(200);
  mkdirSync(join(dir, 'assets', 'props'), { recursive: true });
  writeFileSync(join(dir, 'assets', 'props', 'rock.glb'), rockGlb([-1, 0, -1], [1, 2, 1], false, { min: [-1, 0, -1], max: [1, 2, 1] }));
  expect((await cmd('importAssets', { folder: 'assets/props' })).status).toBe(200);
  await (backend._test as unknown as { modelBricks: { idle(): Promise<void> } }).modelBricks.idle();
}, 120_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('a free voxel id over a world holding unrecorded ids', () => {
  it('answers the ids the cells hold, and the free id read with them skips every one', async () => {
    expect(materials().some((m) => m.voxel !== undefined)).toBe(false);
    const held = await heldIds();
    expect(held).toEqual([...GROUND, WATER, TOP]);
    // Without the cells' ids the first free id would be the ground's own.
    expect(freeVoxelId(materials())).toBe(GROUND[0]);
    expect(freeVoxelId(materials(), new Set(held))).toBe(4);
    expect(freeVoxelId(materials(), new Set(held), 'top')).toBe(TOP - 1);
  });

  it('gives a model\'s first stamp materials ids no cell holds, from the top of the range down', async () => {
    const assets = (await query('queryAssets', { limit: 50, offset: 0 }))['assets'] as Array<{ assetId: string; kind: string }>;
    const rock = assets.find((a) => a.kind === 'model')!.assetId;
    const made = await cmd('createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Rock', static: true, transform: { position: [8, 0, 8] }, model: { asset: { assetId: rock } } });
    expect(made.status, JSON.stringify(made.json).slice(0, 400)).toBe(200);
    const ids = materials().flatMap((m) => (m.voxel !== undefined ? [m.voxel.id] : [])).sort((a, b) => a - b);
    expect(ids).toEqual([TOP - 2, TOP - 1]);
    // The stamp's own cells now hold its ids too; a record names them, so nothing else is held new.
    expect(await heldIds()).toEqual([...GROUND, WATER, TOP]);
  });
});
