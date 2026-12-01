/**
 * The water table's preview in the editor (W3b), over HTTP against a real backend: a stroke made with the preview on
 * fills the ground it opened under the world's water table with the table's liquid, in the stroke's own undo step; a
 * stroke made without it leaves what it opened dry.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createWorldStore } from '@thirdlight/voxel';
import { writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8571';
const TOKEN = 'table-token';
const PROJECT = 'table';
const WORLD = 'dig';
const WORLD_ID = '4b5c6d7e8f90a1b2c3d4e5f6a7b8c9d0';
const WATER = 5;
const ROCK = 1;
const WATER_MATERIAL = { materialId: 'mat-water', name: 'Water', shader: 'standard', params: { color: '#2a5fc0' }, textures: {}, voxel: { id: WATER, use: 'liquid' } };
const ROCK_MATERIAL = { materialId: 'mat-rock', name: 'Rock', shader: 'standard', params: {}, textures: {}, voxel: { id: ROCK, use: 'terrain' } };

let backend: Backend;
let teardown: () => Promise<void>;
let root = '';

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const rid = (): string => `req-${randomBytes(16).toString('hex')}`;
const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
const cmd = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), args, null));
const stroke = async (command: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post({ op: 'editVoxels', projectId: PROJECT, requestId: rid(), args: { world: WORLD, command } });
const lineStep = async (op: 'undo' | 'redo'): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), {}, null));

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-table-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8572', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }], exportRoot: join(root, 'exports'), engineRoot: REPO });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Table').ok).toBe(true);
  const s = createWorldStore(chunkGrid(32));
  flatGround(s, -40, 40, -40, 40, 8, 0);
  writeVoxelWorld(join(backend._test.service.projectDir(PROJECT)!, 'voxels', WORLD), { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s);
  for (const m of [ROCK_MATERIAL, WATER_MATERIAL]) expect((await cmd('setMaterial', { material: m })).status).toBe(200);
  // The table at -3 m: rows -7 and under lie below it (row -6 is the first dry row).
  const made = await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Ground', components: { voxelWorld: { world: WORLD, waterTable: { level: -3, material: WATER } } } });
  expect(made.status, JSON.stringify(made.json)).toBe(200);
}, 120_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe("the water table's preview", () => {
  it("a stroke made with the water table's preview fills the ground it opened under the table, in its own step; one made without leaves it dry", async () => {
    // A shaft 2 × 2 dug through the ground (rows -8 … -1).
    const shaft = { v: 5, grid: 0, kind: 'fill', min: [24, -8, 24], max: [25, -1, 25], mode: 'dig' } as const;
    const dry = await stroke(shaft);
    expect(dry.status, JSON.stringify(dry.json)).toBe(200);
    expect(dry.json['cells']).toBe(32);
    expect(dry.json['water']).toBeUndefined();
    expect((await lineStep('undo')).status).toBe(200);
    const wet = await stroke({ ...shaft, waterTable: true });
    expect(wet.status, JSON.stringify(wet.json)).toBe(200);
    // The 32 dug and the 8 under the table (rows -8 and -7, full) filled with the table's liquid, the liquid part fed.
    expect(wet.json['cells']).toBe(40);
    const water = wet.json['water'] as { box: Record<string, number>; parts: number };
    expect(water.box).toEqual({ minX: 24, minY: -8, minZ: 24, maxX: 25, maxY: -7, maxZ: 25 });
    expect(water.parts).toBeGreaterThan(0);
    // One step: an undo takes the water and the shaft back together.
    expect((await lineStep('undo')).status).toBe(200);
    const again = await stroke({ ...shaft, waterTable: true });
    expect(again.json['cells']).toBe(40);
    expect((await lineStep('undo')).status).toBe(200);
  });
});
