/**
 * What strokes into a layered world leave to follow, against a real backend over HTTP with an editor on its
 * WebSocket, a page's world reader (RangeWorld, as the Scene view opens one) told each change as the feed carries it:
 *
 * - every stroke is read again by the chunks it names, and the far cache is rebuilt under it, never whole;
 * - while the editor has an edit mode open on the world the far cache waits, whatever is written; it follows once, over
 *   everything, when the page asks for it or the mode is left, and by itself when the editor goes with the mode open;
 * - a sea let into a pit shows round the camera at once all the same (its mask is written with the stroke);
 * - a structure's far nodes are read again after a hand edit of it, and where it stood and stands after a move;
 * - ground read before the sea is known is read again with it.
 *
 * Far work is counted on the backend's far jobs (each still runs).
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { decompress } from 'fzstd';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createWorldStore, DERIVED_PART, regionChunkCodecBytes, seaColumnOf, seaMaskAt, VOXEL_ROLE, type ChunkCoord, type PlacedGrid, type RegionChunkRead, type VoxelRecord, type VoxelStreamer } from '@thirdlight/voxel';
import { buildFarCache, FAR_COLUMNS_FOLDER, FAR_REBUILT_FOLDER, farCacheDir, FarWorldSource, readFarCacheManifest, readSeaMask, readVoxelWorldManifest, worldSeaMask, writeVoxelWorld, type VoxelWorlds } from '@thirdlight/workspace';
import { WebSocket } from 'ws';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { farNodeSamples, RangeWorld, type FarView, type WorldChange } from '../../../packages/editor/src/voxel-world/range-world';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope, newRequestId } from '../../support/commands';

const ORIGIN = 'http://127.0.0.1:8611';
const TOKEN = 'far-held-token';
const PROJECT = 'farheld';
/** A stack over flat ground, 10 × 8 chunk columns. */
const HILLS = { name: 'hills', id: '5a4b3c2d1e0f69788796a5b4c3d2e1f0' };
/** A stack too: ground with a pit under the sea's level, the sea past it. */
const ISLE = { name: 'isle', id: '6a5b4c3d2e1f69788796a5b4c3d2e1f0' };
const ROCK = 7;
const WATER = 5;
/** 1.5 m under the ground's top: the sea's surface row is -4. */
const SEA = { level: -1.5, material: WATER };
const HOUSE = { world: HILLS.name, footprint: [{ id: 'main', points: [[0, 0], [16, 0], [16, 12], [0, 12]] }], storeys: 1, storeyHeight: 6, foundationDepth: 2, roof: { shape: 'gable', overhang: 1, axis: 'x' }, materials: { wall: 15, floor: 10, roof: 13, foundation: 10, stair: 10 }, openings: [], stairs: [] };
const grid = chunkGrid(32);

let root = '';
let backend: Backend;
let teardown: () => Promise<void>;
let projectDir = '';
const readers: RangeWorld[] = [];
const sockets: WebSocket[] = [];

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const auth = { authorization: `Bearer ${TOKEN}` };
const worlds = (): VoxelWorlds => (backend._test as unknown as { voxelWorlds: VoxelWorlds }).voxelWorlds;
const worldDir = (world: string): string => join(projectDir, 'voxels', world);
const worldUrl = (world: string): string => `${base()}/api/v1/projects/${PROJECT}/voxels/${world}`;
const post = async (body: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const json = (await r.json()) as Record<string, unknown>;
  expect(r.status, JSON.stringify(json).slice(0, 400)).toBe(200);
  return json;
};
/** A project command at the project's revision. */
const cmd = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => post(commandEnvelope(op, PROJECT, (await post({ op: 'queryProject', projectId: PROJECT, args: {} }))['revision'], args, null));
/** A voxel command (it names no revision). */
const voxel = (op: string, world: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => post({ op, projectId: PROJECT, requestId: newRequestId(), args: { world, ...args } });
const edit = (world: string, command: Record<string, unknown>): Promise<Record<string, unknown>> => voxel('editVoxels', world, { command: { v: 8, grid: 0, ...command } });
/** A shaft dug at (x, z): a small stroke, in the world's Hand edits layer. */
const dig = (x: number, z: number): Promise<Record<string, unknown>> => edit(HILLS.name, { kind: 'fill', min: [x, -3, z], max: [x + 3, -1, z + 3], mode: 'dig' });
const revisionOf = (world: string): number => readVoxelWorldManifest(worldDir(world)).revision;
const farRevision = (world: string): number => readFarCacheManifest(farCacheDir(projectDir, world)).revision;

const until = async (ok: () => boolean | Promise<boolean>, what: string): Promise<void> => {
  for (let i = 0; i < 4000; i++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`never: ${what}`);
};

/** The far route once (`settle`: the query's), its status and answer. */
async function farRoute(world: string, settle?: string): Promise<{ status: number; code: string | null; revision: number | null }> {
  const r = await fetch(`${worldUrl(world)}/far${settle === undefined ? '' : `?settle=${settle}`}`, { headers: auth });
  const json = (await r.json()) as { error?: { code: string }; manifest?: { revision: number } };
  return { status: r.status, code: json.error?.code ?? null, revision: json.manifest?.revision ?? null };
}
/** The far route until it answers the cache, everything it waits for built. */
const farBuilt = (world: string): Promise<void> => until(async () => (await farRoute(world)).status === 200, `world ${world}'s far cache`);

/** The backend's far jobs, each kind counted from now on (each still runs). */
function countJobs(): { builds: number; rebuilds: number } {
  const jobs = (worlds() as unknown as { farJobs: Record<'build' | 'rebuild', (...a: unknown[]) => unknown> }).farJobs;
  const counts = { builds: 0, rebuilds: 0 };
  for (const [name, count] of [['build', 'builds'], ['rebuild', 'rebuilds']] as const) {
    const real = jobs[name].bind(jobs);
    jobs[name] = (...a: unknown[]) => {
      counts[count]++;
      return real(...a);
    };
  }
  return counts;
}

/** Every file of a far cache but its manifest, its rebuilt store and its kept columns, by path. */
function cacheFiles(dir: string, sub = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of readdirSync(join(dir, sub), { withFileTypes: true })) {
    const rel = sub === '' ? e.name : `${sub}/${e.name}`;
    if (rel === FAR_REBUILT_FOLDER || rel === FAR_COLUMNS_FOLDER || rel === 'far.json' || rel === 'sea.bin') continue;
    if (e.isDirectory()) Object.assign(out, cacheFiles(dir, rel));
    else out[rel] = readFileSync(join(dir, rel)).toString('base64');
  }
  return out;
}

/** An editor of the project on the backend's WebSocket (`session`: the page loaded anew, of the same editor). */
async function editor(session = `sess-${randomBytes(16).toString('hex')}`): Promise<{ session: string; editing(world: string | null): Promise<void>; changeAt(world: string, revision: number): Promise<WorldChange>; changes(world: string): WorldChange[]; close(): void }> {
  const attach = (): Promise<Response> => fetch(`${base()}/api/v1/sessions`, { method: 'POST', headers: { ...auth, origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ projectId: PROJECT, sessionId: session, clientInfo: { kind: 'browser', label: 'held' } }) });
  // One editor a project: the last test's may still be closing.
  let est = await attach();
  await until(async () => est.status === 200 || (est = await attach()).status === 200, 'the editor connected');
  const { wsToken } = (await est.json()) as { wsToken: string };
  const ws = new WebSocket(`${base().replace('http', 'ws')}/api/v1/ws?sessionId=${session}&wsToken=${wsToken}`, { headers: { Origin: ORIGIN } });
  sockets.push(ws);
  const heard: Array<Record<string, unknown>> = [];
  ws.on('message', (data: Uint8Array) => heard.push(JSON.parse(new TextDecoder().decode(data)) as Record<string, unknown>));
  await new Promise<void>((ok, fail) => {
    ws.on('open', () => ok());
    ws.on('error', fail);
  });
  const pongs = (): number => heard.filter((e) => e['type'] === 'pong').length;
  const changes = (world: string): WorldChange[] => heard.filter((e) => e['type'] === 'voxelsChanged' && e['world'] === world) as unknown as WorldChange[];
  return {
    session,
    /** The world its edit mode is open on, heard by the backend once a frame sent after it is answered. */
    editing: async (world) => {
      const n = pongs();
      ws.send(JSON.stringify({ type: 'voxels.editing', world }));
      ws.send(JSON.stringify({ type: 'ping' }));
      await until(() => pongs() > n, 'the backend heard the editor');
    },
    changes,
    changeAt: async (world, revision) => {
      await until(() => changes(world).some((c) => c.revision === revision), `the feed's change at revision ${revision}`);
      return changes(world).find((c) => c.revision === revision)!;
    },
    close: () => ws.close(),
  };
}

/** What the reader asks of its streamer: near chunks read again, and far nodes read again, each call's chunks. */
interface Asked {
  readonly streamer: VoxelStreamer;
  readonly near: string[][];
  readonly far: string[][];
}
const keysOf = (cs: ReadonlyArray<ChunkCoord | readonly [number, number, number]>): string[] => cs.map((c) => ('cx' in c ? `${c.cx},${c.cy},${c.cz}` : c.join(','))).sort();
function asked(): Asked {
  const near: string[][] = [];
  const far: string[][] = [];
  const streamer = {
    refresh: (chunks: readonly ChunkCoord[]) => {
      near.push(keysOf(chunks));
      return 1;
    },
    far: { refresh: (chunks: readonly ChunkCoord[]) => far.push(keysOf(chunks)) },
  };
  return { streamer: streamer as unknown as VoxelStreamer, near, far };
}

/** A world opened as a page opens one, its far field read (its pool's workers are stand-ins: nothing here is decoded). */
async function reader(world: string): Promise<{ world: RangeWorld; views: FarView[] } & Asked> {
  const w = await RangeWorld.open({ url: worldUrl(world), headers: auth, workerUrl: 'stand-in.js', workers: 1 });
  readers.push(w);
  const views: FarView[] = [];
  w.onFarView = (v) => views.push(v);
  await w.far.index();
  return { world: w, views, ...asked() };
}

/** Chunks the page holds beside those a change names: read again only when a whole world is. */
const ELSEWHERE: ChunkCoord[] = [{ cx: 4, cy: -1, cz: -4 }, { cx: 4, cy: 0, cz: -4 }];

/** A cell's role in a chunk read. */
function roleIn(r: RegionChunkRead, x: number, y: number, z: number): number {
  const bytes = regionChunkCodecBytes(grid, r, decompress);
  if (bytes === null) return VOXEL_ROLE.air;
  const s = createWorldStore(grid);
  s.decodeChunk(r.cx, r.cy, r.cz, bytes);
  return s.voxelAt(x, y, z, { material: 0, role: 0, shape: 0, wetness: 0 }).role;
}

beforeAll(async () => {
  // The readers' pools start module workers; nothing is derived here, so a stand-in answers nothing.
  vi.stubGlobal('Worker', class {
    postMessage(): void {}
    addEventListener(): void {}
    terminate(): void {}
  });
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-far-held-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8612', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Far held').ok).toBe(true);
  projectDir = backend._test.service.projectDir(PROJECT)!;
  const hills = createWorldStore(grid);
  flatGround(hills, -160, 160, -128, 128, 8, 0);
  writeVoxelWorld(worldDir(HILLS.name), { worldId: HILLS.id, edge: 32, layout: 'stacked', footprint: 512 }, hills);
  const isle = createWorldStore(grid);
  const air: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  flatGround(isle, 0, 80, 0, 80, 8, 0);
  flatGround(isle, 0, 512, 0, 512, 1, -12);
  for (let x = 32; x < 48; x++) for (let z = 32; z < 72; z++) for (let y = -5; y < 0; y++) isle.setVoxel(x, y, z, air);
  writeVoxelWorld(worldDir(ISLE.name), { worldId: ISLE.id, edge: 32, layout: 'stacked', footprint: 512 }, isle);
  for (const [materialId, id, use] of [['rock', ROCK, 'terrain'], ['water', WATER, 'liquid']] as const) await cmd('setMaterial', { material: { materialId, name: materialId, shader: 'standard', params: {}, textures: {}, voxel: { id, use } } });
  for (const world of [HILLS.name, ISLE.name]) {
    await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: world, components: { voxelWorld: { world, ...(world === ISLE.name ? { sea: SEA } : {}) } } });
    // A height layer added makes the world a stack, its Hand edits layer with it.
    await voxel('addVoxelLayer', world, { kind: 'height', name: 'Raises' });
  }
}, 120_000);

afterAll(async () => {
  for (const s of sockets) s.close();
  for (const w of readers) w.pool.close();
  vi.unstubAllGlobals();
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('strokes into a layered world and its distant view', () => {
  it('read again by the chunks they name, their far cache rebuilt under them and never whole, equal to one built from scratch', async () => {
    await farBuilt(HILLS.name);
    const ed = await editor();
    const page = await reader(HILLS.name);
    const counts = countJobs();
    // A small stroke is written in two steps, the layer's and the compile's: one change, from the revision before both.
    const small = await dig(3, 3);
    expect((small['revision'] as number) - (small['before'] as number)).toBe(2);
    const told = await ed.changeAt(HILLS.name, small['revision'] as number);
    expect(told.before).toBe(small['before']);
    expect(await page.world.follow(page.streamer, told, () => ELSEWHERE)).toEqual({ kind: 'applied' });
    expect(page.near).toEqual([keysOf(small['chunks'] as Array<[number, number, number]>)]);
    await page.world.farCurrent();
    expect(page.far).toEqual(page.near);
    expect(counts).toEqual({ builds: 0, rebuilds: 1 });

    // A stroke over more columns than a command compiles: its batches come after the answer, each a change of its own.
    const wide = await edit(HILLS.name, { kind: 'fill', min: [-160, -1, -128], max: [159, -1, 127], mode: 'paint', voxel: { material: ROCK, role: VOXEL_ROLE.terrain, wetness: 0 } });
    expect((wide['layers'] as { queued: number }).queued).toBe(80);
    await worlds().layers.settled(PROJECT, HILLS.name);
    await ed.changeAt(HILLS.name, revisionOf(HILLS.name));
    for (const c of ed.changes(HILLS.name)) expect((await page.world.follow(page.streamer, c, () => ELSEWHERE)).kind, `revision ${c.revision}`).toBe(c.revision <= told.revision ? 'old' : 'applied');
    // A layer renamed moves the revision and no cell; the wide stroke undone goes through its batches again.
    const layers = readVoxelWorldManifest(worldDir(HILLS.name)).layers!;
    await voxel('setVoxelLayer', HILLS.name, { layer: layers.at(-1)!.id, name: 'Named again' });
    await cmd('undo', {});
    await cmd('undo', {});
    await worlds().layers.settled(PROJECT, HILLS.name);
    await farBuilt(HILLS.name);
    expect(farRevision(HILLS.name)).toBe(revisionOf(HILLS.name));
    expect(counts.builds, 'never whole').toBe(0);
    const scratch = join(root, 'scratch');
    await buildFarCache(worldDir(HILLS.name), scratch);
    expect(cacheFiles(farCacheDir(projectDir, HILLS.name))).toEqual(cacheFiles(scratch));
    ed.close();
  }, 180_000);

  it('waits while an edit mode is open: the strokes show near the camera, and the distant view follows once, when asked for or when the mode is left', async () => {
    await farBuilt(HILLS.name);
    const ed = await editor();
    const page = await reader(HILLS.name);
    await ed.editing(HILLS.name);
    const counts = countJobs();
    const start = revisionOf(HILLS.name);
    const stroke = async (x: number, z: number): Promise<string[]> => {
      const r = await dig(x, z);
      const c = await ed.changeAt(HILLS.name, r['revision'] as number);
      expect(await page.world.follow(page.streamer, c, () => ELSEWHERE)).toEqual({ kind: 'applied' });
      return keysOf(c.chunks);
    };
    const strokes = [await stroke(-100, 40), await stroke(-60, 40), await stroke(40, -70), await stroke(100, 80)];
    expect(page.near, 'the ground under each stroke, at once').toEqual(strokes);
    // The page asks for the far nodes after its strokes and hears that they wait; so does whoever asks for the cache as it is.
    await until(() => page.views.length > 0, 'the page heard that the distant view waits');
    expect(page.views).toEqual(['held']);
    expect(await farRoute(HILLS.name, 'unheld')).toEqual({ status: 202, code: 'far_cache_held', revision: null });
    expect(await farRoute(HILLS.name, 'soon')).toMatchObject({ status: 400, code: 'invalid_request' });
    expect([counts, page.far, farRevision(HILLS.name)]).toEqual([{ builds: 0, rebuilds: 0 }, [], start]);

    // Asked for with the mode still open: everything so far in one rebuild, and the strokes after it wait again.
    await page.world.farCurrent();
    expect(page.views).toEqual(['held', 'updating', 'current']);
    expect(page.far).toEqual([[...new Set(strokes.flat())].sort()]);
    expect([counts, farRevision(HILLS.name)]).toEqual([{ builds: 0, rebuilds: 1 }, revisionOf(HILLS.name)]);
    const more = [...(await stroke(-20, -20)), ...(await stroke(60, 20))].sort();
    await until(() => page.views.length > 3, 'the page heard that the distant view waits again');
    expect((await farRoute(HILLS.name, 'unheld')).code).toBe('far_cache_held');
    expect(counts.rebuilds).toBe(1);

    // Left: one rebuild more, read by the page with no one asking.
    await ed.editing(null);
    await until(() => page.far.length === 2, 'the far nodes read again after the mode was left');
    expect(page.far[1]).toEqual(more);
    expect(page.views).toEqual(['held', 'updating', 'current', 'held', 'current']);
    expect([counts, farRevision(HILLS.name)]).toEqual([{ builds: 0, rebuilds: 2 }, revisionOf(HILLS.name)]);
    const scratch = join(root, 'scratch-held');
    await buildFarCache(worldDir(HILLS.name), scratch);
    expect(cacheFiles(farCacheDir(projectDir, HILLS.name))).toEqual(cacheFiles(scratch));
    ed.close();
  }, 180_000);

  it('waits for no editor that is gone: its page closed or loaded anew with the mode open, what waited is built', async () => {
    await farBuilt(HILLS.name);
    const waits = async (): Promise<boolean> => (await farRoute(HILLS.name, 'unheld')).code === 'far_cache_held';
    const ed = await editor();
    await ed.editing(HILLS.name);
    await dig(-140, -100);
    expect(await waits()).toBe(true);
    // The page loaded anew connects as the same editor, with no mode open yet.
    const again = await editor(ed.session);
    await until(async () => !(await waits()), 'followed after the page was loaded anew');
    expect(farRevision(HILLS.name)).toBe(revisionOf(HILLS.name));
    // It opens the mode again; the first page's socket ending late lets go of nothing.
    await again.editing(HILLS.name);
    await dig(-140, -60);
    ed.close();
    expect(await waits()).toBe(true);
    // An edit mode on another world: this one is let go of.
    await again.editing(ISLE.name);
    expect((await farRoute(HILLS.name, 'unheld')).status).toBe(200);
    await again.editing(HILLS.name);
    await dig(-140, -20);
    expect(await waits()).toBe(true);
    again.close();
    await until(async () => !(await waits()), 'followed after the page was closed');
    expect(farRevision(HILLS.name)).toBe(revisionOf(HILLS.name));
  }, 120_000);

  it('a structure: its far nodes read again after a hand edit of its cells, and where it stood and stands after a move', async () => {
    const ed = await editor();
    const made = await cmd('createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'House', transform: { position: [-40, 0, -40] }, components: { voxelStructure: HOUSE } });
    const house = String(made['createdId']);
    await farBuilt(HILLS.name);
    const page = await reader(HILLS.name);
    const place = page.world.placements[0]!;
    expect(page.world.placements).toHaveLength(1);
    // The house's cells, 8 m × 6 m at (-40 m, -40 m): over world cells x, z -80 … -64 and -80 … -68.
    const at = { minX: -80, minY: 0, minZ: -80, maxX: -65, maxY: 5, maxZ: -69 };
    const dug = await voxel('editVoxels', HILLS.name, { command: { v: 8, grid: place.gridId, kind: 'fill', min: [2, 1, 0], max: [5, 3, 1], mode: 'dig' } });
    const c = await ed.changeAt(HILLS.name, dug['revision'] as number);
    expect(c.chunks, 'no chunk of the world grid').toEqual([]);
    expect(await page.world.follow(page.streamer, c, () => ELSEWHERE)).toEqual({ kind: 'applied' });
    await page.world.farCurrent();
    expect(page.near).toEqual([]);
    expect(page.far).toHaveLength(1);
    expect(page.far[0]).toEqual(expect.arrayContaining(keysOf(farNodeSamples(at, grid))));

    // Moved 100 m along x: the page places the grid where the object is now.
    await cmd('setTransform', { entityId: house, transform: { position: [60, 0, -40] } });
    const now: PlacedGrid = { ...place, position: [60, place.position[1], place.position[2]] };
    page.world.placeGrids(page.streamer, [now]);
    await page.world.farCurrent();
    const there = { ...at, minX: at.minX + 200, maxX: at.maxX + 200 };
    expect(page.far).toHaveLength(2);
    expect(page.far[1]).toEqual(expect.arrayContaining([...keysOf(farNodeSamples(at, grid)), ...keysOf(farNodeSamples(there, grid))]));
    // Placed again as it stands: nothing to read.
    page.world.placeGrids(page.streamer, [now]);
    await page.world.farCurrent();
    expect(page.far).toHaveLength(2);
    ed.close();
  }, 120_000);
});

describe('the sea round the camera of a layered world', () => {
  /** The pit's chunk past the one the channel is dug in, and a chunk of the open sea. */
  const PIT = { cx: 1, cy: -1, cz: 2 };
  const OPEN = { cx: 3, cy: -1, cz: 1 };

  it('ground read before the sea is known is read again with it, where it reaches', async () => {
    const paused = await fetch(`${worldUrl(ISLE.name)}/far/bake`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ run: false }) });
    expect(paused.status).toBeLessThan(300);
    // The far cache is not built, and with it the sea's mask is not: the page draws its ground meanwhile.
    const w = await RangeWorld.open({ url: worldUrl(ISLE.name), headers: auth, workerUrl: 'stand-in.js', workers: 1 });
    readers.push(w);
    const page = asked();
    w.streamedBy(page.streamer);
    const land = { cx: 0, cy: -1, cz: 0 };
    const [dry] = await w.source.read([OPEN, land]);
    expect(roleIn(dry!, 100, -10, 40)).toBe(VOXEL_ROLE.air);
    expect(page.near).toEqual([]);
    const resumed = await fetch(`${worldUrl(ISLE.name)}/far/bake`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ run: true }) });
    expect(resumed.status).toBeLessThan(300);
    await w.far.index();
    expect(page.near, 'the open sea\'s chunk, not the land\'s').toEqual([keysOf([OPEN])]);
    const [wet] = await w.source.read([OPEN]);
    expect(roleIn(wet!, 100, -10, 40)).toBe(VOXEL_ROLE.liquid);
  }, 120_000);

  it('let into a pit by a stroke: shown at once, with the distant view still waiting for the edit mode', async () => {
    await farBuilt(ISLE.name);
    const ed = await editor();
    const page = await reader(ISLE.name);
    page.world.streamedBy(page.streamer);
    const [before] = await page.world.source.read([PIT]);
    expect(roleIn(before!, 38, -5, 68), 'the pit is dry').toBe(VOXEL_ROLE.air);
    await ed.editing(ISLE.name);
    const start = farRevision(ISLE.name);
    // A channel from the pit (x 32 … 47) through the shore (x 79) into the sea, in chunk row cz 1; the pit runs on into cz 2.
    const dug = await edit(ISLE.name, { kind: 'fill', min: [47, -5, 40], max: [81, -1, 41], mode: 'dig' });
    const c = await ed.changeAt(ISLE.name, dug['revision'] as number);
    expect(keysOf(c.water!.chunks), 'the change names the pit\'s chunk the stroke did not touch').toContain(keysOf([PIT])[0]);
    expect(c.water!.parts & DERIVED_PART.liquid).toBe(DERIVED_PART.liquid);
    // The mask beside the far cache is the sea's as it is now; the far cache itself waits.
    const mask = readSeaMask(farCacheDir(projectDir, ISLE.name))!;
    expect(seaMaskAt(mask, seaColumnOf(38), seaColumnOf(68))).toBe(true);
    expect(Array.from(mask.bits)).toEqual(Array.from(worldSeaMask(new FarWorldSource(worldDir(ISLE.name)), SEA)!.mask.bits));
    expect(farRevision(ISLE.name)).toBe(start);
    expect(await page.world.follow(page.streamer, c, () => ELSEWHERE)).toEqual({ kind: 'applied' });
    // Read with the stroke, and again once the page has the new mask.
    await until(() => page.near.length === 2, 'the water\'s chunks read again with the sea\'s new mask');
    expect(page.near[0]).toEqual(keysOf(c.chunks));
    expect(page.near[1]).toEqual(keysOf(c.water!.chunks));
    const [after] = await page.world.source.read([PIT]);
    expect(roleIn(after!, 38, -5, 68), 'the sea in the pit').toBe(VOXEL_ROLE.liquid);
    expect((await farRoute(ISLE.name, 'unheld')).code).toBe('far_cache_held');
    expect(page.far).toEqual([]);
    // The mode left, the far water is there too: equal to a cache built from scratch with that sea.
    await ed.editing(null);
    await page.world.farCurrent();
    const scratch = join(root, 'scratch-isle');
    await buildFarCache(worldDir(ISLE.name), scratch, { sea: { spec: SEA, mask } });
    expect(cacheFiles(farCacheDir(projectDir, ISLE.name))).toEqual(cacheFiles(scratch));
    ed.close();
  }, 120_000);
});
