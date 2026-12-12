/**
 * The sea past the region files from a world on disk: two islands in diagonal region columns (only their region files
 * written), the sea's mask flooded from the world, the far cache built in the far cache worker (the deployment's
 * script) with the sea composed. The far nodes carry the sea over the covered region columns and none over the two
 * gaps; the sea's gap rectangles, read from the world's files and the cache's mask alone, cover exactly the gaps.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createFarCacheJobs, testTempBase } from '@thirdlight/backend/testing';
import { chunkGrid, createWorldStore, farSeaSource, farSeaWire, SHAPE_FULL, VOXEL_ROLE } from '@thirdlight/voxel';
import { FarCacheReader, FarWorldSource, readFarCacheManifest, readSeaMask, readVoxelWorldManifest, worldSeaMask, writeSeaMask, writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, describe, expect, it } from 'vitest';

const root = join(testTempBase(), `tl-far-sea-${process.pid}-${Date.now().toString(36)}`);
const jobs = createFarCacheJobs(new URL('../../../dist/backend/far-cache-worker.mjs', import.meta.url));
afterAll(() => {
  jobs.close();
  rmSync(root, { recursive: true, force: true });
});

const ROCK = 3;
const WATER = 5;

describe('the sea past the region files', () => {
  it('fills the region columns no file covers, from the mask alone; the far nodes hold the sea elsewhere', async () => {
    const worldDir = join(root, 'voxels', 'w');
    mkdirSync(worldDir, { recursive: true });
    const grid = chunkGrid(32);
    const s = createWorldStore(grid);
    // 512-cell regions: an island in region column (0, 0) and one in (1, 1), rising 2 m over the sea at 0 m.
    for (const [x0, z0] of [[100, 100], [612, 612]] as const) {
      for (let x = x0; x < x0 + 40; x++) for (let z = z0; z < z0 + 40; z++) for (let y = -8; y < 4; y++) s.setVoxel(x, y, z, { material: ROCK, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 });
    }
    writeVoxelWorld(worldDir, { worldId: 'd0112233445566778899aabbccddeeff', edge: 32, layout: 'stacked', footprint: 512 }, s);
    const spec = { level: 0, material: WATER };
    const mask = worldSeaMask(new FarWorldSource(worldDir), spec)!.mask;
    const dir = join(root, 'far');
    await jobs.build(worldDir, dir, [], { spec, mask });
    writeSeaMask(dir, mask);

    const world = readVoxelWorldManifest(worldDir);
    const sea = farSeaSource(grid, world.layout, world.footprint, world.regions, spec, readSeaMask(dir)!);
    expect([...sea.regions].sort()).toEqual(['0,0', '1,1']);
    const wire = farSeaWire(sea);
    expect(wire.box).toEqual([0, 0, 256, 256]);
    // The gaps are region columns (1, 0) and (0, 1): open air, all sea; nothing over the covered ones.
    const per = 128;
    let area = 0;
    for (let r = 0; r < wire.gaps.length; r += 4) {
      const [x0, z0, x1, z1] = [wire.gaps[r]!, wire.gaps[r + 1]!, wire.gaps[r + 2]!, wire.gaps[r + 3]!];
      area += (x1 - x0) * (z1 - z0);
      expect(Math.floor(x0 / per) !== Math.floor(z0 / per), `rect ${x0},${z0}…${x1},${z1} in a gap`).toBe(true);
    }
    expect(area).toBe(2 * per * per);
    expect(wire.gaps.length / 4, 'one rectangle a gap').toBe(2);

    // The far cache's nodes: the sea's surface over the covered region columns, nothing over the gaps.
    const m = readFarCacheManifest(dir);
    const r = new FarCacheReader(dir);
    const span = 32 * 2 ** m.minLevel;
    const at = (cx: number, cz: number) => r.liquidChannel({ level: m.minLevel, nx: Math.floor(cx / span), ny: -1, nz: Math.floor(cz / span) });
    expect(at(10, 10)?.material[0], 'covered (0, 0)').toBe(WATER);
    expect(at(1000, 1000)?.material.some((x) => x === WATER), 'covered (1, 1)').toBe(true);
    expect(at(600, 10), 'gap (1, 0)').toBeNull();
    expect(at(10, 600), 'gap (0, 1)').toBeNull();
  }, 240_000);
});
