/**
 * A river an older spline writer wrote, in a project opened by a backend: a spline is rewritten only when its
 * definition changes, so its cells stay the older writer's until the person asks. Against a real backend over HTTP
 * with the project and its world on disk: the project's Problems name the river (`splines_need_rewriting`) and how to
 * write it again; `rewriteSplines {world}` writes it as today's writer does (equal, cell for cell, to the river written
 * fresh on the ground), withdraws the line, and is one step on the project's undo line (undo gives back every file of
 * the world folder as the older writer left it); a second rewrite changes nothing (`no_change`).
 *
 * The older writer is stood in for by today's writer over another definition of the same river (a bed half a metre
 * deeper): what matters to the backend is a record whose cells differ from what the writer writes for the spline now.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { sceneVoxelSplines, splineVoxelDefinition } from '@thirdlight/project-model';
import { chunkGrid, createWorldStore, emptyWorldRecord, encodeOverrides, rewriteInWorld, SPLINE_WRITER, valueOf, VOXEL_ROLE, type SplineVoxelDefinition, type VoxelRecord, type VoxelStoreCandidate } from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { RegionWorld, readVoxelWorldManifest, writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8531';
const TOKEN = 'rewrite-token';
const PROJECT = 'rivers';
const WORLD = 'vale';
const WORLD_ID = '3b4c5d6e7f8091a28374655647382910';
const ROCK = 1;
const WATER = 5;
const grid = chunkGrid(32);
const r0: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };

/** Flat ground at 0 m over x [-32, 32) m, z [-16, 16) m, with a low rise over x 4–12 m the river cuts through. */
function ground(): VoxelStoreCandidate {
  const s = createWorldStore(grid);
  flatGround(s as never, -64, 64, -32, 32, 12, 0);
  const rock: VoxelRecord = { material: ROCK, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 };
  for (let x = 8; x < 24; x++) for (let z = -32; z < 32; z++) for (let y = 0; y < 2; y++) s.setVoxel(x, y, z, rock);
  return s;
}

const dataRoot = (): string => join(root, 'data');
let root = '';
let backend: Backend;
let teardown: () => Promise<void>;
let worldDir = '';
let river = '';

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const query = async (op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => (await post({ op, projectId: PROJECT, args })).json;
const revision = async (): Promise<number> => (await query('queryProject'))['revision'] as number;
const cmd = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), args, null));
const rewrite = (): Promise<{ status: number; json: Record<string, unknown> }> => post({ op: 'rewriteSplines', projectId: PROJECT, requestId: `req-${randomBytes(16).toString('hex')}`, args: { world: WORLD } });
const problems = async (): Promise<Array<{ code: string; message: string }>> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/problems`, { headers: { authorization: `Bearer ${TOKEN}` } });
  return ((await r.json()) as { problems: Array<{ code: string; message: string }> }).problems.filter((p) => p.code === 'splines_need_rewriting');
};

async function start(): Promise<void> {
  const tb = await createTestBackend({ dataRoot: dataRoot(), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8532', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }], exportRoot: join(root, 'exports'), engineRoot: REPO });
  backend = tb.backend;
  teardown = tb.teardown;
}

/** Every file of the world folder (but the manifest, whose revision moves) by path and hash, and the manifest's regions. */
function folderState(): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name !== 'world.json') out[relative(worldDir, p)] = createHash('sha256').update(readFileSync(p)).digest('hex');
    }
  };
  walk(worldDir);
  out['world.json:regions'] = JSON.stringify(readVoxelWorldManifest(worldDir).regions);
  return out;
}

async function onDisk(): Promise<VoxelStoreCandidate> {
  const m = readVoxelWorldManifest(worldDir);
  const { world } = await RegionWorld.open(join(worldDir, 'grid-0'), { grid, worldId: hexToBytes(WORLD_ID), layout: 'stacked', footprint: 512, gridId: 0 }, m.regions);
  return world.store;
}

/** Cells where two stores differ over the test's ground. */
function differences(a: VoxelStoreCandidate, b: VoxelStoreCandidate): number {
  let n = 0;
  for (let x = -64; x < 64; x++) for (let z = -32; z < 32; z++) for (let y = -16; y < 16; y++) if (valueOf(a.voxelAt(x, y, z, r0)) !== valueOf(b.voxelAt(x, y, z, r0))) n++;
  return n;
}

/** The ground with `def` written by today's writer, and its record. */
function written(def: SplineVoxelDefinition): { store: VoxelStoreCandidate; record: Uint8Array } {
  const s = ground();
  const r = rewriteInWorld(SPLINE_WRITER, s, emptyWorldRecord(grid), def);
  return { store: s, record: encodeOverrides(r.record) };
}

let today: SplineVoxelDefinition;
let older: VoxelStoreCandidate;

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-splines-rewrite-'));
  await start();
  expect(backend._test.service.createProject(PROJECT, 'Rivers').ok).toBe(true);
  worldDir = join(backend._test.service.projectDir(PROJECT)!, 'voxels', WORLD);
  writeVoxelWorld(worldDir, { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, ground() as never);
  expect((await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Vale', components: { voxelWorld: { world: WORLD } } })).status).toBe(200);
  const made = await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'River', transform: { position: [0, 0, 0] }, components: { spline: { points: [{ at: [-20, 0, 2] }, { at: [0, 0, -3] }, { at: [20, 0, 2] }], width: 3, voxels: { kind: 'river', material: WATER, bed: { material: ROCK, depth: 1 } } } } });
  expect(made.status, JSON.stringify(made.json)).toBe(200);
  river = made.json['createdId'] as string;
  const entity = (await query('queryEntity', { entityId: river }))['entity'];
  const [sp] = sceneVoxelSplines([{ entities: [{ id: 'world', components: { voxelWorld: { world: WORLD } } }, entity] }]);
  today = splineVoxelDefinition(sp!, [])!;
  await teardown();
  // The project as an older writer left it: the world holds the river written over another definition, and its record.
  const old = written({ ...today, depth: today.depth + 0.5 });
  older = old.store;
  rmSync(worldDir, { recursive: true, force: true });
  writeVoxelWorld(worldDir, { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, old.store as never);
  mkdirSync(join(worldDir, 'structures'), { recursive: true });
  writeFileSync(join(worldDir, 'structures', `${river}.tlvo`), old.record);
  await start();
}, 120_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('a river an older spline writer wrote, in a project opened again', () => {
  it('is named in the Problems, written again by rewriteSplines as the writer writes it fresh, in one undo step', async () => {
    expect(differences(await onDisk(), written(today).store), 'the world holds the older cells').toBeGreaterThan(0);
    // The check runs when the project loads (the Problems query loads it) and answers after reading the world.
    await vi.waitFor(async () => expect((await problems()).map((p) => p.message)).toEqual([expect.stringContaining(`spline ${river} holds voxels in world ${WORLD}`)]), { timeout: 60_000, interval: 200 });
    expect(differences(await onDisk(), older)).toBe(0);
    const before = folderState();
    const r = await rewrite();
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect((r.json['splines'] as Array<{ entityId: string; cells: number }>).map((s) => s.entityId)).toEqual([river]);
    expect(differences(await onDisk(), written(today).store), "today's writer's cells, as written fresh").toBe(0);
    expect(await problems(), 'the line withdrawn').toEqual([]);
    const again = await rewrite();
    expect(again.json['error'], 'nothing left to rewrite').toMatchObject({ code: 'no_change' });
    // One step on the project's line: the undo gives back the world as the older writer left it.
    const undone = await post(commandEnvelope('undo', PROJECT, await revision(), {}, null));
    expect(undone.status, JSON.stringify(undone.json)).toBe(200);
    expect(folderState()).toEqual(before);
    expect(differences(await onDisk(), older)).toBe(0);
  }, 120_000);
});
