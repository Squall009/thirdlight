/**
 * Player bounds over HTTP against a real backend with a world's region files
 * on disk: a barrier written from a 1-bit mask between two heights by one
 * `editVoxels` fill (edit command version 9), the mask an image of the game
 * folder or a polygon in metres; `queryVoxels` counts the barrier cells in a
 * box, the points read gives the mask back cell by cell, and one undo of the
 * project's line takes every cell back. In a layered world the same stroke
 * lands on the Hand edits layer and the compiled grid holds it.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestBackend, pngOf, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createWorldStore, SHAPE_FULL, VOXEL_ROLE, type VoxelRecord } from '@thirdlight/voxel';
import { readVoxelWorldManifest, writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandEnvelope, newRequestId } from '../../support/commands';

const ORIGIN = 'http://127.0.0.1:8561';
const TOKEN = 'barrier-token';
const PROJECT = 'bounds';
const WORLD_ID = '00112233445566778899aabbccddeeff';
const grid = chunkGrid(32);
const M = 0.5;
const BARRIER = { material: 9, role: VOXEL_ROLE.barrier, wetness: 0 };
type Json = Record<string, any>;

let root = '';
let backend: Backend;
let close: () => Promise<void>;
const projectDir = (): string => backend._test.service.projectDir(PROJECT)!;

const post = async (body: Json): Promise<{ status: number; json: Json }> => {
  const r = await fetch(`http://127.0.0.1:${backend.portAuthoring}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Json };
};
const voxel = (op: string, args: Json): Promise<{ status: number; json: Json }> => post({ op, projectId: PROJECT, requestId: newRequestId(), origin: { kind: 'mcp', clientId: 'vitest' }, args });
const stroke = (world: string, command: Json): Promise<{ status: number; json: Json }> => voxel('editVoxels', { world, command });
const query = (args: Json): Promise<{ status: number; json: Json }> => post({ op: 'queryVoxels', projectId: PROJECT, args });
const lineStep = async (op: 'undo' | 'redo'): Promise<{ status: number; json: Json }> => {
  const revision = (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
  return post(commandEnvelope(op, PROJECT, revision, {}, null));
};

/** Flat ground (material 3) under y 0 over x and z in [-8, 72). */
function flat(dir: string): void {
  const s = createWorldStore(grid);
  const r: VoxelRecord = { material: 3, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 };
  for (let x = -8; x < 72; x++) for (let z = -8; z < 72; z++) for (let y = -4; y < 0; y++) s.setVoxel(x, y, z, r);
  writeVoxelWorld(dir, { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s);
}

/** A deterministic 1-bit raster, `w` × `h` (top row first), about a fifth set. */
function raster(w: number, h: number): boolean[] {
  const out: boolean[] = [];
  let s = 99;
  for (let i = 0; i < w * h; i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    out.push((s >>> 16) % 5 === 0);
  }
  return out;
}

/** The barrier count a roles read answers over a box of cells (both corners inclusive). */
async function barriers(world: string, min: readonly number[], max: readonly number[]): Promise<number> {
  const r = await query({ world, roles: { min: min.map((c) => c * M), max: max.map((c) => (c + 1) * M) } });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  expect(r.json['roles'].min).toEqual(min);
  expect(r.json['roles'].max).toEqual(max);
  return (r.json['roles'].counts['barrier'] as number | undefined) ?? 0;
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-barrier-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8562', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
  backend = tb.backend;
  close = () => tb.teardown();
  expect(backend._test.service.createProject(PROJECT, 'Bounds').ok).toBe(true);
  flat(join(projectDir(), 'voxels', 'w'));
  flat(join(projectDir(), 'voxels', 'stack'));
}, 60_000);

afterAll(async () => {
  await close();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('a barrier from a mask over the command route', () => {
  it('writes an image mask between two heights as one stroke, counts it, reads it back cell by cell and undoes it in one step', async () => {
    const W = 48;
    const H = 40;
    const bits = raster(W, H);
    const set = bits.filter(Boolean).length;
    mkdirSync(join(projectDir(), 'maps'), { recursive: true });
    writeFileSync(join(projectDir(), 'maps', 'bounds.png'), pngOf({ width: W, height: H, samples: Float64Array.from(bits, (b) => (b ? 1 : 0)) }, 8));
    // Placed with its first pixel at column (4, 6), from y 0 to 5 (3 m).
    const min = [4, 0, 6];
    const max = [4 + W - 1, 5, 6 + H - 1];
    const fill = { v: 9, grid: 0, kind: 'fill', min, max, mode: 'place', voxel: BARRIER };
    // An image the wrong size is refused, naming both sizes; nothing is written.
    const wrong = await stroke('w', { ...fill, max: [max[0]! + 1, 5, max[2]!], mask: { image: 'maps/bounds.png' } });
    expect(wrong.status).toBe(400);
    expect(wrong.json['error']).toMatchObject({ code: 'invalid_args', path: '/args/command/mask/image' });
    expect(wrong.json['error'].message).toMatch(/48 × 40 pixels; the fill's box is 49 × 40 columns/);
    const missing = await stroke('w', { ...fill, mask: { image: 'maps/none.png' } });
    expect(missing.json['error']).toMatchObject({ code: 'invalid_args', path: '/args/command/mask/image' });

    const made = await stroke('w', { ...fill, mask: { image: 'maps/bounds.png' } });
    expect(made.status, JSON.stringify(made.json)).toBe(200);
    expect(made.json['cells']).toBe(set * 6);
    expect(await barriers('w', [0, -4, 0], [63, 15, 63])).toBe(set * 6);
    // Nothing else changed: the ground is all there.
    const counts = (await query({ world: 'w', roles: { min: [0, -2, 0], max: [32, 0, 32] } })).json['roles'].counts;
    expect(counts).toEqual({ terrain: 64 * 64 * 4 });
    // Cell by cell (a row of each image row's columns at y 2): the mask exactly.
    for (const j of [0, 17, H - 1]) {
      const points = Array.from({ length: W }, (_, i) => [(min[0]! + i + 0.5) * M, 2.5 * M, (min[2]! + j + 0.5) * M]);
      const r = await query({ world: 'w', points });
      const roles = (r.json['points'] as Array<{ cell: { roleName: string | null } | null }>).map((p) => p.cell?.roleName ?? 'air');
      expect(roles).toEqual(bits.slice(j * W, (j + 1) * W).map((b) => (b ? 'barrier' : 'air')));
    }
    // One undo of the project's line takes every cell back; a redo puts them back.
    expect((await lineStep('undo')).status).toBe(200);
    expect(await barriers('w', [0, -4, 0], [63, 15, 63])).toBe(0);
    expect((await lineStep('redo')).status).toBe(200);
    expect(await barriers('w', [0, -4, 0], [63, 15, 63])).toBe(set * 6);
  });

  it('writes a polygon in metres, and a stroke without a mask writes the whole box as before', async () => {
    // A triangle (0, 0) (16, 0) (0, 16) m from y 0 to 3: the columns whose centres' x + z lie under 16 m.
    const r = await stroke('w', { v: 9, grid: 0, kind: 'fill', min: [0, 8, 0], max: [40, 11, 40], mode: 'place', voxel: BARRIER, mask: { polygon: [0, 0, 16, 0, 0, 16] } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const columns = (31 * 32) / 2;
    expect(r.json['cells']).toBe(columns * 4);
    expect(await barriers('w', [0, 8, 0], [40, 11, 40])).toBe(columns * 4);
    const whole = await stroke('w', { v: 9, grid: 0, kind: 'fill', min: [50, 0, 50], max: [53, 1, 52], mode: 'place', voxel: BARRIER });
    expect(whole.json['cells']).toBe(4 * 2 * 3);
    // A roles read too large or empty is refused, naming why.
    expect((await query({ world: 'w', roles: { min: [0, 0, 0], max: [4096, 64, 4096] } })).json['error'].message).toMatch(/at most 16777216 cells/);
    expect((await query({ world: 'w', roles: { min: [0, 0, 0], max: [0.1, 1, 1] } })).json['error'].message).toMatch(/no cell's middle/);
  });

  it('lands on the Hand edits layer of a layered world, its compiled grid holding the barrier', async () => {
    const added = await voxel('addVoxelLayer', { world: 'stack', kind: 'height', name: 'Hills' });
    expect(added.status, JSON.stringify(added.json)).toBe(200);
    const hand = readVoxelWorldManifest(join(projectDir(), 'voxels', 'stack')).layers!.find((l) => l.kind === 'sculpt')!.id;
    const r = await stroke('stack', { v: 9, grid: 0, kind: 'fill', min: [0, 0, 0], max: [15, 3, 15], mode: 'place', voxel: BARRIER, mask: { polygon: [0, 0, 8, 0, 8, 4, 0, 4] } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json['layers']).toMatchObject({ layer: hand });
    expect(r.json['cells']).toBe(16 * 8 * 4);
    await backend._test.voxelWorlds.layers.settled(PROJECT, 'stack');
    expect(await barriers('stack', [0, 0, 0], [15, 3, 15])).toBe(16 * 8 * 4);
  });
});
