/**
 * The bounded far build on real files: one region column's nodes held at a time and the levels written a level file
 * group at a time (counts, never times), the same bytes whichever way the cache came about; a build stopped part way
 * goes on from the region columns it wrote; a build beside a cache whose column keys all match but one builds that
 * column alone and takes the rest, bricks included; through the backend's worlds, a cancel leaves no `.building`
 * folder and stays paused until resumed, and a far cache left behind its world by a restart before its follow ran is
 * built again for the changed column only.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, SHAPE_FULL, VOXEL_ROLE } from '@thirdlight/voxel';
import { afterAll, describe, expect, it } from 'vitest';
import { FAR_REBUILT_FOLDER } from './voxel-far-bake';
import { buildFarCache, buildFarCacheInto, decodeFarColumn, FAR_COLUMNS_FOLDER, farColumnFileName, inThreadFarColumns, type FarBuildReport } from './voxel-far-build';
import { farBuildStop, FarBuildStopped, stopFarBuild } from './voxel-far-stop';
import { farCacheBuildDir, farCacheDir, readFarCacheManifest } from './voxel-far-cache';
import { inProcessFarJobs, type FarBuildSummary, type FarCacheJobs } from './voxel-far-jobs';
import { VoxelWorlds, writeVoxelWorld } from './voxel-worlds';

const grid = chunkGrid(32);
const root = join(tmpdir(), `tl-voxel-far-build-${process.pid}-${Date.now().toString(36)}`);
afterAll(() => rmSync(root, { recursive: true, force: true }));
const META = { worldId: 'f0112233445566778899aabbccddeeff', edge: 32 as const, layout: 'stacked' as const, footprint: 512 as const };

/** Every file under a folder, relative path → base64 (`skip`: top-level names left out). */
function filesOf(dir: string, skip: readonly string[] = [FAR_REBUILT_FOLDER], sub = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of readdirSync(join(dir, sub), { withFileTypes: true })) {
    const rel = sub === '' ? e.name : `${sub}/${e.name}`;
    if (skip.includes(rel)) continue;
    if (e.isDirectory()) Object.assign(out, filesOf(dir, skip, rel));
    else out[rel] = readFileSync(join(dir, rel)).toString('base64');
  }
  return out;
}

/** Stepped ground in 12 region columns (x −2 … 1, z −1 … 1; a region 512 cells), a patch each; `bump` raises a block in column (0, 0). */
function writeWorld(worldDir: string, bump = false): void {
  rmSync(worldDir, { recursive: true, force: true });
  mkdirSync(worldDir, { recursive: true });
  const s = createWorldStore(grid);
  for (let rx = -2; rx <= 1; rx++) for (let rz = -1; rz <= 1; rz++) {
    for (let x = rx * 512; x < rx * 512 + 160; x++) for (let z = rz * 512; z < rz * 512 + 160; z++) {
      const h = 2 + (((x >> 5) + (z >> 5)) & 3);
      for (let y = 0; y < h; y++) s.setVoxel(x, y, z, { material: 2 + ((x >> 6) & 1), role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 });
    }
  }
  if (bump) for (let x = 40; x < 60; x++) for (let z = 40; z < 60; z++) for (let y = 0; y < 30; y++) s.setVoxel(x, y, z, { material: 7, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 });
  writeVoxelWorld(worldDir, META, s);
}

/** Nodes a column file holds (every kept level up to the column level). */
function columnNodes(cacheDir: string, name: string): number {
  return decodeFarColumn(new Uint8Array(readFileSync(join(cacheDir, FAR_COLUMNS_FOLDER, name))), 32).levels.reduce((s, [, e]) => s + e.length, 0);
}

describe('the bounded far build', () => {
  it('holds one column\'s nodes and one level file group\'s at a time; a stopped build goes on from its columns; a keyed rebuild builds only what changed', async () => {
    const worldDir = join(root, 'w');
    writeWorld(worldDir);
    const cache = join(root, 'cache');
    const whole = await buildFarCache(worldDir, cache);
    const m = readFarCacheManifest(cache);
    const columns = readdirSync(join(cache, FAR_COLUMNS_FOLDER)).sort();
    expect(columns.length).toBe(12);
    expect(whole.columns).toEqual({ built: 12, kept: 0, taken: 0 });
    expect(m.maxLevel, 'a level above the column level, built from the files written').toBeGreaterThan(4);
    // Memory: the column pass holds exactly its largest column; the levels a group; neither the world.
    const perColumn = columns.map((c) => columnNodes(cache, c));
    const total = m.levels.reduce((s, l) => s + l.nodes, 0);
    expect(whole.held.column).toBe(Math.max(...perColumn));
    expect(whole.held.group).toBeGreaterThan(0);
    expect(whole.held.group).toBeLessThan(m.levels.find((l) => l.level === m.minLevel)!.nodes);
    expect(whole.held.column + whole.held.group).toBeLessThan(total);

    // A build stopped after three columns leaves its folder; the next build into it builds the other nine only.
    const fresh = join(root, 'cut.building');
    const stop = farBuildStop();
    const inThread = inThreadFarColumns(worldDir);
    let seen = 0;
    const counting: typeof inThread = function* (cols, min) {
      for (const r of inThread(cols, min)) {
        // Set as the third lands: the build writes it, then stops.
        if (++seen === 3) stopFarBuild(stop);
        yield r;
      }
    };
    await expect(buildFarCacheInto(worldDir, fresh, { run: counting, stop })).rejects.toBeInstanceOf(FarBuildStopped);
    expect(readdirSync(join(fresh, FAR_COLUMNS_FOLDER)).length).toBe(3);
    const resumed: FarBuildReport = await buildFarCacheInto(worldDir, fresh);
    expect(resumed.columns).toEqual({ built: 9, kept: 3, taken: 0 });
    expect(filesOf(fresh), 'a build that went on equals one that never stopped').toEqual(filesOf(cache));

    // One column's region file changes: only that column is built again, the rest taken with their bricks.
    writeWorld(worldDir, true);
    const keyed = await buildFarCache(worldDir, cache);
    expect(keyed.columns).toEqual({ built: 1, kept: 0, taken: 11 });
    expect(keyed.bricks.taken).toBeGreaterThan(0);
    expect(keyed.bricks.baked).toBeLessThan(whole.bricks.baked);
    const clean = join(root, 'clean');
    await buildFarCache(worldDir, clean);
    expect(filesOf(cache), 'the keyed rebuild equals a build from nothing, its column files included').toEqual(filesOf(clean));
    expect(existsSync(farCacheBuildDir(cache))).toBe(false);
  }, 300_000);

  it('through the worlds: a cancel leaves no build folder and stays paused; a restart before the follow builds the changed column only', async () => {
    const projectDir = join(root, 'p');
    const worldDir = join(projectDir, 'voxels', 'w');
    writeWorld(worldDir);
    const summaries: Array<FarBuildSummary | void> = [];
    const real = inProcessFarJobs();
    const jobs: FarCacheJobs = { ...real, build: async (...a) => { const s = await real.build(...a); summaries.push(s); return s; } };
    const open = (): VoxelWorlds => new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null), farJobs: jobs, farFollowSettleMs: 600_000 });
    const a = open();
    const first = await a.farInfo('p', 'w');
    expect(first.ok === false && first.error.code).toBe('far_cache_building');
    // Cancelled at its next column: no build folder, nothing built, and a read starts nothing while paused.
    const cancelled = await a.farBakeControl('p', 'w', 'cancel');
    expect(cancelled.ok === false && cancelled.error.message).toMatch(/paused/);
    expect(existsSync(farCacheBuildDir(farCacheDir(projectDir, 'w')))).toBe(false);
    expect(existsSync(farCacheDir(projectDir, 'w'))).toBe(false);
    const still = await a.farInfo('p', 'w');
    expect(still.ok === false && still.error.message).toMatch(/0 region columns written; paused/);
    // Resumed: built whole.
    await a.farBakeControl('p', 'w', 'resume');
    let info = await a.farInfo('p', 'w');
    for (let i = 0; i < 600 && !info.ok; i++) {
      await new Promise((ok) => setTimeout(ok, 20));
      info = await a.farInfo('p', 'w');
    }
    expect(info.ok).toBe(true);
    expect(summaries.at(-1)).toMatchObject({ columns: { built: 12, kept: 0, taken: 0 } });
    // A dig in column (0, 0) answered; its far follow never runs (the process "stops" before it).
    const dig = await a.command('p', { op: 'editVoxels', projectId: 'p', args: { world: 'w', command: { v: 2, grid: 0, kind: 'fill', min: [10, 0, 10], max: [30, 3, 30], mode: 'dig' } } });
    expect(dig.ok && dig.far).toMatchObject({ queued: expect.any(Number) });
    const b = open();
    let after = await b.farInfo('p', 'w');
    expect(after.ok === false && after.error.message).toMatch(/built at revision/);
    for (let i = 0; i < 600 && !after.ok; i++) {
      await new Promise((ok) => setTimeout(ok, 20));
      after = await b.farInfo('p', 'w');
    }
    expect(after.ok && after.manifest.revision).toBe(dig.ok ? dig.revision : -1);
    expect(summaries.at(-1), 'one column built, the other eleven taken').toMatchObject({ columns: { built: 1, kept: 0, taken: 11 } });
    const clean = join(root, 'p-clean');
    await buildFarCache(worldDir, clean);
    expect(filesOf(farCacheDir(projectDir, 'w'))).toEqual(filesOf(clean));
    expect(readdirSync(join(clean, FAR_COLUMNS_FOLDER))).toContain(farColumnFileName(0, 0));
  }, 300_000);
});
