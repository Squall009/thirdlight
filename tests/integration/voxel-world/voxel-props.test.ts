/**
 * Stamped objects' prop overlays through the commands, against a real
 * backend over HTTP with a project, its models and its voxel world on disk:
 * a stamped rock made, moved, scaled and deleted writes the overlay's chunks
 * it reaches and no other; undo and redo give the overlay's files back byte
 * for byte (written again from the records); the editor's composed read and
 * Play's are the same bytes, and an export's region file holds them; the far
 * build's nodes over the rock hold its material; a stroke never writes the
 * overlay; a table in a house turned 30° is written into the house's own
 * overlay on its lattice, kept off the walls, moves with the house unwritten
 * and goes back to the world's overlay through the door; a model's first
 * stamp makes its two materials in the same undo step; `stamp: false`
 * writes nothing; a model's `stampNoCollide` is stored as sent, cleared by
 * null and leaves the overlay as it was, and on an object with no collider
 * lists one Problems line until it has one; a refused overlay write is answered
 * beside the command, and the world's next overlay write rebuilds its overlay
 * whole from the records (the same cells as the same steps unrefused).
 */
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { hexToBytes } from '@thirdlight/shared';
import { chunkGrid, chunkOfKey, composedChunkCodec, createDenseChunk, createWorldStore, denseValue, exportOrAir, isCoverRole, RegionIndex, valueMaterial, valueRole, VOXEL_ROLE, type ChunkCoord, type RegionChunkRead } from '@thirdlight/voxel';
import { FarCacheReader, farCacheDir, openPropOverlay, readVoxelWorldManifest, RegionWorld, writeVoxelWorld, zstdDecompress, type VoxelWorlds } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { latticeChunkSource } from '../../../packages/editor/src/voxel-world/range-world';
import { rockGlb } from '../../../tools/voxel-bench/prop-stamp-models';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope } from '../../support/commands';

const ORIGIN = 'http://127.0.0.1:8521';
const TOKEN = 'props-token';
const PROJECT = 'props';
const WORLD = 'yard';
const WORLD_ID = '1f2e3d4c5b6a79889786a5b4c3d2e1f0';
const grid = chunkGrid(32);
type Pt = [number, number];
const rect = (id: string, x0: number, z0: number, x1: number, z1: number): { id: string; points: Pt[] } => ({ id, points: [[x0, z0], [x1, z0], [x1, z1], [x0, z1]] });
const MAT = { wall: 10, floor: 14, roof: 13, foundation: 6, stair: 14 };
/** An 8 × 6 m house of one storey, its door on its first edge. */
const HOUSE = { world: WORLD, footprint: [rect('main', 0, 0, 16, 12)], storeys: 1, storeyHeight: 6, foundationDepth: 2, roof: { shape: 'gable', overhang: 1, axis: 'x' }, materials: MAT, openings: [{ id: 'door', polygon: 'main', edge: 0, storey: 0, at: 6, width: 3, height: 4, sill: 0 }], stairs: [] };
const yawQ = (deg: number): [number, number, number, number] => [0, Math.sin((deg * Math.PI) / 360), 0, Math.cos((deg * Math.PI) / 360)];

let root = '';
let backend: Backend;
let teardown: () => Promise<void>;
let worldDir = '';
let rockId = '';
let tableId = '';

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const auth = { authorization: `Bearer ${TOKEN}` };
const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const query = async (op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => (await post({ op, projectId: PROJECT, args })).json;
const revision = async (): Promise<number> => (await query('queryProject'))['revision'] as number;
const cmd = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), args, null));
const ok = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const r = await cmd(op, args);
  expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
  return r.json;
};
const lineStep = async (op: 'undo' | 'redo'): Promise<void> => {
  const r = await post(commandEnvelope(op, PROJECT, await revision(), {}, null));
  expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
};
const worlds = (): VoxelWorlds => (backend._test as unknown as { voxelWorlds: VoxelWorlds }).voxelWorlds;
/** The Problems lines of `stamp_pass_no_collider` naming an object, once `settled` holds of their count (the check runs a moment after a change). */
const passProblems = async (entityId: string, settled: (n: number) => boolean): Promise<string[]> => {
  let lines: string[] = [];
  for (let i = 0; i < 100; i++) {
    const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/problems`, { headers: auth });
    const all = ((await r.json()) as { problems: { code: string; message: string }[] }).problems;
    lines = all.filter((p) => p.code === 'stamp_pass_no_collider' && p.message.includes(`(${entityId})`)).map((p) => p.message);
    if (settled(lines.length)) return lines;
    await new Promise((res) => setTimeout(res, 50));
  }
  return lines;
};
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

/** Every file under a folder of the world (absent: empty), by its path from the world's folder, with its hash. */
function filesUnder(rel: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        // A grid's own overlay is its own folder, not the world grid's.
        if (rel === '' && e.name === 'props') continue;
        walk(p);
      } else out[relative(worldDir, p)] = sha(readFileSync(p));
    }
  };
  walk(join(worldDir, rel));
  return out;
}
/** The world folder's files, overlays included, and the manifest's lists (its revision moves with every write). */
function folderState(): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name !== 'world.json') out[relative(worldDir, p)] = sha(readFileSync(p));
    }
  };
  walk(worldDir);
  const m = readVoxelWorldManifest(worldDir);
  out['world.json:lists'] = JSON.stringify({ regions: m.regions, props: m.props ?? null, grids: m.grids });
  return out;
}

/** A lattice's overlay chunks as stored now: chunk key → its cells' values (only chunks holding a prop). */
async function overlayChunks(gridId: number): Promise<Map<string, number[]>> {
  const m = readVoxelWorldManifest(worldDir);
  const o = await openPropOverlay(worldDir, m, gridId);
  const out = new Map<string, number[]>();
  if (o === null) return out;
  const cells = createDenseChunk(grid);
  for (const key of o.store.chunkKeys()) {
    const c = chunkOfKey(grid, key);
    exportOrAir(o.store, c.cx, c.cy, c.cz, cells);
    const v = Array.from({ length: grid.cellsPerChunk }, (_, i) => denseValue(cells, i));
    if (v.some((x) => x !== 0)) out.set(`${c.cx},${c.cy},${c.cz}`, v);
  }
  return out;
}

/** The chunks whose cells differ between two overlay reads. */
function changedChunks(a: Map<string, number[]>, b: Map<string, number[]>): string[] {
  const out: string[] = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(k);
    const y = b.get(k);
    if (x === undefined || y === undefined || x.some((v, i) => v !== y[i])) out.push(k);
  }
  return out.sort();
}

/** The world chunks a box of world metres reaches. */
function chunksOfBox(min: readonly number[], max: readonly number[]): string[] {
  const out: string[] = [];
  const c = (v: number): number => Math.floor(v / 0.5 / grid.edge);
  for (let cx = c(min[0]!); cx <= c(max[0]!); cx++) for (let cy = c(min[1]!); cy <= c(max[1]!); cy++) for (let cz = c(min[2]!); cz <= c(max[2]!); cz++) out.push(`${cx},${cy},${cz}`);
  return out;
}

const modelId = async (name: string): Promise<string> => ((await query('queryAssets', { limit: 50, offset: 0 }))['assets'] as Array<{ assetId: string; kind: string; displayName?: string }>).find((a) => a.kind === 'model' && (a.displayName ?? a.assetId).toLowerCase().includes(name))!.assetId;
/** The project's content block as stored now (its asset records and materials). */
const content = (): { assets: Array<Record<string, unknown>>; materials?: Array<{ materialId: string; voxel?: { id: number; use: string } }> } => {
  const r = backend._test.service.readCapturedV3(PROJECT);
  if (!r.ok) throw new Error(r.error.code);
  return r.read.content as ReturnType<typeof content>;
};
const assetRecord = async (assetId: string): Promise<Record<string, unknown>> => content().assets.find((a) => a['assetId'] === assetId)!;
const materials = async (): Promise<Array<{ materialId: string; voxel?: { id: number; use: string } }>> => content().materials ?? [];

/** A world chunk read through a lattice's composed source (the editor's or Play's route). */
async function composedRead(url: string, headers: Record<string, string>, c: ChunkCoord): Promise<RegionChunkRead> {
  const info = (await (await fetch(url, { headers })).json()) as { manifest: { layout: 'stacked'; footprint: 512; worldId: string; edge: 32; revision: number }; files: Array<{ name: string; etag: string }>; props?: Array<{ name: string; etag: string }> };
  const s = latticeChunkSource({ base: url, worldId: hexToBytes(info.manifest.worldId), gridId: 0, grid, manifest: info.manifest, listed: new Map(info.files.map((f) => [f.name, f.etag])), props: new Map((info.props ?? []).map((f) => [f.name, f.etag])), headers });
  return (await s.source.read([c]))[0]!;
}

const readBytes = (r: RegionChunkRead): string => (r.kind === 'stored' ? sha(r.bytes) : r.kind === 'uniform' ? `u${r.value}` : r.kind);

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-props-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8522', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Props').ok).toBe(true);
  const dir = backend._test.service.projectDir(PROJECT)!;
  worldDir = join(dir, 'voxels', WORLD);
  const s = createWorldStore(grid);
  flatGround(s, -96, 96, -96, 96, 6, 0);
  writeVoxelWorld(worldDir, { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s);
  expect((await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Yard', components: { voxelWorld: { world: WORLD } } })).status).toBe(200);
  mkdirSync(join(dir, 'assets', 'props'), { recursive: true });
  // A rock 4 × 3 × 4 m (its `_COL` the same box) and a table 1.2 × 0.8 × 0.8 m.
  writeFileSync(join(dir, 'assets', 'props', 'rock.glb'), rockGlb([-2, 0, -2], [2, 3, 2], false, { min: [-2, 0, -2], max: [2, 3, 2] }));
  writeFileSync(join(dir, 'assets', 'props', 'table.glb'), rockGlb([-0.6, 0, -0.4], [0.6, 0.8, 0.4], false, { min: [-0.6, 0, -0.4], max: [0.6, 0.8, 0.4] }));
  expect((await cmd('importAssets', { folder: 'assets/props' })).status).toBe(200);
  await (backend._test as unknown as { modelBricks: { idle(): Promise<void> } }).modelBricks.idle();
}, 120_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('stamped objects through the commands', () => {
  it('makes a rock\'s first stamp materials in its own undo step, and writes its cells into the world\'s overlay alone', async () => {
    const rock = await modelId('rock');
    const before = folderState();
    const mats0 = await materials();
    const t0 = performance.now();
    const made = await ok('createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Rock', static: true, transform: { position: [8, 0, 8] }, model: { asset: { assetId: rock } } });
    const ms = performance.now() - t0;
    rockId = made['createdId'] as string;
    const props = made['props'] as { ms: number; resampled: number };
    console.info(`[props] create rock: command ${ms.toFixed(1)} ms, writer ${props.ms.toFixed(1)} ms over ${props.resampled} placements`);
    // Two plain terrain materials named after the model, the model's voxelStamp naming them.
    const mats1 = await materials();
    const added = mats1.filter((m) => !mats0.some((x) => x.materialId === m.materialId));
    expect(added.map((m) => m.materialId).sort()).toEqual(['mat-rock-cover', 'mat-rock-solid']);
    expect(added.every((m) => m.voxel?.use === 'terrain')).toBe(true);
    const stamp = (await assetRecord(rock))['voxelStamp'] as { solid: number; cover: number };
    expect(stamp).toEqual({ solid: added.find((m) => m.materialId === 'mat-rock-solid')!.voxel!.id, cover: added.find((m) => m.materialId === 'mat-rock-cover')!.voxel!.id });
    // Only the overlay changed: its chunks are the rock's box's, every cell a prop of the rock's solid material.
    const after = folderState();
    const changed = Object.keys(after).filter((k) => after[k] !== before[k]);
    expect(changed.filter((k) => !k.startsWith('props/') && k !== 'world.json:lists')).toEqual([]);
    const chunks = await overlayChunks(0);
    expect([...chunks.keys()].sort()).toEqual(chunksOfBox([6, 0, 6], [10, 3, 10]).filter((k) => chunks.has(k)).sort());
    expect(chunks.size).toBeGreaterThan(0);
    const values = [...chunks.values()].flat().filter((v) => v !== 0);
    expect(values.length).toBe(8 * 6 * 8);
    expect(values.every((v) => isCoverRole(valueRole(v)) && valueMaterial(v) === stamp.solid)).toBe(true);
    // One undo takes the rock, its cells and both materials back; a redo brings them again, byte for byte.
    await lineStep('undo');
    expect(folderState()).toEqual(before);
    expect((await materials()).length).toBe(mats0.length);
    expect((await assetRecord(rock))['voxelStamp']).toBeUndefined();
    await lineStep('redo');
    expect(folderState()).toEqual(after);
    expect((await assetRecord(rock))['voxelStamp']).toEqual(stamp);
  });

  it('moves and scales the rock: only the chunks it left and reaches change, and undo and redo give the files\' hashes back', async () => {
    const s0 = folderState();
    const c0 = await overlayChunks(0);
    const t0 = performance.now();
    const mv = await ok('setTransform', { entityId: rockId, transform: { position: [40, 0, 8] } });
    console.info(`[props] move rock: command ${(performance.now() - t0).toFixed(1)} ms, writer ${(mv['props'] as { ms: number }).ms.toFixed(1)} ms`);
    const s1 = folderState();
    const c1 = await overlayChunks(0);
    const reach = new Set([...chunksOfBox([6, 0, 6], [10, 3, 10]), ...chunksOfBox([38, 0, 6], [42, 3, 10])]);
    const moved = changedChunks(c0, c1);
    expect(moved.length).toBeGreaterThan(1);
    expect(moved.every((k) => reach.has(k))).toBe(true);
    await ok('setTransform', { entityId: rockId, transform: { scale: [2, 1, 1] } });
    const s2 = folderState();
    const c2 = await overlayChunks(0);
    expect(changedChunks(c1, c2).every((k) => new Set(chunksOfBox([36, 0, 6], [44, 3, 10])).has(k))).toBe(true);
    expect([...c2.values()].flat().filter((v) => v !== 0).length).toBe(16 * 6 * 8);
    // No region file of the ground moved: the overlay alone.
    for (const s of [s1, s2]) for (const k of Object.keys(s)) if (!k.startsWith('props/') && k !== 'world.json:lists') expect(s[k]).toBe(s0[k]);
    for (const want of [s1, s0]) {
      await lineStep('undo');
      expect(folderState()).toEqual(want);
    }
    for (const want of [s1, s2]) {
      await lineStep('redo');
      expect(folderState()).toEqual(want);
    }
  });

  it('reads a chunk through the editor\'s route and Play\'s as the same composed bytes, and an export ships them laid into its region file, no props folder', async () => {
    const c = { cx: Math.floor(80 / grid.edge), cy: 0, cz: Math.floor(16 / grid.edge) };
    const editor = await composedRead(`${base()}/api/v1/projects/${PROJECT}/voxels/${WORLD}`, auth, c);
    const set = backend._test.playContent.publish({ playSessionId: 'play-props', projectId: PROJECT, revision: await revision(), snapshotId: 'snap', buildId: 'build', contentDigest: 'd', manifestBytes: new Uint8Array(0), artifacts: [], voxelWorlds: [WORLD] });
    expect(set.ok).toBe(true);
    const play = await composedRead(`http://127.0.0.1:${backend.portPreview}/play-content/${set.ok ? set.contentId : ''}/voxels/${WORLD}`, {}, c);
    expect(editor.kind).toBe('stored');
    expect(readBytes(play)).toBe(readBytes(editor));
    // The composed cells hold the rock over the ground: its cells props, the ground under it kept.
    const cells = createDenseChunk(grid);
    const st = createWorldStore(grid);
    st.decodeChunk(c.cx, c.cy, c.cz, composedChunkCodec(grid, editor, { cx: c.cx, cy: c.cy, cz: c.cz, kind: 'air' }, zstdDecompress)!);
    st.exportChunk(c.cx, c.cy, c.cz, cells);
    const roles = new Set(Array.from({ length: grid.cellsPerChunk }, (_, i) => valueRole(denseValue(cells, i))));
    expect(roles.has(VOXEL_ROLE.prop)).toBe(true);
    // The export's files: the region holding the rock is the composed one; nothing of an overlay ships apart.
    const shipped = await worlds().shippedFiles(PROJECT, WORLD);
    expect(shipped.ok).toBe(true);
    if (!shipped.ok) return;
    expect(shipped.files.every((f) => !f.path.includes(`${WORLD}/props`) && !f.name.includes('/'))).toBe(true);
    const file = shipped.files.find((f) => f.name === 'r.0.0.0.vxr')!;
    const bytes = new Uint8Array(readFileSync(file.path));
    const index = RegionIndex.parse(bytes, { expect: { worldId: hexToBytes(WORLD_ID), gridId: 0, layout: 'stacked', grid, footprint: 512, rx: 0, ry: 0, rz: 0 } });
    const i = index.find(c.cx, c.cy, c.cz);
    const fromExport = composedChunkCodec(grid, index.read(i, bytes), { cx: c.cx, cy: c.cy, cz: c.cz, kind: 'air' }, zstdDecompress);
    expect(sha(fromExport!)).toBe(sha(composedChunkCodec(grid, editor, { cx: c.cx, cy: c.cy, cz: c.cz, kind: 'air' }, zstdDecompress)!));
  });

  it('builds the far field over the rock in its material, and follows it when the rock goes', async () => {
    const rock = await modelId('rock');
    const solid = ((await assetRecord(rock))['voxelStamp'] as { solid: number }).solid;
    for (let i = 0; i < 60; i++) {
      const f = await worlds().farInfo(PROJECT, WORLD);
      if (f.ok) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    const dir = farCacheDir(backend._test.service.projectDir(PROJECT)!, WORLD);
    const holds = (): boolean => {
      const reader = new FarCacheReader(dir);
      const cells = reader.node({ level: 2, nx: 0, ny: 0, nz: 0 });
      if (cells === null || typeof cells === 'number') return cells !== null && valueMaterial(cells) === solid;
      for (let i = 0; i < cells.material.length; i++) if (cells.material[i] === solid) return true;
      return false;
    };
    expect(holds()).toBe(true);
    await ok('setTransform', { entityId: rockId, transform: { position: [-40, 0, -40] } });
    await worlds().farSettled(PROJECT, WORLD);
    expect(holds()).toBe(false);
    await lineStep('undo');
    await worlds().farSettled(PROJECT, WORLD);
    expect(holds()).toBe(true);
  });

  it('never writes the overlay from a stroke', async () => {
    const props0 = filesUnder('props');
    const r = await post({ op: 'editVoxels', projectId: PROJECT, requestId: `req-${'a'.repeat(32)}`, args: { world: WORLD, command: { v: 2, grid: 0, kind: 'brush', shape: 'sphere', size: [3, 3, 3], points: [80, 0, 16], mode: 'dig', smooth: false } } });
    expect(r.status, JSON.stringify(r.json).slice(0, 300)).toBe(200);
    expect(((r.json['files'] ?? []) as Array<{ name: string }>).some((f) => f.name.includes('props/'))).toBe(false);
    expect(filesUnder('props')).toEqual(props0);
  });

  it('writes nothing for a model whose component says stamp: false, and makes no materials twice', async () => {
    const rock = await modelId('rock');
    const s0 = folderState();
    const m0 = (await materials()).length;
    const id = (await ok('createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Unstamped rock', transform: { position: [-20, 0, 20] }, model: { asset: { assetId: rock } } }))['createdId'] as string;
    await ok('setComponent', { entityId: id, component: 'model', value: { asset: { assetId: rock }, stamp: false } });
    const r = await ok('updateEntity', { entityId: id, static: true });
    expect(r['voxels']).toBeUndefined();
    expect(folderState()).toEqual(s0);
    // A second stamped rock of the same model: its cells, no new materials.
    await ok('createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Second rock', static: true, transform: { position: [-20, 0, -20] }, model: { asset: { assetId: rock } } });
    expect((await materials()).length).toBe(m0);
    expect(folderState()).not.toEqual(s0);
    for (let i = 0; i < 4; i++) await lineStep('undo');
    expect(folderState()).toEqual(s0);
  });

  it('sets and clears a model\'s stampNoCollide over HTTP: stored as sent, the same value no_change, and the overlay\'s cells as they were', async () => {
    const rock = await modelId('rock');
    const id = (await ok('createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Deck rock', static: true, transform: { position: [-20, 0, -40] }, model: { asset: { assetId: rock } } }))['createdId'] as string;
    const s0 = folderState();
    const model = async (): Promise<Record<string, unknown>> => ((await query('queryEntity', { entityId: id }))['entity'] as { components: { model: Record<string, unknown> } }).components.model;
    expect('stampNoCollide' in (await model())).toBe(false);
    await ok('setComponent', { entityId: id, component: 'model', value: { asset: { assetId: rock }, stampNoCollide: true } });
    expect(await model()).toEqual({ asset: { assetId: rock }, stampNoCollide: true });
    // Its cells are still stamped for light, the walk graph, the far colour and cover: the overlay is not written again.
    expect(folderState()).toEqual(s0);
    const same = await cmd('setComponent', { entityId: id, component: 'model', value: { asset: { assetId: rock }, stampNoCollide: true } });
    expect(same.status).not.toBe(200);
    expect((same.json['error'] as { code: string }).code).toBe('no_change');
    const bad = await cmd('setComponent', { entityId: id, component: 'model', value: { asset: { assetId: rock }, stampNoCollide: 1 } });
    expect(bad.status).not.toBe(200);
    // On with no collider of its own, bodies would fall through it: one Problems line naming it, gone once it has one.
    const lines = await passProblems(id, (n) => n === 1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('no collider');
    await ok('setComponent', { entityId: id, component: 'collider', value: { shape: { type: 'box', hx: 1, hy: 0.1, hz: 1 } } });
    expect(await passProblems(id, (n) => n === 0)).toEqual([]);
    await lineStep('undo');
    expect(await passProblems(id, (n) => n === 1)).toEqual(lines);
    // null clears it: absent again, as before it was set.
    await ok('setComponent', { entityId: id, component: 'model', value: { asset: { assetId: rock }, stampNoCollide: null } });
    expect('stampNoCollide' in (await model())).toBe(false);
    expect(folderState()).toEqual(s0);
    expect(await passProblems(id, (n) => n === 0)).toEqual([]);
    for (let i = 0; i < 3; i++) await lineStep('undo');
  });

  it('stamps a table in a house turned 30° into the house\'s own overlay, off its walls, moved with it unwritten, and back to the world\'s through the door', async () => {
    const table = await modelId('table');
    const house = (await ok('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'House', transform: { position: [-30, 0, 30], rotation: yawQ(30) }, components: { voxelStructure: HOUSE } }))['createdId'] as string;
    const gridId = ((await query('queryEntity', { entityId: house }))['entity'] as { components: { voxelStructure: { grid: number } } }).components.voxelStructure.grid;
    // The house's own cells: a wall column on its back edge (the side away from the door), the floor's top under it.
    const m = readVoxelWorldManifest(worldDir);
    const { world: g } = await RegionWorld.open(join(worldDir, `grid-${gridId}`), { grid, worldId: hexToBytes(WORLD_ID), layout: 'stacked', footprint: 512, gridId }, m.grids.find((x) => x.id === gridId)!.regions);
    const cells = createDenseChunk(grid);
    const wallAt = new Map<string, number>();
    let floorTop = -Infinity;
    for (const key of g.store.chunkKeys()) {
      const c = chunkOfKey(grid, key);
      exportOrAir(g.store, c.cx, c.cy, c.cz, cells);
      for (let i = 0; i < grid.cellsPerChunk; i++) {
        const v = denseValue(cells, i);
        const x = c.cx * 32 + (i >>> 10), y = c.cy * 32 + (i & 31), z = c.cz * 32 + ((i >>> 5) & 31);
        if (valueRole(v) === VOXEL_ROLE.floor || valueRole(v) === VOXEL_ROLE.foundation) floorTop = Math.max(floorTop, y);
        if (valueRole(v) === VOXEL_ROLE.wall) wallAt.set(`${x},${y},${z}`, v);
      }
    }
    const backZ = Math.max(...[...wallAt.keys()].map((k) => Number(k.split(',')[2])));
    // The table's middle in the room, its back half a metre into the back wall.
    const local = [4, (floorTop + 1) * 0.5, backZ * 0.5 - 0.15];
    const t0 = performance.now();
    const placed = await ok('createEntity', { sceneId: 'scene-main', kind: 'model', parentId: house, name: 'Table', static: true, transform: { position: local }, model: { asset: { assetId: table } } });
    console.info(`[props] place table in the house: command ${(performance.now() - t0).toFixed(1)} ms, writer ${(placed['props'] as { ms: number }).ms.toFixed(1)} ms over ${(placed['props'] as { resampled: number }).resampled} placements`);
    tableId = placed['createdId'] as string;
    const inGrid = await overlayChunks(gridId);
    expect(inGrid.size).toBeGreaterThan(0);
    const worldBefore = await overlayChunks(0);
    // In the grid's lattice: its cells where the table stands in the house's frame, some over wall cells in the overlay.
    const propCells: string[] = [];
    for (const [k, v] of inGrid) {
      const [cx, cy, cz] = k.split(',').map(Number) as [number, number, number];
      v.forEach((x, i) => {
        if (x !== 0) propCells.push(`${cx * 32 + (i >>> 10)},${cy * 32 + (i & 31)},${cz * 32 + ((i >>> 5) & 31)}`);
      });
    }
    const xs = propCells.map((p) => Number(p.split(',')[0]));
    expect(Math.min(...xs)).toBe(Math.floor((4 - 0.6) / 0.5));
    expect(Math.max(...xs)).toBe(Math.ceil((4 + 0.6) / 0.5) - 1);
    const overWall = propCells.filter((p) => wallAt.has(p));
    expect(overWall.length).toBeGreaterThan(0);
    // Composed (the grid's read as every reader sees it): no prop over a wall cell; the wall keeps them.
    const url = `${base()}/api/v1/projects/${PROJECT}/voxels/${WORLD}`;
    const info = (await (await fetch(url, { headers: auth })).json()) as { manifest: { layout: 'stacked'; footprint: 512; worldId: string; edge: 32 }; grids: Array<{ id: number; files: Array<{ name: string; etag: string }>; props?: Array<{ name: string; etag: string }> }> };
    const gi = info.grids.find((x) => x.id === gridId)!;
    const src = latticeChunkSource({ base: `${url}/grids/${gridId}`, worldId: hexToBytes(WORLD_ID), gridId, grid, manifest: info.manifest, listed: new Map(gi.files.map((f) => [f.name, f.etag])), props: new Map((gi.props ?? []).map((f) => [f.name, f.etag])), headers: auth });
    const st = createWorldStore(grid);
    for (const k of inGrid.keys()) {
      const [cx, cy, cz] = k.split(',').map(Number) as [number, number, number];
      const r = (await src.source.read([{ cx, cy, cz }]))[0]!;
      st.decodeChunk(cx, cy, cz, composedChunkCodec(grid, r, { cx, cy, cz, kind: 'air' }, zstdDecompress)!);
    }
    const out = createDenseChunk(grid);
    let props = 0;
    for (const p of propCells) {
      const [x, y, z] = p.split(',').map(Number) as [number, number, number];
      st.exportChunk(x >> 5, y >> 5, z >> 5, out);
      const v = denseValue(out, ((x & 31) << 10) | ((z & 31) << 5) | (y & 31));
      if (wallAt.has(p)) expect(valueRole(v)).toBe(VOXEL_ROLE.wall);
      else if (valueRole(v) === VOXEL_ROLE.prop) props++;
    }
    expect(props).toBeGreaterThan(0);
    // The house moves and turns: the table with it (its child), no overlay file written.
    const before = { ...filesUnder(`grid-${gridId}/props`), ...filesUnder('props') };
    const moved = await ok('setTransform', { entityId: house, transform: { position: [-34, 0, 26], rotation: yawQ(45) } });
    expect(((moved['voxels'] ?? []) as Array<{ op: string }>).some((v) => v.op === 'writeProps')).toBe(false);
    expect({ ...filesUnder(`grid-${gridId}/props`), ...filesUnder('props') }).toEqual(before);
    // Dragged out of the door (the house's first edge, z under 0 in its frame): into the world's overlay, the grid's emptied.
    await ok('setTransform', { entityId: tableId, transform: { position: [4, local[1]!, -4] } });
    expect((await overlayChunks(gridId)).size).toBe(0);
    expect(changedChunks(worldBefore, await overlayChunks(0)).length).toBeGreaterThan(0);
    expect(readVoxelWorldManifest(worldDir).grids.find((x) => x.id === gridId)?.props).toBeUndefined();
    await lineStep('undo');
    expect((await overlayChunks(gridId)).size).toBe(inGrid.size);
    expect(await overlayChunks(0)).toEqual(worldBefore);
  });

  it('writes a stamped object\'s cells again when its model is re-imported, from the new file\'s stamp', async () => {
    const count = async (): Promise<number> => [...(await overlayChunks(0)).values()].flat().filter((v) => v !== 0).length;
    const was = await count();
    // The rock's file changed in the game folder: 1 m taller.
    const dir = backend._test.service.projectDir(PROJECT)!;
    writeFileSync(join(dir, 'assets', 'props', 'rock.glb'), rockGlb([-2, 0, -2], [2, 4, 2], false, { min: [-2, 0, -2], max: [2, 4, 2] }));
    const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/content/files/check`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{}' });
    expect(r.status, await r.clone().text()).toBe(200);
    for (let i = 0; i < 40 && (await count()) === was; i++) await new Promise((ok) => setTimeout(ok, 100));
    // The scaled rock (16 × 6 × 8 cells, and the table's in the world after the undo above) grows by two rows.
    expect((await count()) - was).toBe(16 * 2 * 8);
  });

  it('answers a refused overlay write beside the command, which stands: the last entry of followed, not ok', async () => {
    const rock = await modelId('rock');
    const props0 = filesUnder('props');
    // The overlay's folder unwritable: the writer's save refuses, the scene edit is already applied.
    chmodSync(join(worldDir, 'props'), 0o555);
    let r: { status: number; json: Record<string, unknown> };
    try {
      r = await cmd('createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Refused rock', static: true, transform: { position: [60, 0, -60] }, model: { asset: { assetId: rock } } });
    } finally {
      chmodSync(join(worldDir, 'props'), 0o755);
    }
    expect(r.status, JSON.stringify(r.json).slice(0, 300)).toBe(200);
    expect(typeof r.json['createdId']).toBe('string');
    const followed = r.json['followed'] as Array<{ op: string; ok: boolean; error?: { code: string } }> | undefined;
    expect(followed?.at(-1)).toMatchObject({ op: 'writeProps', ok: false, error: { code: 'write_failed' } });
    expect(filesUnder('props')).toEqual(props0);
    await lineStep('undo');
  });

  it('rebuilds the overlay whole from the records at the world\'s next write after a refused one, cell for cell what the same steps write unrefused', async () => {
    const rock = await modelId('rock');
    const before = await overlayChunks(0);
    const place = (name: string, at: number[]): Promise<Record<string, unknown>> => ok('createEntity', { sceneId: 'scene-main', kind: 'model', name, static: true, transform: { position: at }, model: { asset: { assetId: rock } } });
    const propsWrite = (r: Record<string, unknown>): { ok: boolean; error?: { code: string } } | undefined => (r['followed'] as Array<{ op: string; ok: boolean; error?: { code: string } }> | undefined)?.find((f) => f.op === 'writeProps');
    chmodSync(join(worldDir, 'props'), 0o555);
    let lost: Record<string, unknown>;
    try {
      lost = await place('Lost rock', [60, 0, -60]);
    } finally {
      chmodSync(join(worldDir, 'props'), 0o755);
    }
    expect(propsWrite(lost)).toMatchObject({ ok: false, error: { code: 'write_failed' } });
    // Out of step: the lost rock is a record and holds no cell.
    expect(await overlayChunks(0)).toEqual(before);
    // The world's next write (another rock, far from it) is the whole overlay made again from the records.
    const next = await place('Next rock', [-40, 0, 40]);
    expect(propsWrite(next)).toBeUndefined();
    const rebuilt = await overlayChunks(0);
    const changed = changedChunks(before, rebuilt);
    const reach = (x: number, z: number): string[] => chunksOfBox([x - 4, 0, z - 4], [x + 4, 4, z + 4]).filter((k) => changed.includes(k));
    const each = [reach(60, -60), reach(-40, 40)];
    for (const c of each) expect(c.length).toBeGreaterThan(0);
    expect(changed.length).toBe(new Set(each.flat()).size);
    // Its write's answer counts both rocks' chunks.
    const write = (next['voxels'] as Array<{ op: string; chunks: unknown[] }>).find((v) => v.op === 'writeProps')!;
    expect(write.chunks.length).toBe(changed.length);
    // The same two steps unrefused (undone, then redone, each a write of what it changed): the same cells.
    for (let i = 0; i < 2; i++) await lineStep('undo');
    expect(await overlayChunks(0)).toEqual(before);
    for (let i = 0; i < 2; i++) await lineStep('redo');
    expect(await overlayChunks(0)).toEqual(rebuilt);
    for (let i = 0; i < 2; i++) await lineStep('undo');
  });
});
