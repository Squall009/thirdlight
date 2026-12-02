/**
 * The sea of a voxel world against a real backend over HTTP, with a project and its world on disk (one region: flat
 * ground over x, z 0 … 79 and a plateau over x, z 160 … 511, with air under them, a sea bed of rock under the whole
 * region, a pit dug in the ground below the sea's level, running from chunk row cz 1 into cz 2): the world's sea set by
 * the command, the far route builds the cache with the sea's mask beside it (served on the route, the sea named in the
 * far info); a chunk read as the editor's page reads it (its lattice by range, the sea composed through
 * `SeaChunkSource`) holds the sea past the ground and none in the air sealed under it, and the world's own files never
 * hold the sea; a channel dug from the pit to the sea flips the pit's columns, and the editor's feed names the chunks of
 * the flipped columns the dig did not touch; a new sea level set in the scene builds again only the chunks of the
 * columns sea under either level (counted, named on the feed), equal to a whole build byte for byte; an export
 * composes the sea where its chunks are read (in its voxel workers, from the shipped mask), its region files hold none,
 * and its far field (the runtime's, over the export's far cache files) draws the far water from the shipped liquid
 * channel, node for node the rectangles the backend's cache holds.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { decompress } from 'fzstd';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { hexToBytes } from '@thirdlight/shared';
import { chunkGrid, createWorldStore, decodeSeaMask, FarField, farLiquidRects, mipNodeKey, regionChunkCodecBytes, WORLD_RULES, type FarNodeDraw, SEA_COLUMN_CELLS, seaColumnOf, SeaChunkSource, seaMaskAt, shippedChunkSource, VOXEL_ROLE, type ChunkSource, type RegionChunkRead, type SeaMask, type ShippedVoxelWorld, type VoxelRecord } from '@thirdlight/voxel';
import { buildFarCache, FAR_REBUILT_FOLDER, farCacheDir, FarCacheReader, FarWorldSource, readSeaMask, worldSeaMask, writeVoxelWorld, type VoxelWorldManifest, type VoxelWorlds } from '@thirdlight/workspace';
import { readRuntimeContentSync } from '@thirdlight/project-model';
import { shippedVoxelPorts } from '@thirdlight/game-host';
import { WebSocket } from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { latticeChunkSource } from '../../../packages/editor/src/voxel-world/range-world';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { bundleWorker, nodePoolWorker } from '../../../tools/voxel-bench/stream-node';
import { commandEnvelope } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8571';
const TOKEN = 'sea-token';
const ADMIN = 'sea-admin-token';
const PROJECT = 'seas';
const WORLD = 'coast';
const WORLD_ID = '4a4b5c6d7e8f90a1b2c3d4e5f6a7b8c9';
const WATER = 5;
const ROCK = 1;
const grid = chunkGrid(32);
const WATER_MATERIAL = { materialId: 'mat-water', name: 'Water', shader: 'standard', params: { color: '#2a5fc0' }, textures: {}, voxel: { id: WATER, use: 'liquid' } };
const ROCK_MATERIAL = { materialId: 'mat-rock', name: 'Rock', shader: 'standard', params: {}, textures: {}, voxel: { id: ROCK, use: 'terrain' } };
/** 1.5 m under the ground's top (row 0): the sea's surface row is -4, the pit's floor -5. */
const SEA = { level: -1.5, material: WATER };

let backend: Backend;
let teardown: () => Promise<void>;
let root = '';
let projectDir = '';
let worldEntity = '';
let exportRoot = '';
let workerFile = '';
let ws: WebSocket;
/** The editor's feed as the project's registered session hears it. */
const feed: Array<Record<string, unknown>> = [];
const changes = (): Array<Record<string, unknown>> => feed.filter((e) => e['type'] === 'voxelsChanged');

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const headers = { authorization: `Bearer ${TOKEN}` };
const worlds = (): VoxelWorlds => (backend._test as unknown as { voxelWorlds: VoxelWorlds }).voxelWorlds;
/** A reused idle keep-alive socket the server had closed (see `getJson`): reset or closed before any answer. */
const socketGone = (e: unknown): boolean => ['ECONNRESET', 'UND_ERR_SOCKET'].includes((e as { cause?: { code?: string } }).cause?.code ?? '');
/**
 * A command over HTTP. After a long wait (a far build) the idle socket fetch reuses may have been closed by the server
 * (as for `getJson`): sent once more on a new socket, which is harmless here, since every mutation carries a request
 * id (its kept answer is given again) and a query changes nothing, as the backend client does.
 */
const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const again = typeof body['requestId'] === 'string' || String(body['op']).startsWith('query');
  for (let k = 0; ; k++) {
    try {
      const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: r.status, json: (await r.json()) as Record<string, unknown> };
    } catch (e) {
      if (k > 0 || !again || !socketGone(e)) throw e;
    }
  }
};
const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
const cmd = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), args, null));
const worldUrl = (): string => `${base()}/api/v1/projects/${PROJECT}/voxels/${WORLD}`;

/**
 * A GET of the backend's JSON. Node's fetch reuses an idle keep-alive socket; the backend's server closes one after
 * 5 s idle (Node's default) and the client lets it go after 4 s, but on a loaded host the client's timer can fire
 * late, after a long wait (a far build), and the reused socket is reset before any answer (ECONNRESET, nothing sent
 * back). A GET is idempotent: such a reset is sent once more, on a new socket, as a browser does.
 */
async function getJson(url: string): Promise<Record<string, unknown>> {
  for (let k = 0; ; k++) {
    try {
      return (await (await fetch(url, { headers })).json()) as Record<string, unknown>;
    } catch (e) {
      if (k > 0 || (e as { cause?: { code?: string } }).cause?.code !== 'ECONNRESET') throw e;
    }
  }
}

/** The far info once the cache is built (the route builds it when asked). */
async function farInfo(): Promise<Record<string, unknown>> {
  for (let i = 0; i < 240; i++) {
    const info = await getJson(`${worldUrl()}/far`);
    if (info['ok'] === true) return info;
    await new Promise((ok) => setTimeout(ok, 250));
  }
  throw new Error('the far cache was not built');
}

/** The sea mask as the route serves it. */
async function servedMask(): Promise<SeaMask> {
  const r = await fetch(`${worldUrl()}/far/sea/sea.bin`, { headers });
  expect(r.status).toBe(200);
  return decodeSeaMask(new Uint8Array(await r.arrayBuffer()));
}

/** The world grid's chunk source as the editor's page opens it (its lattice by range over the route). */
async function lattice(): Promise<ChunkSource> {
  const info = (await getJson(worldUrl())) as unknown as { manifest: VoxelWorldManifest; files: Array<{ name: string; etag: string }>; props?: Array<{ name: string; etag: string }> };
  return latticeChunkSource({ base: worldUrl(), worldId: hexToBytes(info.manifest.worldId), gridId: 0, grid, manifest: info.manifest, listed: new Map(info.files.map((f) => [f.name, f.etag])), props: new Map((info.props ?? []).map((f) => [f.name, f.etag])), headers }).source;
}

/** The feed's change at a revision (waited for: a sea set again is applied after the scene command answers). */
async function changeAt(revision: number): Promise<Record<string, unknown>> {
  for (let i = 0; i < 400 && !changes().some((c) => c['revision'] === revision); i++) await new Promise((ok) => setTimeout(ok, 25));
  const c = changes().find((x) => x['revision'] === revision);
  expect(c, JSON.stringify(changes().map((x) => [x['op'], x['revision']]))).toBeDefined();
  return c!;
}

/** Every file under a far cache folder but its manifest and its rebuilt store, relative path → base64. */
function filesOf(dir: string, sub = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of readdirSync(join(dir, sub), { withFileTypes: true })) {
    const rel = sub === '' ? e.name : `${sub}/${e.name}`;
    if (rel === FAR_REBUILT_FOLDER || rel === 'far.json' || rel === 'sea.bin') continue;
    if (e.isDirectory()) Object.assign(out, filesOf(dir, rel));
    else out[rel] = readFileSync(join(dir, rel)).toString('base64');
  }
  return out;
}

/** The chunks (cy -1: the ground's and the sea's one row here) of every chunk column holding a column sea in either mask. */
function seaChunksOf(...masks: SeaMask[]): string[] {
  const per = grid.edge / SEA_COLUMN_CELLS;
  const out = new Set<string>();
  for (const m of masks) for (let k = 0; k < m.depth; k++) for (let i = 0; i < m.width; i++) if (seaMaskAt(m, m.x0 + i, m.z0 + k)) out.add(`${Math.floor((m.x0 + i) / per)},-1,${Math.floor((m.z0 + k) / per)}`);
  return [...out].sort();
}

const keyOf = (c: readonly number[]): string => c.join(',');

/** A cell's role in a chunk read (stored raw or packed, uniform or air). */
function roleIn(r: RegionChunkRead, x: number, y: number, z: number): number {
  const bytes = regionChunkCodecBytes(grid, r, decompress);
  if (bytes === null) return VOXEL_ROLE.air;
  const s = createWorldStore(grid);
  s.decodeChunk(r.cx, r.cy, r.cz, bytes);
  return s.voxelAt(x, y, z, { material: 0, role: 0, shape: 0, wetness: 0 }).role;
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-sea-'));
  exportRoot = join(root, 'exports');
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8572', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }, { token: ADMIN, scope: 'admin' }], exportRoot, engineRoot: REPO });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Seas').ok).toBe(true);
  projectDir = backend._test.service.projectDir(PROJECT)!;
  const s = createWorldStore(grid);
  flatGround(s, 0, 80, 0, 80, 8, 0);
  flatGround(s, 160, 512, 160, 512, 8, 0);
  flatGround(s, 0, 512, 0, 512, 1, -12);
  const air: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  for (let x = 32; x < 48; x++) for (let z = 32; z < 72; z++) for (let y = -5; y < 0; y++) s.setVoxel(x, y, z, air);
  writeVoxelWorld(join(projectDir, 'voxels', WORLD), { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s);
  for (const m of [ROCK_MATERIAL, WATER_MATERIAL]) expect((await cmd('setMaterial', { material: m })).status).toBe(200);
  const made = await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Coast', components: { voxelWorld: { world: WORLD } } });
  expect(made.status, JSON.stringify(made.json)).toBe(200);
  worldEntity = made.json['createdId'] as string;
  // The project's editor: a registered authoring session and its WebSocket feed.
  const sessionId = `sess-${randomBytes(16).toString('hex')}`;
  const est = await fetch(`${base()}/api/v1/sessions`, { method: 'POST', headers: { ...headers, origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ projectId: PROJECT, sessionId, clientInfo: { kind: 'browser', label: 'sea-feed' } }) });
  expect(est.status, await est.clone().text()).toBe(200);
  const { wsToken } = (await est.json()) as { wsToken: string };
  ws = new WebSocket(`${base().replace('http', 'ws')}/api/v1/ws?sessionId=${sessionId}&wsToken=${wsToken}`, { headers: { Origin: ORIGIN } });
  ws.on('message', (data: Uint8Array) => feed.push(JSON.parse(new TextDecoder().decode(data)) as Record<string, unknown>));
  await new Promise<void>((ok, fail) => {
    ws.on('open', () => ok());
    ws.on('error', fail);
  });
  workerFile = await bundleWorker('stream-worker-node', join(REPO, 'dist', 'voxel-bench', `sea-worker-${process.pid}.mjs`));
}, 120_000);

afterAll(async () => {
  ws?.close();
  if (workerFile !== '') rmSync(workerFile, { force: true });
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('a world\'s sea through the backend', () => {
  it('set in the scene: the far route builds the cache with its mask, served beside it; a chunk read composes the sea past the ground, none sealed under it, none in the files', async () => {
    const before = await lattice();
    await farInfo();
    expect(existsSync(join(farCacheDir(projectDir, WORLD), 'sea.bin')), 'no sea: no mask').toBe(false);
    const set = await cmd('setComponent', { entityId: worldEntity, component: 'voxelWorld', value: { world: WORLD, sea: SEA } });
    expect(set.status, JSON.stringify(set.json)).toBe(200);
    await worlds().farSettled(PROJECT, WORLD);
    const info = await farInfo();
    expect(info['sea']).toEqual(SEA);
    expect((info['files'] as Array<{ name: string }>).map((f) => f.name)).toContain('sea.bin');
    const mask = await servedMask();
    expect(mask).toEqual(readSeaMask(farCacheDir(projectDir, WORLD)));
    expect(seaMaskAt(mask, seaColumnOf(100), seaColumnOf(40)), 'past the ground').toBe(true);
    expect(seaMaskAt(mask, seaColumnOf(38), seaColumnOf(36)), 'the pit, ground round it at the surface row').toBe(false);

    const src = new SeaChunkSource({ grid, inner: await lattice(), sea: () => ({ spec: SEA, mask }), decompress });
    const [r, under] = await src.read([{ cx: 3, cy: -1, cz: 1 }, { cx: 1, cy: -1, cz: 1 }]);
    expect(roleIn(r!, 100, -10, 40)).toBe(VOXEL_ROLE.liquid);
    expect(roleIn(r!, 100, -3, 40), 'over the level').toBe(VOXEL_ROLE.air);
    expect(roleIn(under!, 60, -6, 40)).toBe(VOXEL_ROLE.terrain);
    expect(roleIn(under!, 60, -10, 40), 'air sealed under the ground stays dry').toBe(VOXEL_ROLE.air);
    // The world's files hold no sea: the same chunk read without the composition.
    const [plain] = await before.read([{ cx: 3, cy: -1, cz: 1 }]);
    expect(roleIn(plain!, 100, -10, 40)).toBe(VOXEL_ROLE.air);
  }, 120_000);

  it('a channel dug from the pit to the sea flips the pit\'s columns: the feed names their chunks the dig did not touch; the edit\'s far rebuild lands them', async () => {
    const dug = await post({ op: 'editVoxels', projectId: PROJECT, requestId: `req-${randomBytes(16).toString('hex')}`, args: { world: WORLD, command: { v: 5, grid: 0, kind: 'fill', min: [47, -5, 40], max: [81, -1, 41], mode: 'dig' } } });
    expect(dug.status, JSON.stringify(dug.json)).toBe(200);
    // The dig's cells lie in chunk row cz 1; the pit runs on into cz 2, whose chunk the feed names with the sea's side.
    const change = await changeAt(dug.json['revision'] as number);
    const named = (change['chunks'] as number[][]).map(keyOf);
    expect(named).toContain('1,-1,2');
    expect((change['water'] as { chunks: number[][] }).chunks.map(keyOf)).toContain('1,-1,2');
    expect((change['water'] as { parts: number }).parts & 32, 'the liquid part').toBe(32);
    await worlds().farSettled(PROJECT, WORLD);
    const mask = await servedMask();
    expect(seaMaskAt(mask, seaColumnOf(38), seaColumnOf(36))).toBe(true);
    const src = new SeaChunkSource({ grid, inner: await lattice(), sea: () => ({ spec: SEA, mask }), decompress });
    const [r, past] = await src.read([{ cx: 1, cy: -1, cz: 1 }, { cx: 1, cy: -1, cz: 2 }]);
    expect(roleIn(r!, 38, -5, 36), 'the pit\'s floor row, open to the level').toBe(VOXEL_ROLE.liquid);
    expect(roleIn(past!, 38, -5, 68), 'the pit past the dug chunk').toBe(VOXEL_ROLE.liquid);
  }, 120_000);

  it('a new sea level set in the scene builds again only the chunks of the columns sea under either level, named on the feed, equal to a whole build', async () => {
    const before = await servedMask();
    const revision = (await farInfo())['manifest'] as { revision: number };
    const set = await cmd('setComponent', { entityId: worldEntity, component: 'voxelWorld', value: { world: WORLD, sea: { level: -3, material: WATER } } });
    expect(set.status, JSON.stringify(set.json)).toBe(200);
    // The world's revision moves on with no cell written: the feed names the sea's chunks under either level.
    const change = await changeAt(revision.revision + 1);
    expect(change['op']).toBe('seaChanged');
    const settled = await worlds().farSettled(PROJECT, WORLD);
    expect(settled !== null && 'nodes' in settled, `the cache is rebuilt, not dropped: ${JSON.stringify(settled)}`).toBe(true);
    const info = await farInfo();
    expect(info['sea']).toEqual({ level: -3, material: WATER });
    // At -3 m the surface row (-7) lies under the pit's floor and the channel's: ground closes them, the air past it is sea.
    const mask = await servedMask();
    expect(seaMaskAt(mask, seaColumnOf(38), seaColumnOf(36))).toBe(false);
    expect(seaMaskAt(mask, seaColumnOf(100), seaColumnOf(40))).toBe(true);
    // Only the chunk columns sea under either level: none under the plateau (5 … 15 each way) nor the land's (0, 0).
    const named = (change['chunks'] as number[][]).map(keyOf).sort();
    expect(named).toEqual(seaChunksOf(before, mask));
    expect(named.length).toBe(256 - 11 * 11 - 3);
    expect(named).not.toContain('0,-1,0');
    expect(named).not.toContain('9,-1,9');
    // The rebuilt cache equals a whole build with that sea, byte for byte.
    const whole = join(root, 'whole');
    await buildFarCache(join(projectDir, 'voxels', WORLD), whole, { sea: { spec: { level: -3, material: WATER }, mask } });
    expect(filesOf(farCacheDir(projectDir, WORLD))).toEqual(filesOf(whole));
    rmSync(whole, { recursive: true, force: true });
  }, 180_000);

  it('an export composes the sea where its chunks are read (its voxel workers, the shipped mask); its region files hold none', async () => {
    const r = await fetch(`${base()}/api/v1/admin/projects/${PROJECT}/export`, { method: 'POST', headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' }, body: '{}' });
    const json = (await r.json()) as { outputDir?: string };
    expect(r.status, JSON.stringify(json)).toBe(200);
    const out = join(exportRoot, String(json.outputDir));
    const readOut = (path: string): Uint8Array | null => (existsSync(join(out, path)) ? new Uint8Array(readFileSync(join(out, path))) : null);
    const content = readRuntimeContentSync(JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')), readOut) as unknown as { voxelWorlds?: ShippedVoxelWorld[] };
    const row = (content.voxelWorlds ?? []).find((w) => w.world === WORLD)!;
    // The sea as the shipped scene sets it: what the runtime opens the world with.
    const scene = JSON.parse(readFileSync(join(out, 'scene.json'), 'utf8')) as { entities?: Array<{ components: Record<string, { world?: string; sea?: { level: number; material: number } }> }>; scene?: { entities?: Array<{ components: Record<string, { world?: string; sea?: { level: number; material: number } }> }> } };
    const sea = [...(scene.entities ?? []), ...(scene.scene?.entities ?? [])].map((e) => e.components['voxelWorld']).find((v) => v?.world === WORLD)?.sea;
    expect(sea).toEqual({ level: -3, material: WATER });
    const io = { read: async (path: string): Promise<ArrayBuffer> => new Uint8Array(readFileSync(join(out, path))).buffer, sha256Hex: async (b: Uint8Array): Promise<string> => createHash('sha256').update(b).digest('hex') };
    const conn = await shippedVoxelPorts({ worlds: content.voxelWorlds!, io, workerUrl: '', createWorker: () => nodePoolWorker(workerFile), workers: 1 }).open(WORLD, { sea: sea! });
    try {
      const [inSea, under] = await conn.source.read([{ cx: 3, cy: -1, cz: 1 }, { cx: 1, cy: -1, cz: 1 }]);
      expect(roleIn(inSea!, 100, -10, 40)).toBe(VOXEL_ROLE.liquid);
      expect(roleIn(inSea!, 100, -3, 40), 'over the level').toBe(VOXEL_ROLE.air);
      expect(roleIn(under!, 60, -10, 40), 'air sealed under the ground stays dry').toBe(VOXEL_ROLE.air);
      // The shipped region files: the same chunk, read without the sea, holds none.
      const [plain] = await shippedChunkSource(row, async (f) => new Uint8Array(readFileSync(join(out, 'content', 'sha256', f.digest)))).read([{ cx: 3, cy: -1, cz: 1 }]);
      expect(roleIn(plain!, 100, -10, 40)).toBe(VOXEL_ROLE.air);
      // Without a sea named the world opens as its files hold it.
      const dry = await shippedVoxelPorts({ worlds: content.voxelWorlds!, io, workerUrl: '', createWorker: () => nodePoolWorker(workerFile), workers: 1 }).open(WORLD);
      const [d] = await dry.source.read([{ cx: 3, cy: -1, cz: 1 }]);
      dry.pool.close();
      expect(roleIn(d!, 100, -10, 40)).toBe(VOXEL_ROLE.air);

      // The far water past the detail ring: the runtime's far field over the export's far source (the shipped cache
      // files, the liquid channel's among them) hands its draws the sea's rectangles, as the backend's cache holds them.
      expect(row.far?.files.some((f) => f.name.startsWith('Q')), 'the export ships the liquid channel').toBe(true);
      expect(conn.far?.liquid?.(2), 'the shipped far source reads the channel').toBe(true);
      const far = new FarField({ source: conn.far!, draw: 'bricks', errorPixels: 8, pixelsPerRadian: 300 }, { grid, pool: conn.pool, rules: WORLD_RULES });
      const shown = new Map<string, FarNodeDraw>();
      far.on((e) => {
        for (const n of e.removed) shown.delete(mipNodeKey(n));
        for (const a of e.added) shown.set(mipNodeKey(a), a);
      });
      far.setEye(128, 30, 128);
      far.update();
      await far.settle();
      expect(far.metrics().problem).toBeNull();
      far.close();
      const water = [...shown.values()].filter((d) => (d.liquid?.length ?? 0) > 0);
      expect(water.length, 'far nodes drawing water').toBeGreaterThan(0);
      const cache = new FarCacheReader(farCacheDir(projectDir, WORLD));
      for (const d of water) {
        const ch = cache.liquidChannel({ level: d.level, nx: d.nx, ny: d.ny, nz: d.nz });
        expect(ch, mipNodeKey(d)).not.toBeNull();
        // The channel's rectangles, then the bank strips the brick job adds beside them.
        const rects = farLiquidRects(ch!);
        expect(Array.from(d.liquid!.subarray(0, rects.length)), mipNodeKey(d)).toEqual(Array.from(rects));
      }
    } finally {
      conn.pool.close();
      rmSync(out, { recursive: true, force: true });
    }
  }, 180_000);

  it('a sea set right behind ground edits whose far rebuild has not landed is built into the cache once they land, equal to a whole build', async () => {
    await worlds().farSettled(PROJECT, WORLD);
    // Two digs on the plateau, far from the sea, not waited for: their far rebuild is gathered when the sea is set.
    for (const x of [300, 340]) {
      const dug = await post({ op: 'editVoxels', projectId: PROJECT, requestId: `req-${randomBytes(16).toString('hex')}`, args: { world: WORLD, command: { v: 5, grid: 0, kind: 'fill', min: [x, -2, 300], max: [x + 3, -1, 303], mode: 'dig' } } });
      expect(dug.status, JSON.stringify(dug.json)).toBe(200);
    }
    const set = await cmd('setComponent', { entityId: worldEntity, component: 'voxelWorld', value: { world: WORLD, sea: { level: -2, material: WATER } } });
    expect(set.status, JSON.stringify(set.json)).toBe(200);
    await worlds().farSettled(PROJECT, WORLD);
    const info = await farInfo();
    expect(info['sea']).toEqual({ level: -2, material: WATER });
    const mask = await servedMask();
    const whole = join(root, 'whole-behind');
    const reference = worldSeaMask(new FarWorldSource(join(projectDir, 'voxels', WORLD)), { level: -2, material: WATER })!.mask;
    expect(Array.from(mask.bits), 'the mask beside the cache is the new sea\'s').toEqual(Array.from(reference.bits));
    await buildFarCache(join(projectDir, 'voxels', WORLD), whole, { sea: { spec: { level: -2, material: WATER }, mask: reference } });
    // The cache's liquid channel and nodes hold the new sea (byte for byte a whole build with it).
    expect(filesOf(farCacheDir(projectDir, WORLD))).toEqual(filesOf(whole));
    rmSync(whole, { recursive: true, force: true });
  }, 180_000);
});
