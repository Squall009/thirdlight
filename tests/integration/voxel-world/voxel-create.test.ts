/**
 * `createVoxelWorld` against a real backend over HTTP, with the files on
 * disk: an empty world and flat ground made on the command route, their
 * manifest (format 3, the engine's storage) and region files read back
 * (the route's tags the create's), the cells under the flat ground holding
 * the terrain material up to the height and air above and around it
 * (worked out here from the rectangle, not by the writer), its whole chunks
 * stored uniform, its far cache built after it; one undo step on the
 * project's line (a stroke on the world undone first, the create's undo
 * removing the folder, its redo writing the same hashes); a name taken, a
 * bad name, a non-terrain or unknown material and a resent request; and a
 * 4 × 4 km flat start's files and bytes (recorded, not asserted).
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, recordValue, SHAPE_FULL, valueOf, VOXEL_ROLE, type VoxelRecord } from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { RegionWorld, readVoxelWorldManifest } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandEnvelope, newRequestId } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8541';
const TOKEN = 'create-token';
const ADMIN = 'create-admin-token';
const PROJECT = 'lands';
const GROUND = 6;
const STONE = 8;
const grid = chunkGrid(32);
const M = 0.5;

let backend: Backend;
let teardown: () => Promise<void>;
let root = '';
let voxelsDir = '';

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const get = async (path: string): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/voxels/${path}`, { headers: { authorization: `Bearer ${TOKEN}` } });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
const cmd = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), args, null));
const create = (world: string, start?: Record<string, unknown>, requestId = newRequestId()): Promise<{ status: number; json: Record<string, unknown> }> =>
  post({ op: 'createVoxelWorld', projectId: PROJECT, requestId, origin: { kind: 'mcp', clientId: 'vitest' }, args: { world, ...(start !== undefined ? { start } : {}) } });
const lineStep = async (op: 'undo' | 'redo'): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), {}, null));
const code = (r: { json: Record<string, unknown> }): string | undefined => (r.json['error'] as { code?: string } | undefined)?.code;
const depth = async (): Promise<unknown> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['history'];

/** Every file of a world folder by path and hash. */
function hashes(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[relative(dir, p)] = createHash('sha256').update(readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

/** The world grid as the files hold it, opened whole. */
async function opened(world: string): Promise<RegionWorld> {
  const dir = join(voxelsDir, world);
  const m = readVoxelWorldManifest(dir);
  return (await RegionWorld.open(join(dir, 'grid-0'), { grid, worldId: hexToBytes(m.worldId), layout: m.layout, footprint: m.footprint }, m.regions)).world;
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-create-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8542', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }, { token: ADMIN, scope: 'admin' }], exportRoot: join(root, 'exports'), engineRoot: REPO });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Lands').ok).toBe(true);
  voxelsDir = join(backend._test.service.projectDir(PROJECT)!, 'voxels');
  for (const [materialId, id, use] of [['turf', GROUND, 'terrain'], ['stone-wall', STONE, 'construction']] as const) {
    const r = await cmd('setMaterial', { material: { materialId, name: materialId, shader: 'standard', params: {}, textures: {}, voxel: { id, use } } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  }
}, 60_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('createVoxelWorld', () => {
  it('an empty world: a manifest of format 3 in the engine storage at revision 0, no region; served by the route', async () => {
    const r = await create('blank');
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json).toMatchObject({ ok: true, op: 'createVoxelWorld', world: 'blank', revision: 0, files: [], cells: 0 });
    const m = readVoxelWorldManifest(join(voxelsDir, 'blank'));
    expect(m).toMatchObject({ format: 3, edge: 32, layout: 'stacked', footprint: 512, regions: [], grids: [], revision: 0 });
    expect(m.worldId).toMatch(/^[0-9a-f]{32}$/);
    const info = await get('blank');
    expect(info.status).toBe(200);
    expect(info.json['files']).toEqual([]);
  });

  /** Flat ground 3 m high over x -40 … 40.5 m, z -24 … 30 m: its edges cut chunks on every side. */
  const FLAT = { kind: 'flat', height: 3, material: GROUND, min: [-40, -24], max: [40.5, 30] };
  const lo = [-80, -48];
  const hi = [81, 60];
  const TOP = 6;
  /** The surface lies in chunk 0; the ground reaches through it and the two chunks below. */
  const BOTTOM = -64;
  let wrote: Record<string, string> = {};

  it('flat ground: its region files read back, every cell under it holds the material up to the height, air above and beside it; whole chunks uniform; far cache built', async () => {
    const r = await create('plain', FLAT);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const files = r.json['files'] as Array<{ name: string; etag: string }>;
    expect(files.length).toBeGreaterThan(0);
    const m = readVoxelWorldManifest(join(voxelsDir, 'plain'));
    expect(m.regions).toEqual(files.map((f) => f.name));
    // The route's tags are the hashes of the bytes on disk, as the create answered them.
    const info = await get('plain');
    expect(info.json['files']).toEqual(files);
    for (const f of files) expect(f.etag).toBe(createHash('sha256').update(readFileSync(join(voxelsDir, 'plain', 'grid-0', f.name))).digest('hex'));
    expect(r.json['box']).toEqual({ minX: lo[0], minY: BOTTOM, minZ: lo[1], maxX: hi[0]! - 1, maxY: TOP - 1, maxZ: hi[1]! - 1 });
    expect(r.json['cells']).toBe((hi[0]! - lo[0]!) * (hi[1]! - lo[1]!) * (TOP - BOTTOM));

    const w = await opened('plain');
    const ground = recordValue(GROUND, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
    const out: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
    let wrong = 0;
    let solid = 0;
    // Every column of the rectangle and a cell's ring round it, from under the ground to over it.
    for (let x = lo[0]! - 1; x <= hi[0]!; x++)
      for (let z = lo[1]! - 1; z <= hi[1]!; z++)
        for (let y = BOTTOM - 2; y < TOP + 3; y++) {
          const inside = x >= lo[0]! && x < hi[0]! && z >= lo[1]! && z < hi[1]! && y >= BOTTOM && y < TOP;
          const v = valueOf(w.store.voxelAt(x, y, z, out));
          if (v !== (inside ? ground : 0)) wrong++;
          if (inside) solid++;
        }
    expect(wrong).toBe(0);
    expect(solid).toBe(r.json['cells']);
    // A chunk wholly under the ground is one uniform value; the one the surface cuts is stored.
    expect(w.store.chunkForm(0, -1, 0)).toBe('uniform');
    expect(w.store.chunkForm(0, -2, 0)).toBe('uniform');
    expect(w.store.chunkForm(0, 0, 0)).toBe('stored');
    expect(w.store.chunkForm(-3, -1, 0)).toBe('stored');
    expect(w.store.chunkForm(0, -3, 0)).toBe('absent');

    // The far cache is built after it, as after any change.
    let far = await get('plain/far');
    for (let i = 0; i < 120 && far.status !== 200; i++) {
      await new Promise((ok) => setTimeout(ok, 250));
      far = await get('plain/far');
    }
    expect(far.status, JSON.stringify(far.json).slice(0, 300)).toBe(200);
    expect((far.json['manifest'] as { worldId: string }).worldId).toBe(m.worldId);
    wrote = hashes(join(voxelsDir, 'plain'));
  }, 60_000);

  it('one undo step on the line: a stroke on it is undone first, then its undo removes the folder; redo writes the same hashes', async () => {
    const dug = await post({ op: 'editVoxels', projectId: PROJECT, requestId: newRequestId(), args: { world: 'plain', command: { v: 2, grid: 0, kind: 'brush', shape: 'sphere', size: [2, 2, 2], points: [0, 2, 0], mode: 'dig', smooth: false } } });
    expect(dug.status, JSON.stringify(dug.json).slice(0, 300)).toBe(200);
    expect(hashes(join(voxelsDir, 'plain'))).not.toEqual(wrote);
    const strokeBack = await lineStep('undo');
    expect(strokeBack.status).toBe(200);
    expect((strokeBack.json['voxels'] as { op: string }).op).toBe('undo');
    expect(existsSync(join(voxelsDir, 'plain', 'world.json'))).toBe(true);
    const removed = await lineStep('undo');
    expect(removed.status, JSON.stringify(removed.json).slice(0, 300)).toBe(200);
    expect(removed.json['voxels']).toMatchObject({ op: 'undo', world: 'plain' });
    expect(existsSync(join(voxelsDir, 'plain'))).toBe(false);
    expect((await get('plain')).status).toBe(404);
    const back = await lineStep('redo');
    expect(back.status, JSON.stringify(back.json).slice(0, 300)).toBe(200);
    expect(back.json['voxels']).toMatchObject({ op: 'redo', world: 'plain', revision: 0 });
    expect(hashes(join(voxelsDir, 'plain'))).toEqual(wrote);
    expect((await get('plain')).status).toBe(200);
  });

  it('refuses a name taken (a world or any folder), a bad name, a non-terrain or unknown material; nothing written, the line unchanged', async () => {
    const before = await depth();
    mkdirSync(join(voxelsDir, 'stray'));
    const cases: Array<[string, Record<string, unknown> | undefined, number, string]> = [
      ['plain', undefined, 409, 'world_exists'],
      ['stray', undefined, 409, 'world_exists'],
      ['Bad Name', undefined, 400, 'invalid_request'],
      ['walls', { ...FLAT, material: STONE }, 400, 'material_not_terrain'],
      ['nowhere', { ...FLAT, material: 99 }, 400, 'material_not_found'],
      ['half', { ...FLAT, height: 0.3 }, 400, 'invalid_request'],
    ];
    for (const [world, start, status, want] of cases) {
      const r = await create(world, start);
      expect([r.status, code(r)], world).toEqual([status, want]);
    }
    expect(readdirSync(voxelsDir).sort()).toEqual(['blank', 'plain', 'stray']);
    expect(hashes(join(voxelsDir, 'plain'))).toEqual(wrote);
    expect(await depth()).toEqual(before);
  });

  it('a request sent again answers as the first time and writes nothing more', async () => {
    const id = newRequestId();
    const first = await create('twice', undefined, id);
    expect(first.status).toBe(200);
    const again = await create('twice', undefined, id);
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ ok: true, world: 'twice', duplicated: true });
  });

  it('records a 4 × 4 km flat start: files and bytes (recorded, not asserted), then undone', async () => {
    const t0 = performance.now();
    const r = await create('wide', { kind: 'flat', height: 0, material: GROUND, min: [-2000, -2000], max: [2000, 2000] });
    const ms = performance.now() - t0;
    expect(r.status, JSON.stringify(r.json).slice(0, 300)).toBe(200);
    const dir = join(voxelsDir, 'wide');
    const files = readdirSync(join(dir, 'grid-0'));
    let bytes = 0;
    for (const f of files) bytes += readFileSync(join(dir, 'grid-0', f)).length;
    const manifest = readFileSync(join(dir, 'world.json')).length;
    console.log(`4 x 4 km flat start: ${files.length} region files, ${bytes} bytes (+ manifest ${manifest}), ${(r.json['cells'] as number).toLocaleString('en')} cells, round trip ${ms.toFixed(0)} ms, write ${(r.json['ms'] as { save: number }).save.toFixed(0)} ms`);
    expect((await lineStep('undo')).status).toBe(200);
    expect(existsSync(dir)).toBe(false);
  }, 120_000);
});
