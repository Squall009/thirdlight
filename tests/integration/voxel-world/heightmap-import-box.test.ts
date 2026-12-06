/**
 * A heightmap import's answer, its undo step and its feed message name a box and the region files, never the chunks it
 * wrote, so their size does not grow with the image's area (a list per chunk grew to millions over a few km and took
 * the backend past V8's heap); and a page that holds the world reads again what it holds in the box, with its far
 * nodes over the box. Over HTTP against a real backend, the files on disk; counts, never time.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, FAR_MIN_LEVEL, type CellBox, type ChunkCoord, type VoxelStreamer } from '@thirdlight/voxel';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { farNodeSamples, RangeWorld, residentInBox, type WorldChange } from '../../../packages/editor/src/voxel-world/range-world';
import { commandEnvelope, newRequestId } from '../../support/commands';
import { resendable, resendOnSocketGone } from '../../support/resend';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8557';
const TOKEN = 'heightmap-box-token';
const PROJECT = 'boxes';
const GROUND = 6;
const grid = chunkGrid(32);

let backend: Backend;
let teardown: () => Promise<void>;
let root = '';
let projectDir = '';
const opened: RangeWorld[] = [];
let ws: WebSocket;
/** The editor's feed as the project's registered session hears it. */
const feed: Array<Record<string, unknown>> = [];

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const auth = { authorization: `Bearer ${TOKEN}` };
/** A command over HTTP; the imports and their far builds hold the loop, so a gone socket is sent once more (`resend.ts`). */
const post = async (body: Record<string, unknown>): Promise<{ status: number; bytes: number; json: Record<string, unknown> }> =>
  resendOnSocketGone(async () => {
    const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, bytes: text.length, json: JSON.parse(text) as Record<string, unknown> };
  }, resendable(body));
const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
const voxelOp = (op: string, args: Record<string, unknown>) => post({ op, projectId: PROJECT, requestId: newRequestId(), origin: { kind: 'mcp', clientId: 'vitest' }, args });
const undo = async () => post(commandEnvelope('undo', PROJECT, await revision(), {}, null));

/** A raw 16-bit heightmap of `n` × `n` pixels (crossed waves), written into the project; its path from the project. */
function rawImage(n: number): string {
  const bytes = Buffer.alloc(n * n * 2);
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) bytes.writeUInt16LE(Math.round(32768 + 20000 * Math.sin(x / 23) * Math.cos(z / 17)), (z * n + x) * 2);
  mkdirSync(join(projectDir, 'maps'), { recursive: true });
  writeFileSync(join(projectDir, 'maps', `land-${n}.r16`), bytes);
  return `maps/land-${n}.r16`;
}

/** A new world of a little flat ground. */
async function created(world: string): Promise<void> {
  const w = await voxelOp('createVoxelWorld', { world, start: { kind: 'flat', height: 2, material: GROUND, min: [-8, -8], max: [8, 8] } });
  expect(w.status, JSON.stringify(w.json).slice(0, 300)).toBe(200);
}

/** An import of an `n` m square (1 m a pixel) into `world`, centred on the origin. */
async function imported(world: string, n: number): Promise<{ status: number; bytes: number; json: Record<string, unknown> }> {
  return voxelOp('importHeightmap', { world, image: rawImage(n), size: [n, n], metresPerPixel: 1, heights: { black: 0, white: 40 }, origin: [-n / 2, -n / 2], material: GROUND });
}

/** The answer's size with its region files left out (what would grow per chunk, were chunks listed). */
const withoutFiles = (j: Record<string, unknown>): number => JSON.stringify({ ...j, files: [], ms: null, requestId: null }).length;

beforeAll(async () => {
  vi.stubGlobal('Worker', class {
    postMessage(): void {}
    addEventListener(): void {}
    terminate(): void {}
  });
  root = mkdtempSync(join(testTempBase(), 'tl-heightmap-box-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8558', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }], exportRoot: join(root, 'exports'), engineRoot: REPO });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Boxes').ok).toBe(true);
  projectDir = backend._test.service.projectDir(PROJECT)!;
  // The project's editor: a registered authoring session and its WebSocket feed.
  const sessionId = `sess-${randomBytes(16).toString('hex')}`;
  const est = await fetch(`${base()}/api/v1/sessions`, { method: 'POST', headers: { ...auth, origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ projectId: PROJECT, sessionId, clientInfo: { kind: 'browser', label: 'box-feed' } }) });
  expect(est.status, await est.clone().text()).toBe(200);
  const { wsToken } = (await est.json()) as { wsToken: string };
  ws = new WebSocket(`${base().replace('http', 'ws')}/api/v1/ws?sessionId=${sessionId}&wsToken=${wsToken}`, { headers: { Origin: ORIGIN } });
  ws.on('message', (data: Uint8Array) => feed.push(JSON.parse(new TextDecoder().decode(data)) as Record<string, unknown>));
  await new Promise<void>((ok, fail) => {
    ws.on('open', () => ok());
    ws.on('error', fail);
  });
  const m = await post(commandEnvelope('setMaterial', PROJECT, await revision(), { material: { materialId: 'turf', name: 'turf', shader: 'standard', params: {}, textures: {}, voxel: { id: GROUND, use: 'terrain' } } }, null));
  expect(m.status, JSON.stringify(m.json)).toBe(200);
}, 60_000);

afterAll(async () => {
  ws?.close();
  for (const w of opened) w.pool.close();
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('a heightmap import names a box, not its chunks', () => {
  let small: Record<string, unknown>;
  let large: Record<string, unknown>;

  it('the answers of a 48 m and a 600 m import (156 times the area) are the same size but for their region files', async () => {
    // Both worlds first: the two imports are then the newest two steps of the project's undo line.
    await created('small');
    await created('large');
    const a = await imported('small', 48);
    const b = await imported('large', 600);
    expect([a.status, b.status], JSON.stringify([a.json, b.json]).slice(0, 400)).toEqual([200, 200]);
    small = a.json;
    large = b.json;
    for (const j of [small, large]) expect(j).toMatchObject({ op: 'importHeightmap', chunks: [], reread: 'box' });
    const chunksWritten = (j: Record<string, unknown>): number => {
      const h = j['heightmap'] as { built: number; uniform: number };
      return h.built + h.uniform;
    };
    // The large import wrote about ninety times the chunks (the small one's edge chunks weigh more); its answer, region
    // files aside, is within a few digits of the small one's.
    expect(chunksWritten(large)).toBeGreaterThan(50 * chunksWritten(small));
    expect(Math.abs(withoutFiles(large) - withoutFiles(small))).toBeLessThan(64);
    // The region files: one a 256 m tile column and stack it wrote, never one a chunk.
    const files = (j: Record<string, unknown>): number => (j['files'] as unknown[]).length;
    const tiles = (j: Record<string, unknown>): number => (j['heightmap'] as { tiles: number }).tiles;
    expect(files(small)).toBeLessThanOrEqual(2 * tiles(small));
    expect(files(large)).toBeLessThanOrEqual(2 * tiles(large));
    expect(files(large)).toBeLessThan(chunksWritten(large) / 100);
    // What the write held at once: one region file, the image rows of one tile row (256 m) and one each side.
    expect((large['heightmap'] as { regions: number }).regions).toBe(1);
    expect((large['heightmap'] as { rows: number }).rows).toBeLessThanOrEqual(258);
    // The editor's feed, as its WebSocket heard it: the answer's fields, a box to read again, no chunks.
    const heard = (): Record<string, unknown> | undefined => feed.find((e) => e['type'] === 'voxelsChanged' && e['op'] === 'importHeightmap' && e['world'] === 'large');
    for (let i = 0; i < 200 && heard() === undefined; i++) await new Promise((ok) => setTimeout(ok, 25));
    expect(heard()).toMatchObject({ type: 'voxelsChanged', revision: large['revision'], chunks: [], reread: 'box', box: large['box'], files: large['files'] });
  }, 120_000);

  it('the undo steps of both are the same size but for their region files, and put the files back', async () => {
    const ul = await undo();
    const us = await undo();
    expect([ul.status, us.status], JSON.stringify([ul.json, us.json]).slice(0, 400)).toEqual([200, 200]);
    const [vl, vs] = [ul.json['voxels'] as Record<string, unknown>, us.json['voxels'] as Record<string, unknown>];
    expect(vl).toMatchObject({ op: 'undo', world: 'large', chunks: [], reread: 'box', box: large['box'] });
    expect(vs).toMatchObject({ op: 'undo', world: 'small', chunks: [], reread: 'box', box: small['box'] });
    expect(Math.abs(withoutFiles(vl) - withoutFiles(vs))).toBeLessThan(64);
    // Every file the import wrote is named again, gone (it was not there before) or back as it was.
    expect((vl['files'] as Array<{ name: string }>).map((f) => f.name).sort()).toEqual((large['files'] as Array<{ name: string }>).map((f) => f.name).sort());
  }, 120_000);

  it('a page holding the world reads again its chunks in the box, and the far nodes over the box once the far cache is rebuilt', async () => {
    const redo = await post(commandEnvelope('redo', PROJECT, await revision(), {}, null));
    expect(redo.status, JSON.stringify(redo.json).slice(0, 300)).toBe(200);
    const step = redo.json['voxels'] as Record<string, unknown>;
    expect(step).toMatchObject({ op: 'redo', world: 'small', reread: 'box' });
    const url = `${base()}/api/v1/projects/${PROJECT}/voxels/small`;
    for (let i = 0; i < 600 && (await resendOnSocketGone(() => fetch(`${url}/far`, { headers: auth }))).status !== 200; i++) await new Promise((ok) => setTimeout(ok, 100));
    // A page that opened the world before the redo (its revision one less) and drew its far field.
    const world = await RangeWorld.open({ url, headers: auth, workerUrl: 'stand-in.js', workers: 1 });
    opened.push(world);
    await world.far.index();
    const box = step['box'] as CellBox;
    const s = grid.shift;
    // Held: two chunks in the box, one beside it.
    const inside: ChunkCoord[] = [{ cx: box.minX >> s, cy: box.maxY >> s, cz: box.minZ >> s }, { cx: box.maxX >> s, cy: box.minY >> s, cz: box.maxZ >> s }];
    const resident: ChunkCoord[] = [...inside, { cx: (box.maxX >> s) + 3, cy: box.minY >> s, cz: box.minZ >> s }];
    const near: ChunkCoord[][] = [];
    const far: ChunkCoord[][] = [];
    const streamer = { refresh: (c: readonly ChunkCoord[]) => (near.push([...c]), 1), far: { refresh: (c: readonly ChunkCoord[]) => far.push([...c]) } } as unknown as VoxelStreamer;
    const change = { ...(step as unknown as WorldChange), revision: world.revision + 1 };
    expect(await world.follow(streamer, change, () => resident)).toEqual({ kind: 'applied' });
    expect(near).toEqual([inside]);
    await world.farCurrent();
    expect(far).toHaveLength(1);
    expect(far[0]).toEqual(farNodeSamples(box, grid));
  }, 120_000);
});

describe('the box helpers', () => {
  it('residentInBox keeps the held chunks the box reaches; farNodeSamples gives one chunk a lowest far node over it', () => {
    const box: CellBox = { minX: -40, maxX: 300, minY: -70, maxY: 90, minZ: 0, maxZ: 31 };
    const held: ChunkCoord[] = [{ cx: -2, cy: 0, cz: 0 }, { cx: -1, cy: -3, cz: 0 }, { cx: 9, cy: 2, cz: 0 }, { cx: 10, cy: 0, cz: 0 }, { cx: 0, cy: 0, cz: 1 }];
    expect(residentInBox(held, box, grid)).toEqual([{ cx: -2, cy: 0, cz: 0 }, { cx: -1, cy: -3, cz: 0 }, { cx: 9, cy: 2, cz: 0 }]);
    const samples = farNodeSamples(box, grid);
    const n = 2 ** FAR_MIN_LEVEL;
    const nodes = new Set(samples.map((c) => `${Math.floor(c.cx / n)},${Math.floor(c.cy / n)},${Math.floor(c.cz / n)}`));
    expect(nodes.size).toBe(samples.length);
    // Every chunk of the box lies in a sampled node.
    for (let cx = box.minX >> 5; cx <= box.maxX >> 5; cx++) for (let cy = box.minY >> 5; cy <= box.maxY >> 5; cy++) for (let cz = box.minZ >> 5; cz <= box.maxZ >> 5; cz++) expect(nodes.has(`${Math.floor(cx / n)},${Math.floor(cy / n)},${Math.floor(cz / n)}`)).toBe(true);
    // A few a node, not one a chunk: 11 × 6 × 1 chunks in 4 × 2 × 1 nodes.
    expect(samples.length).toBe(8);
  });
});
