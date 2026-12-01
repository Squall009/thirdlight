/**
 * A liquid-only change builds only the far liquid channel of its nodes, against a real backend over HTTP (its far
 * jobs in their worker), a project and its world on disk (flat ground with its top at −1.5 m): a pit dug in the
 * ground rebuilds the far nodes and their bricks as before, with the channel; water filled into the pit (air to
 * liquid, the stroke feeding the liquid part alone) and its undo rebuild the channel of the node holding the pit's
 * surface and no node and no brick: every `L` and `B` file of the cache keeps its bytes, the `Q` file changes, and the
 * channel reads the water at its surface (the pit's water 0.5 m under the ground's top), its file served by the far
 * route and by Play's, and none after the undo.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createWorldStore, FAR_MIN_LEVEL, VOXEL_ROLE } from '@thirdlight/voxel';
import { farCacheDir, farCacheFiles, FarCacheReader, readFarCacheManifest, readVoxelWorldManifest, writeVoxelWorld, type VoxelWorlds } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope } from '../../support/commands';

const ORIGIN = 'http://127.0.0.1:8531';
const TOKEN = 'far-liquid-token';
const PROJECT = 'farliquid';
const WORLD = 'pond';
const WORLD_ID = '2e1f0d3c4b5a69788796a5b4c3d2e1f0';
const grid = chunkGrid(32);
const WATER = Object.freeze({ materialId: 'far-liquid-water', name: 'Water', shader: 'standard', params: { color: '#2a5fc0' }, textures: {}, voxel: { id: 4012, use: 'liquid' } });
/** Tries of the far route, 100 ms apart. */
const FAR_TRIES = 600;

let root = '';
let backend: Backend;
let teardown: () => Promise<void>;
let worldDir = '';
let farDir = '';
const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const auth = { authorization: `Bearer ${TOKEN}` };
const post = async (body: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (await r.json()) as Record<string, unknown>;
};
const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} }))['revision'] as number;
const cmd = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => post(commandEnvelope(op, PROJECT, op === 'editVoxels' ? undefined : await revision(), args, 'voxel-far-liquid'));
const worlds = (): VoxelWorlds => (backend._test as unknown as { voxelWorlds: VoxelWorlds }).voxelWorlds;

/** The far route until it answers the cache. */
async function farReady(): Promise<void> {
  for (let i = 1; i <= FAR_TRIES; i++) {
    const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/voxels/${WORLD}/far`, { headers: auth });
    await r.arrayBuffer();
    if (r.status === 200) return;
    await new Promise((ok) => setTimeout(ok, 100));
  }
  throw new Error('the far route never answered the cache');
}

/** Each far cache file's hash, by its path in the cache. */
function hashes(): Map<string, string> {
  return new Map(farCacheFiles(farDir).map((f) => [f, createHash('sha256').update(readFileSync(join(farDir, f))).digest('hex')]));
}

/** The command applied, then the far follow's rebuild of it (what the far cache's rebuild answered). */
async function applied(op: string, args: Record<string, unknown>): Promise<{ nodes: number; bricks?: unknown; liquid?: { nodes: number; files: readonly string[]; chunks: number } }> {
  const r = await cmd(op, args);
  expect(r['ok'], `${op}: ${JSON.stringify(r).slice(0, 300)}`).toBe(true);
  const settled = await worlds().farSettled(PROJECT, WORLD);
  expect(settled !== null && !('stale' in settled), JSON.stringify(settled)).toBe(true);
  expect(readFarCacheManifest(farDir).revision).toBe(readVoxelWorldManifest(worldDir).revision);
  return settled as { nodes: number; bricks?: unknown; liquid?: { nodes: number; files: readonly string[]; chunks: number } };
}

/** The pit's surface column in the channel of the node holding it (null: no liquid on top there). */
function pitColumn(): { height: number; material: number } | null {
  // The pit's middle cell (8, 8) lies in 2 m column (2, 2) of level-2 node (0, -1, 0), whose bottom is row −128.
  const c = new FarCacheReader(farDir).liquidChannel({ level: FAR_MIN_LEVEL, nx: 0, ny: -1, nz: 0 });
  if (c === null) return null;
  const at = 2 * 32 + 2;
  return c.material[at] === 0 ? null : { height: c.height[at]!, material: c.material[at]! };
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-far-liquid-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8532', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Far liquid').ok).toBe(true);
  worldDir = join(backend._test.service.projectDir(PROJECT)!, 'voxels', WORLD);
  farDir = farCacheDir(backend._test.service.projectDir(PROJECT)!, WORLD);
  const s = createWorldStore(grid);
  // Ground cells y −9 … −4 (its top at −1.5 m) over x, z −48 … 47.
  flatGround(s, -48, 48, -48, 48, 6, -3);
  writeVoxelWorld(worldDir, { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s);
  const made = await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Pond', components: { voxelWorld: { world: WORLD } } });
  expect(made['ok'], JSON.stringify(made)).toBe(true);
  expect((await cmd('setMaterial', { material: WATER }))['ok']).toBe(true);
}, 60_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('a liquid-only change and the far cache', () => {
  it('builds the channel of its nodes and no node or brick; a dug pit builds both', async () => {
    await farReady();
    expect(readFarCacheManifest(farDir).liquid, 'the whole build made the channel').toBeDefined();
    expect(pitColumn()).toBeNull();

    // A pit 4 cells deep (rows −7 … −4) over cells 4 … 11: the ground changed, the nodes and their bricks follow.
    const dug = await applied('editVoxels', { world: WORLD, command: { v: 5, grid: 0, kind: 'fill', min: [4, -7, 4], max: [11, -4, 11], mode: 'dig' } });
    expect(dug.nodes).toBeGreaterThan(0);
    expect(dug.bricks).toBeDefined();
    expect(pitColumn()).toBeNull();
    const before = hashes();

    // Water in the pit's lower three rows (its surface at row −4's bottom: −2 m, 0.5 m under the ground's top).
    const filled = await applied('editVoxels', { world: WORLD, command: { v: 5, grid: 0, kind: 'fill', min: [4, -7, 4], max: [11, -5, 11], mode: 'add', voxel: { material: WATER.voxel.id, role: VOXEL_ROLE.liquid, wetness: 0 } } });
    const after = hashes();
    const changed = [...after].filter(([f, h]) => before.get(f) !== h).map(([f]) => f);
    console.log(JSON.stringify({ dug: { nodes: dug.nodes, liquid: dug.liquid }, filled: { nodes: filled.nodes, liquid: filled.liquid }, changed }));
    expect(filled.nodes, 'no far node built again').toBe(0);
    expect(filled.bricks, 'no brick baked again').toBeUndefined();
    expect(filled.liquid?.nodes).toBeGreaterThan(0);
    expect(changed.filter((f) => f.startsWith('L') || f.startsWith('B')), 'every node and brick file as it was').toEqual([]);
    expect(changed.some((f) => f.startsWith('Q')), 'the channel written').toBe(true);
    // Row −4's bottom is 124 cells over the node's bottom (−128): 31 of its 2 m cells, 248 eighths.
    expect(pitColumn()).toEqual({ height: 248, material: WATER.voxel.id });
    // The channel's files are served as the cache's are: the authoring route and Play's.
    const q = changed.find((f) => f.startsWith('Q2/'))!;
    const authoring = await fetch(`${base()}/api/v1/projects/${PROJECT}/voxels/${WORLD}/far/${q}`, { headers: auth });
    expect(authoring.status).toBe(200);
    const bytes = new Uint8Array(await authoring.arrayBuffer());
    const set = backend._test.playContent.publish({ playSessionId: 'play-far-liquid', projectId: PROJECT, revision: await revision(), snapshotId: 'snap', buildId: 'build', contentDigest: 'd', manifestBytes: new Uint8Array(0), artifacts: [], voxelWorlds: [WORLD] });
    expect(set.ok).toBe(true);
    const play = await fetch(`http://127.0.0.1:${backend.portPreview}/play-content/${set.ok ? set.contentId : ''}/voxels/${WORLD}/far/${q}`);
    expect(play.status, "Play's route serves the channel's file").toBe(200);
    expect(new Uint8Array(await play.arrayBuffer())).toEqual(bytes);

    const undone = await applied('undo', {});
    expect(undone.nodes).toBe(0);
    expect(undone.bricks).toBeUndefined();
    expect([...hashes()].filter(([f, h]) => (f.startsWith('L') || f.startsWith('B')) && before.get(f) !== h)).toEqual([]);
    expect(pitColumn()).toBeNull();
  }, 180_000);
});
