/**
 * A layered world's compile on the far cache worker threads (the script the
 * build puts beside the backend bundle): a world opened with its stack ahead
 * of its compiled files is compiled on several threads at once to the same
 * bytes as in this thread, with no more jobs in flight than threads, and the
 * selected layer's cache is made there too.
 */
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gridFolder, layerFolder, manifestBytes, parseVoxelWorldManifest, readVoxelWorldManifest, VoxelWorlds, VOXEL_WORLD_MANIFEST, writeColumnGridFile, writeVoxelWorldManifest, type LayerRunnerStats } from '@thirdlight/workspace';
import { afterAll, describe, expect, it } from 'vitest';
import { createFarCacheJobs } from './far-cache-runner';
import { FAR_BAKE_THREADS } from './far-cache-threads';

const root = join(tmpdir(), `tl-layer-threads-${process.pid}-${Date.now().toString(36)}`);
const workerUrl = new URL('../../../dist/backend/far-cache-worker.mjs', import.meta.url);
const jobs = createFarCacheJobs(workerUrl);
afterAll(() => {
  jobs.close();
  rmSync(root, { recursive: true, force: true });
});

/** A world of rock over 12 × 4 chunk columns written by a command, then made a stack (base, a paint layer over all of it, an empty one) with no compiled keys. */
async function layered(name: string): Promise<string> {
  const projectDir = join(root, name);
  const worldDir = join(projectDir, 'voxels', 'w');
  mkdirSync(join(worldDir, gridFolder(0)), { recursive: true });
  writeVoxelWorldManifest(worldDir, { worldId: 'a0112233445566778899aabbccddeeff', edge: 32, layout: 'stacked', footprint: 512 }, []);
  const worlds = new VoxelWorlds({ projectDir: () => projectDir });
  const r = await worlds.command('p', { op: 'editVoxels', projectId: 'p', args: { world: 'w', command: { v: 2, grid: 0, kind: 'fill', min: [0, 0, 0], max: [12 * 32 - 1, 5, 4 * 32 - 1], mode: 'place', voxel: { material: 2, role: 1, wetness: 0 } } } });
  expect(r.ok ? null : r.error).toBeNull();
  worlds.close();
  const m = readVoxelWorldManifest(worldDir);
  mkdirSync(join(worldDir, layerFolder(0)), { recursive: true });
  for (const f of m.regions) copyFileSync(join(worldDir, gridFolder(0), f), join(worldDir, layerFolder(0), f));
  const layers = [
    { id: 0, kind: 'base', name: 'Base', on: true, files: [...m.regions], settings: {} },
    { id: 1, kind: 'paint', name: 'Sand', on: true, files: ['c.0.0.vxc'], settings: { depthM: 1 } },
    { id: 2, kind: 'paint', name: 'Mud', on: true, files: [], settings: { depthM: 0.5 } },
  ];
  const stacked = parseVoxelWorldManifest({ ...JSON.parse(new TextDecoder().decode(manifestBytes(m))), layers, nextLayer: 3 });
  mkdirSync(join(worldDir, layerFolder(1)), { recursive: true });
  const tiles = Array.from({ length: 12 * 4 }, (_, i) => ({ tx: i % 12, tz: Math.floor(i / 12), tile: { kind: 'uniform' as const, values: [9 + (i % 3), 255] } }));
  writeColumnGridFile(worldDir, stacked, 1, 'c', 0, 0, tiles, null);
  writeFileSync(join(worldDir, VOXEL_WORLD_MANIFEST), manifestBytes(stacked));
  return projectDir;
}

/** The world opened (its stack compiled at open), then layer 2 selected (its cache made); the counts. */
async function compile(projectDir: string, threads: boolean): Promise<LayerRunnerStats> {
  const worlds = new VoxelWorlds({ projectDir: () => projectDir, ...(threads ? { farJobs: jobs } : {}) });
  await worlds.layers.settled('p', 'w');
  await worlds.layers.select('p', 'w', 2);
  return (await worlds.layers.settled('p', 'w'))!.stats!;
}

describe('the layer compile on worker threads', () => {
  it('writes the bytes a compile in this thread writes, with no more jobs in flight than threads', async () => {
    const here = await layered('here');
    const there = await layered('there');
    const a = await compile(here, false);
    const b = await compile(there, true);
    expect(a.columns).toBe(16 * 16);
    expect(b.columns).toBe(a.columns);
    expect(a.peakInFlight).toBe(1);
    expect(b.peakInFlight).toBe(FAR_BAKE_THREADS);
    // The cache below the selected layer made on a thread too.
    expect(b.cacheRegions).toBe(1);
    const m = readVoxelWorldManifest(join(here, 'voxels', 'w'));
    for (const f of [...m.regions.map((x) => `${gridFolder(0)}/${x}`), 'compiled.json']) expect(readFileSync(join(there, 'voxels', 'w', f))).toEqual(readFileSync(join(here, 'voxels', 'w', f)));
  });
});
