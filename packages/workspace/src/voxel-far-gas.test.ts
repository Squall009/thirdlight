/**
 * The far cache's gas channel on real files: a cache built now is format 7 with its gas channel, built from level-0
 * cells (a layer of fog one cell deep over ground, which a 2 m cell would not keep, is in every 2 m column it lies
 * in, at its height and density), its `G<level>/` files listed for every kept level and shipped by an export; channels
 * written beside the nodes read back column for column; a cache without its gas channel is stale (built again once);
 * a format-5 cache (the far keep rule before) is refused and built again whole, its world's region files untouched;
 * a gas-only edit through the commands rebuilds only the gas channel of its node columns
 * (no node, brick or liquid channel built, only `G` files and the manifest written) and its gas channel then equals a
 * full build's of the edited world byte for byte.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, emptyFarGasChannel, FAR_CACHE_FORMAT, SHAPE_FULL, VOXEL_ROLE } from '@thirdlight/voxel';
import { afterAll, describe, expect, it } from 'vitest';
import { FAR_CACHE_MANIFEST, farCacheDir, farCacheFiles, FarCacheReader, farCacheStale, readFarCacheManifest, writeFarGasChannels } from './voxel-far-cache';
import { buildFarCache, FAR_COLUMNS_FOLDER } from './voxel-far-build';
import { FAR_REBUILT_FOLDER } from './voxel-far-bake';
import { inProcessFarJobs } from './voxel-far-jobs';
import { readVoxelWorldManifest, VoxelWorlds, writeVoxelWorld } from './voxel-worlds';

const grid = chunkGrid(32);
const root = join(tmpdir(), `tl-voxel-far-gas-${process.pid}-${Date.now().toString(36)}`);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const MIST = 40;
const GROUND = { material: 2, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 };

/** A project with one world of stone ground (rows 0–5) over four region columns, fog one cell deep at row 6 over x, z 8–23 at density 6. */
function project(name: string): { projectDir: string; worldDir: string } {
  const projectDir = join(root, name);
  const worldDir = join(projectDir, 'voxels', 'w');
  mkdirSync(worldDir, { recursive: true });
  const s = createWorldStore(grid);
  for (let x = -96; x < 96; x++) for (let z = -96; z < 96; z++) for (let y = 0; y < 6; y++) s.setVoxel(x, y, z, GROUND);
  for (let x = 8; x < 24; x++) for (let z = 8; z < 24; z++) s.setVoxel(x, 6, z, { material: MIST, role: VOXEL_ROLE.gas, shape: 6, wetness: 0 });
  writeVoxelWorld(worldDir, { worldId: 'a0112233445566778899aabbccddee00', edge: 32, layout: 'stacked', footprint: 512 }, s);
  return { projectDir, worldDir };
}

/** Every file under a folder, relative path → base64 (the rebuilt-bricks store left out: not part of a build). */
function filesOf(dir: string, sub = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of readdirSync(join(dir, sub), { withFileTypes: true })) {
    const rel = sub === '' ? e.name : `${sub}/${e.name}`;
    if (rel === FAR_REBUILT_FOLDER || rel === FAR_COLUMNS_FOLDER) continue;
    if (e.isDirectory()) Object.assign(out, filesOf(dir, rel));
    else out[rel] = readFileSync(join(dir, rel)).toString('base64');
  }
  return out;
}

describe('the far gas channel on disk', () => {
  it('a built cache is format 7 with a gas channel from level-0 cells, listed for every kept level and shipped with the cache', async () => {
    const { projectDir, worldDir } = project('built');
    const dir = farCacheDir(projectDir, 'w');
    await buildFarCache(worldDir, dir);
    const m = readFarCacheManifest(dir);
    expect(FAR_CACHE_FORMAT).toBe(7);
    expect(m.format).toBe(7);
    expect(m.gas?.levels.map((l) => l.level)).toEqual(Array.from({ length: m.maxLevel - m.minLevel + 1 }, (_, i) => m.minLevel + i));
    const r = new FarCacheReader(dir);
    // Level 2: 2 m columns, node (0, 0, 0) holds rows 0–127. The fog's 2 m columns are x, z 2–5 (cells 8–23).
    const c = r.gasChannel({ level: m.minLevel, nx: 0, ny: 0, nz: 0 })!;
    expect(c).not.toBeNull();
    const at = 2 * 32 + 2;
    expect([c.bottom[at], c.top[at], c.density[at], c.material[at]], 'row 6 in 2-eighths a cell: 12 … 14').toEqual([12, 14, Math.round((6 / SHAPE_FULL) * 255), MIST]);
    expect(c.material.filter((x) => x !== 0).length, '4 × 4 columns').toBe(16);
    expect(r.gasChannel({ level: m.minLevel, nx: -1, ny: 0, nz: 0 }), 'no gas: nothing stored').toBeNull();
    const top = r.gasChannel({ level: m.maxLevel, nx: 0, ny: 0, nz: 0 });
    expect(top?.material.some((x) => x === MIST), 'the coarsest level keeps the bank').toBe(true);
    const files = farCacheFiles(dir);
    const g = files.filter((f) => f.startsWith('G'));
    expect(g.length).toBe(m.gas!.levels.reduce((n, l) => n + l.regions.length, 0));
    expect(g.length).toBeGreaterThan(0);
    expect(farCacheStale(dir, readVoxelWorldManifest(worldDir))).toBeNull();
    // Channels written beside the nodes read back column for column; the nodes and bricks are untouched.
    const ch = emptyFarGasChannel(32);
    ch.bottom[9] = 3;
    ch.top[9] = 200;
    ch.density[9] = 77;
    ch.material[9] = 4095;
    const node = { level: m.minLevel, nx: 1, ny: 0, nz: 1 };
    writeFarGasChannels(dir, [{ node, channel: ch }]);
    const after = readFarCacheManifest(dir);
    expect(after.levels).toEqual(m.levels);
    expect(after.bricks).toEqual(m.bricks);
    expect(after.liquid).toEqual(m.liquid);
    expect(new FarCacheReader(dir).gasChannel(node)).toEqual(ch);
  }, 60_000);

  it('a cache without its gas channel is built again for it', async () => {
    const { projectDir, worldDir } = project('format');
    const dir = farCacheDir(projectDir, 'w');
    await buildFarCache(worldDir, dir);
    const m = JSON.parse(readFileSync(join(dir, FAR_CACHE_MANIFEST), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(dir, FAR_CACHE_MANIFEST), JSON.stringify({ ...m, gas: undefined }));
    expect(readFarCacheManifest(dir).gas).toBeUndefined();
    expect(farCacheStale(dir, readVoxelWorldManifest(worldDir))).toBe('no gas channel: built again with it');
    expect(new FarCacheReader(dir).gasChannel({ level: 2, nx: 0, ny: 0, nz: 0 })).toBeNull();
    expect(farCacheFiles(dir).some((f) => f.startsWith('G')), 'no gas files ship from a cache without the channel').toBe(false);
  }, 60_000);

  it('a format-5 cache is refused and built again whole at format 7 by the backend; the world\'s region files stay byte for byte', async () => {
    const { projectDir, worldDir } = project('format-5');
    const dir = farCacheDir(projectDir, 'w');
    await buildFarCache(worldDir, dir);
    const built = filesOf(dir);
    const m = JSON.parse(readFileSync(join(dir, FAR_CACHE_MANIFEST), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(dir, FAR_CACHE_MANIFEST), JSON.stringify({ ...m, format: 5 }));
    expect(() => readFarCacheManifest(dir)).toThrow(/far cache format 5, expected 7: built again/);
    expect(farCacheStale(dir, readVoxelWorldManifest(worldDir))).toMatch(/^unreadable: far cache format 5/);
    const regions = filesOf(worldDir);
    const worlds = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null), farJobs: inProcessFarJobs(), farFollowSettleMs: 600_000 });
    let info = await worlds.farInfo('p', 'w');
    expect(info.ok, 'a read of a format-5 cache is refused while it is built again').toBe(false);
    for (let i = 0; i < 400 && !info.ok; i++) {
      await new Promise((ok) => setTimeout(ok, 20));
      info = await worlds.farInfo('p', 'w');
    }
    expect(info.ok).toBe(true);
    expect(readFarCacheManifest(dir).format).toBe(7);
    expect(farCacheStale(dir, readVoxelWorldManifest(worldDir))).toBeNull();
    // Built again whole: the same bytes as the first build (a derived cache), the manifest among them.
    expect(filesOf(dir)).toEqual(built);
    expect(filesOf(worldDir)).toEqual(regions);
  }, 60_000);

  it('a gas-only edit rebuilds only the gas channel of its node columns; the cache equals a full build and ships its G files', async () => {
    const { projectDir, worldDir } = project('edit');
    const worlds = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null), farJobs: inProcessFarJobs(), farFollowSettleMs: 600_000 });
    let info = await worlds.farInfo('p', 'w');
    for (let i = 0; i < 400 && !info.ok; i++) {
      await new Promise((ok) => setTimeout(ok, 20));
      info = await worlds.farInfo('p', 'w');
    }
    expect(info.ok).toBe(true);
    const dir = farCacheDir(projectDir, 'w');
    const before = filesOf(dir);
    // A gas stroke over the ground away from the first bank (x, z −62 … −58: node column (−1, −1) at level 2), rows 7–8.
    const fog = { v: 3, grid: 0, kind: 'brush', shape: 'box', size: [2, 1, 2], points: [-60, 8, -60], mode: 'gas', voxel: { material: MIST, role: VOXEL_ROLE.gas, wetness: 0 }, density: 9, smooth: false };
    const r = await worlds.command('p', { op: 'editVoxels', projectId: 'p', args: { world: 'w', command: fog } });
    expect(r.ok).toBe(true);
    expect(r.ok && r.far).toMatchObject({ queued: expect.any(Number) });
    const rebuilt = await worlds.farSettled('p', 'w');
    expect(rebuilt).not.toBeNull();
    if (rebuilt === null || 'stale' in rebuilt) return;
    // No node, brick, fine or liquid rebuild: the gas channel alone, over the one node column the stroke touched (its
    // chunk rows read whole: 4 × 4 chunks a row).
    expect(rebuilt.nodes).toBe(0);
    expect(rebuilt.bricks).toBeUndefined();
    expect(rebuilt.fine).toBeUndefined();
    expect(rebuilt.liquid).toBeUndefined();
    expect(rebuilt.gas?.nodes).toBeGreaterThan(0);
    expect(rebuilt.gas!.chunks % 16).toBe(0);
    const after = filesOf(dir);
    const changed = Object.keys({ ...before, ...after }).filter((f) => before[f] !== after[f]);
    expect(changed.length).toBeGreaterThan(1);
    expect(changed.every((f) => f === FAR_CACHE_MANIFEST || f.startsWith('G')), `only the gas files and the manifest: ${changed.join(', ')}`).toBe(true);
    const c = new FarCacheReader(dir).gasChannel({ level: 2, nx: -1, ny: 0, nz: -1 })!;
    // Cell −62 is 2 m column −16, local 16 of node −1 (columns −32 … −1).
    expect(c.material[16 * 32 + 16]).toBe(MIST);
    expect([c.bottom[16 * 32 + 16], c.top[16 * 32 + 16]], 'the stroke wrote rows 7–8: 2 eighths a cell').toEqual([14, 18]);
    // The gas channel equals a full build's of the edited world, file for file. The nodes keep the gas cells they were
    // built with (a coarse cell keeps gas the ground leaves it): read by no draw, as the nodes' liquid cells.
    const fresh = join(root, 'edit-fresh');
    await buildFarCache(worldDir, fresh);
    const full = filesOf(fresh);
    const gasOf = (files: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(files).filter(([f]) => f.startsWith('G')));
    expect(gasOf(after)).toEqual(gasOf(full));
    expect(readFarCacheManifest(dir).gas).toEqual(readFarCacheManifest(fresh).gas);
    const shipped = await worlds.shippedFiles('p', 'w');
    expect(shipped.ok).toBe(true);
    if (!shipped.ok) return;
    const names = (shipped.far?.files ?? []).map((f) => f.name);
    expect(names.filter((f) => f.startsWith('G')).sort()).toEqual(farCacheFiles(dir).filter((f) => f.startsWith('G')).sort());
    expect(names.some((f) => f.startsWith('G'))).toBe(true);
  }, 120_000);

  it('a solid edit with no gas in its cells builds no gas channel; one that buries fog builds its columns, equal to a full build', async () => {
    const { projectDir, worldDir } = project('solid');
    const worlds = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null), farJobs: inProcessFarJobs(), farFollowSettleMs: 600_000 });
    let info = await worlds.farInfo('p', 'w');
    for (let i = 0; i < 400 && !info.ok; i++) {
      await new Promise((ok) => setTimeout(ok, 20));
      info = await worlds.farInfo('p', 'w');
    }
    expect(info.ok).toBe(true);
    const dir = farCacheDir(projectDir, 'w');
    // Ground dug away from the bank: nodes and bricks built again, the gas channel not read or written.
    const dig = { v: 2, grid: 0, kind: 'brush', shape: 'sphere', size: [2, 2, 2], points: [-60, 4, -60], mode: 'dig', smooth: false };
    const before = filesOf(dir);
    const r = await worlds.command('p', { op: 'editVoxels', projectId: 'p', args: { world: 'w', command: dig } });
    expect(r.ok && r.parts !== undefined && (r.parts & 64) === 0, 'the dig feeds no gas part').toBe(true);
    const dug = await worlds.farSettled('p', 'w');
    if (dug === null || 'stale' in dug) throw new Error(`no rebuild: ${JSON.stringify(dug)}`);
    expect(dug.nodes).toBeGreaterThan(0);
    expect(dug.gas, 'no gas channel built').toBeUndefined();
    const after = filesOf(dir);
    expect(Object.keys({ ...before, ...after }).filter((f) => f.startsWith('G') && before[f] !== after[f])).toEqual([]);
    // Rock set into the bank's cells (row 6 over the whole bank): its node column's gas channel built again.
    const bury = { v: 2, grid: 0, kind: 'brush', shape: 'box', size: [18, 1, 18], points: [16, 6, 16], mode: 'add', voxel: { material: 2, role: VOXEL_ROLE.terrain, wetness: 0 }, smooth: false };
    const b = await worlds.command('p', { op: 'editVoxels', projectId: 'p', args: { world: 'w', command: bury } });
    expect(b.ok && (b.parts & 64) !== 0, 'burying fog feeds the gas part').toBe(true);
    const buried = await worlds.farSettled('p', 'w');
    if (buried === null || 'stale' in buried) throw new Error(`no rebuild: ${JSON.stringify(buried)}`);
    expect(buried.gas?.chunks, 'the gas channel built over its node column').toBeGreaterThan(0);
    expect(buried.gas?.files.length).toBeGreaterThan(0);
    const fresh = join(root, 'solid-fresh');
    await buildFarCache(worldDir, fresh);
    const gasOf = (files: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(files).filter(([f]) => f.startsWith('G')));
    expect(gasOf(filesOf(dir))).toEqual(gasOf(filesOf(fresh)));
    expect(gasOf(filesOf(dir))).not.toEqual(gasOf(after));
  }, 120_000);
});
