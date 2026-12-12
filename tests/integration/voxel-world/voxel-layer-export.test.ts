/**
 * What a layered world gives Play and an export, against a real backend over HTTP with its worlds on disk. A world
 * made a stack (a height layer added), dug and painted on its Hand edits layer in batches the compile writes later:
 * the export settles the compile first and ships its compiled regions, and no file of the stack (layer files, caches,
 * the compiled keys) is among the export's files; a second project's world written plainly with the same cells, no
 * layers, ships the same region files byte for byte. Play's start ring: the ring round the compile's focus is
 * compiled once `startRingReady` answers; Play's locator serves the compiled regions and no layer path.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createDenseChunk, createWorldStore, valueMaterial, valueOf, VOXEL_ROLE, type VoxelRecord, type VoxelStoreCandidate } from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { readVoxelWorldManifest, RegionWorld, writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8561';
const TOKEN = 'layer-export-token';
const PLAIN_TOKEN = 'layer-export-plain-token';
const ADMIN = 'layer-export-admin-token';
const LAYERED = 'layered';
const PLAIN = 'plain';
const WORLD = 'vale';
const WORLD_ID = '5c6d7e8f90a1b2c3d4e5f60718293a4b';
const PAINT = 9;
const grid = chunkGrid(32);
const air: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
const opts = { grid, worldId: hexToBytes(WORLD_ID), layout: 'stacked' as const, footprint: 512 as const, gridId: 0 };

let backend: Backend;
let teardown: () => Promise<void>;
let root = '';
let exportRoot = '';

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const dirOf = (project: string): string => join(backend._test.service.projectDir(project)!, 'voxels', WORLD);
const post = async (project: string, token: string, body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${project}/commands`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const cmd = async (project: string, token: string, op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const revision = (await post(project, token, { op: 'queryProject', projectId: project, args: {} })).json['revision'] as number;
  return post(project, token, commandEnvelope(op, project, revision, args, null));
};
const voxel = (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post(LAYERED, TOKEN, { op, projectId: LAYERED, requestId: `req-${randomBytes(16).toString('hex')}`, args: { world: WORLD, ...args } });
const edit = (command: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => voxel('editVoxels', { command: { v: 8, grid: 0, ...command } });

/** Every file under a folder, by path relative to it. */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(join(dir, e.name)).map((f) => join(e.name, f)) : [e.name]));
}
const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');
const compiledStore = async (dir: string): Promise<VoxelStoreCandidate> => (await RegionWorld.open(join(dir, 'grid-0'), { ...opts, prefix: 'r' }, readVoxelWorldManifest(dir).regions)).world.store;

async function exported(project: string): Promise<{ out: string; digests: Set<string> }> {
  const r = await fetch(`${base()}/api/v1/admin/projects/${project}/export`, { method: 'POST', headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' }, body: '{}' });
  const json = (await r.json()) as { outputDir?: string };
  expect(r.status, JSON.stringify(json)).toBe(200);
  const out = join(exportRoot, String(json.outputDir));
  return { out, digests: new Set(filesUnder(join(out, 'content', 'sha256'))) };
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-layer-export-'));
  exportRoot = join(root, 'exports');
  const tb = await createTestBackend({
    dataRoot: join(root, 'data'),
    authoringOrigin: ORIGIN,
    previewOrigin: 'http://127.0.0.1:8562',
    authoringOrigins: [ORIGIN],
    tokens: [
      { token: TOKEN, scope: `authoring:${LAYERED}` },
      { token: PLAIN_TOKEN, scope: `authoring:${PLAIN}` },
      { token: ADMIN, scope: 'admin' },
    ],
    exportRoot,
    engineRoot: REPO,
  });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(LAYERED, 'Layered').ok).toBe(true);
  expect(backend._test.service.createProject(PLAIN, 'Plain').ok).toBe(true);
  // Flat ground 6 m deep, its top cell at y -1, over x [-320, 320) z [-64, 64) cells: 640 m wide, several regions.
  const s = createWorldStore(grid);
  flatGround(s as never, -320, 320, -64, 64, 12, 0);
  writeVoxelWorld(dirOf(LAYERED), { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s as never);
  const made = await cmd(LAYERED, TOKEN, 'createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Vale', components: { voxelWorld: { world: WORLD } } });
  expect(made.status, JSON.stringify(made.json)).toBe(200);
}, 60_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('a layered world in Play and an export', () => {
  it("Play's start ring is compiled before it answers, and Play's locator serves no layer file", async () => {
    expect((await voxel('addVoxelLayer', { kind: 'height', name: 'Hills' })).status).toBe(200);
    await backend._test.voxelWorlds.layers.settled(LAYERED, WORLD);
    // The Scene view's camera at the world's east end: a world-wide paint is compiled from there outwards, in batches.
    await backend._test.voxelWorlds.layers.focus(LAYERED, WORLD, [300, 0]);
    const wide = await edit({ kind: 'fill', min: [-320, -1, -64], max: [319, -1, 63], mode: 'paint', voxel: { material: PAINT, role: VOXEL_ROLE.terrain, wetness: 0 } });
    expect(wide.status, JSON.stringify(wide.json)).toBe(200);
    // All 80 of the world's columns queued; the ring round the camera holds 20 of them.
    expect((wide.json['layers'] as { queued: number }).queued).toBe(80);
    await backend._test.voxelWorlds.layers.startRingReady(LAYERED, WORLD);
    // Every column of the ring round the camera's column (x 9, z 0; 4 columns each way) holds the paint now.
    const ring = await compiledStore(dirOf(LAYERED));
    for (let cx = 5; cx <= 9; cx++) for (let cz = -2; cz <= 1; cz++) expect(valueMaterial(valueOf(ring.voxelAt(cx * 32 + 5, -1, cz * 32 + 5, { ...air }))), `column ${cx},${cz}`).toBe(PAINT);
    // Play's locator: the compiled regions are served, nothing of the stack is.
    const published = backend._test.playContent.publish({ playSessionId: `play-${'b'.repeat(32)}`, projectId: LAYERED, revision: 0, snapshotId: 'snap', buildId: 'd'.repeat(64), contentDigest: 'e'.repeat(64), manifestBytes: new Uint8Array(0), artifacts: [], voxelWorlds: [WORLD] });
    expect(published.ok).toBe(true);
    const locator = `http://127.0.0.1:${backend.portPreview}/play-content/${published.ok ? published.contentId : ''}/voxels/${WORLD}`;
    const region = readVoxelWorldManifest(dirOf(LAYERED)).regions[0]!;
    expect((await fetch(`${locator}/regions/${region}`)).status).toBe(200);
    const layerFiles = filesUnder(join(dirOf(LAYERED), 'layers'));
    expect(layerFiles.length).toBeGreaterThan(0);
    for (const f of [`layers/${layerFiles[0]!}`, 'compiled.json', `regions/../layers/${layerFiles[0]!}`]) expect((await fetch(`${locator}/${f}`)).status, f).not.toBe(200);
  }, 120_000);

  it('an export settles the compile, ships its compiled regions and no file of the stack, the same bytes as the same voxels without layers', async () => {
    const dir = dirOf(LAYERED);
    // A dig in batches still being compiled when the export is asked for.
    const dig = await edit({ kind: 'fill', min: [-300, -2, -60], max: [300, -1, -40], mode: 'dig' });
    expect(dig.status, JSON.stringify(dig.json)).toBe(200);
    expect((dig.json['layers'] as { queued: number }).queued).toBeGreaterThan(16);
    const layered = await exported(LAYERED);
    expect((await backend._test.voxelWorlds.layers.settled(LAYERED, WORLD))!.pending).toEqual({ columns: 0, regions: 0 });
    // The compiled grid holds the dig and the paint, and every region it lists shipped.
    const s = await compiledStore(dir);
    expect(valueOf(s.voxelAt(0, -1, -50, { ...air }))).toBe(0);
    expect(valueMaterial(valueOf(s.voxelAt(0, -1, 0, { ...air })))).toBe(PAINT);
    const m = readVoxelWorldManifest(dir);
    expect(m.layers!.length).toBeGreaterThan(1);
    for (const name of m.regions) expect(layered.digests.has(sha(join(dir, 'grid-0', name))), name).toBe(true);
    // Nothing of the stack: no layer file, no compile cache, no compiled keys among the shipped bytes, nor by name.
    const stack = [...filesUnder(join(dir, 'layers')).map((f) => join(dir, 'layers', f)), join(dir, 'compiled.json')];
    const cache = join(backend._test.service.projectDir(LAYERED)!, '.cache');
    stack.push(...filesUnder(cache).filter((f) => f.includes('layer')).map((f) => join(cache, f)));
    expect(stack.length).toBeGreaterThan(2);
    for (const f of stack) expect(layered.digests.has(sha(f)), relative(dir, f)).toBe(false);
    const named = filesUnder(layered.out).filter((f) => /(^|\/)layers\/|compiled\.json|\.vxc$/.test(f));
    expect(named).toEqual([]);
    // The manifest the export ships names no layer.
    const shipped = await backend._test.voxelWorlds.shippedFiles(LAYERED, WORLD);
    expect(shipped.ok).toBe(true);
    if (!shipped.ok) return;
    expect('layers' in shipped.world).toBe(false);

    // The same cells written plainly into another project's world of the same id, no layers: the same region files.
    const plainDir = dirOf(PLAIN);
    const copy = createWorldStore(grid);
    const src = await compiledStore(dir);
    const chunk = createDenseChunk(grid);
    for (let cx = -10; cx < 10; cx++) for (let cy = -2; cy < 2; cy++) for (let cz = -2; cz < 2; cz++) if (src.exportChunk(cx, cy, cz, chunk)) copy.importChunk(cx, cy, cz, chunk);
    writeVoxelWorld(plainDir, { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, copy as never);
    expect(readVoxelWorldManifest(plainDir).layers).toBeUndefined();
    const made = await cmd(PLAIN, PLAIN_TOKEN, 'createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Vale', components: { voxelWorld: { world: WORLD } } });
    expect(made.status, JSON.stringify(made.json)).toBe(200);
    const plain = await backend._test.voxelWorlds.shippedFiles(PLAIN, WORLD);
    expect(plain.ok).toBe(true);
    if (!plain.ok) return;
    expect(plain.files.map((f) => [f.name, f.digest, f.byteLength])).toEqual(shipped.files.map((f) => [f.name, f.digest, f.byteLength]));
    const plainExport = await exported(PLAIN);
    for (const f of shipped.files) expect(plainExport.digests.has(f.digest), f.name).toBe(true);
    rmSync(layered.out, { recursive: true, force: true });
    rmSync(plainExport.out, { recursive: true, force: true });
  }, 240_000);
});
