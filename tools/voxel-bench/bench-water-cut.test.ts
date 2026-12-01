/**
 * A picture run cut midway leaves the bench water in the world (its undo never ran); the next run takes it out first
 * and builds on the world as generated. Against a real backend over HTTP and a world on disk holding the 8 km world's
 * generated chunks round the lake's bowl and the lava trench: the bench water placed and left (the cut), placed again
 * (every step written: none found "there already"), left again, then taken out alone; each time the ground the digs
 * took reads back cell for cell as the generator writes it, the lake's object and the lava's material gone.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createDenseChunk, createWorldStore, valueMaterial, valueRole, valueShape, valueWetness } from '@thirdlight/voxel';
import { FarWorldSource, writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandEnvelope } from '../../tests/support/commands';
import { BENCH_LAVA_MATERIAL, BENCH_WATER_ID, benchWaterGround, placeBenchWater, takeOutBenchWater, type BenchWaterApi } from './bench-water';
import { farWorldChunks } from './far-world';

const ORIGIN = 'http://127.0.0.1:8541';
const TOKEN = 'bench-water-cut-token';
const PROJECT = 'benchwatercut';
const WORLD = 'far';
const grid = chunkGrid(32);
const WATER = Object.freeze({ materialId: 'bench-water-cut-water', name: 'Water', shader: 'standard', params: { color: '#2a5fc0' }, textures: {}, voxel: { id: BENCH_WATER_ID, use: 'liquid' } });
const PARTS = ['lake', 'lava'] as const;

let root = '';
let backend: Backend;
let teardown: () => Promise<void>;
let worldDir = '';
const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const post = async (body: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (await r.json()) as Record<string, unknown>;
};
const query = (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => post({ op, projectId: PROJECT, args });
const revision = async (): Promise<number> => (await query('queryProject', {}))['revision'] as number;
const raw = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => post(commandEnvelope(op, PROJECT, op === 'editVoxels' ? undefined : await revision(), args, 'bench-water-cut'));
const api: BenchWaterApi = {
  raw,
  query,
  command: async (op, args) => {
    const r = await raw(op, args);
    if (r['ok'] !== true) throw new Error(`${op}: ${JSON.stringify(r).slice(0, 300)}`);
    return r;
  },
};
const quiet = (): void => undefined;

/** Cells of the dug ground whose value on disk is not the generated one. */
function groundDiffers(): number {
  const src = new FarWorldSource(worldDir, [], false);
  let n = 0;
  const held = new Map<string, ReturnType<FarWorldSource['chunk']>>();
  for (const p of benchWaterGround()) {
    for (let i = 0; i < p.cells.length; i += 3) {
      const [x, y, z] = [p.cells[i]!, p.cells[i + 1]!, p.cells[i + 2]!];
      const k = `${x >> 5},${y >> 5},${z >> 5}`;
      if (!held.has(k)) held.set(k, src.chunk(x >> 5, y >> 5, z >> 5));
      const c = held.get(k)!;
      const at = (((x & 31) << 5 | (z & 31)) << 5) | (y & 31);
      const v = c === null ? { material: 0, role: 0, shape: 0, wetness: 0 } : typeof c === 'number' ? { material: valueMaterial(c), role: valueRole(c), shape: valueShape(c), wetness: valueWetness(c) } : { material: c.material[at]!, role: c.role[at]!, shape: c.shape[at]!, wetness: c.wetness[at]! };
      if (v.material !== p.voxel.material || v.role !== p.voxel.role || v.shape !== p.voxel.shape || v.wetness !== p.voxel.wetness) n++;
    }
  }
  return n;
}

const names = async (): Promise<string[]> => (((await query('queryEntities', { limit: 500 }))['entities'] ?? []) as Array<{ name?: string }>).map((e) => e.name ?? '');
/** Whether the bench lava's material is in the project (a delete of it is refused when it is not). */
const hasLava = async (): Promise<boolean> => (await raw('deleteMaterial', { materialId: BENCH_LAVA_MATERIAL.materialId }))['ok'] === true;

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-bench-water-cut-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8542', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Bench water cut').ok).toBe(true);
  worldDir = join(backend._test.service.projectDir(PROJECT)!, 'voxels', WORLD);
  // The generated world round the bowl (chunks x 9 … 12) and the trench (x 3 … 4), z −1 … 0, y −2 … 1.
  const chunks: Array<[number, number, number]> = [];
  for (let cx = 3; cx <= 12; cx++) for (let cy = -2; cy <= 1; cy++) for (let cz = -1; cz <= 0; cz++) chunks.push([cx, cy, cz]);
  const s = createWorldStore(grid);
  for (const [k, cells] of farWorldChunks(chunks)) {
    const [cx, cy, cz] = k.split(',').map(Number) as [number, number, number];
    if (typeof cells !== 'number') s.importChunk(cx, cy, cz, cells);
    else {
      const d = createDenseChunk(grid);
      d.material.fill(valueMaterial(cells));
      d.role.fill(valueRole(cells));
      d.shape.fill(valueShape(cells));
      d.wetness.fill(valueWetness(cells));
      s.importChunk(cx, cy, cz, d);
    }
  }
  writeVoxelWorld(worldDir, { worldId: '6b1d0e2f3a4c5d6e7f8091a2b3c4d5e6', edge: 32, layout: 'stacked', footprint: 512 }, s);
  expect((await api.command('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Far', components: { voxelWorld: { world: WORLD } } }))).toBeTruthy();
  await api.command('setMaterial', { material: WATER });
}, 120_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('the bench water after a cut run', () => {
  it('is taken out at the next run\'s start and by hand, the ground set back to the world as generated', async () => {
    const dug = benchWaterGround().reduce((n, p) => n + p.cells.length / 3, 0);
    expect(dug).toBeGreaterThan(5000);
    expect(groundDiffers(), 'the world as generated before any run').toBe(0);

    // A run cut midway: placed, never undone.
    await placeBenchWater(api, WORLD, PARTS, quiet);
    expect(groundDiffers(), 'the cut run left the bowl and the trench dug').toBeGreaterThan(5000);
    expect(await names()).toContain('Bench lake');

    // The next run: what the cut one left is taken out first, so every step is written again (none "there already").
    const again = await placeBenchWater(api, WORLD, PARTS, quiet);
    for (const step of ['lake bowl', 'lake body', 'lava trench', 'lava fill']) expect(typeof again.facts[`${step} written`], step).toBe('object');
    expect((again.facts['lake bowl written'] as { cells: number }).cells).toBeGreaterThan(5000);
    expect((await names()).filter((n) => n === 'Bench lake')).toHaveLength(1);

    // Cut again, then taken out by hand: every dug cell back as generated, the object and the lava's material gone.
    const took = await takeOutBenchWater(api, WORLD, quiet);
    expect(took).toMatchObject({ objects: 1, sea: false, lava: true });
    expect(took.cells).toBeGreaterThan(5000);
    expect(groundDiffers(), 'every dug cell as generated').toBe(0);
    expect(await names()).not.toContain('Bench lake');
    expect(await hasLava()).toBe(false);

    // Nothing left: a take-out finds nothing.
    expect(await takeOutBenchWater(api, WORLD, quiet)).toEqual({ objects: 0, sea: false, cells: 0, lava: false });
  }, 180_000);
});
