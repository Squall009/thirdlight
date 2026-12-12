/**
 * Far water's depth through the far cache worker (the script the deployment runs), on a world written to disk: a
 * lake over a 2 m shelf and a 20 m basin, built in the worker thread. Its liquid channel keeps each column's depth (the
 * shelf's 2 m, the basin's 20 m, at the lowest kept level and the levels above), and the rectangles a far draw makes of
 * it carry the shelf's corners shallower than the basin's.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createFarCacheJobs, testTempBase } from '@thirdlight/backend/testing';
import { chunkGrid, createWorldStore, FAR_LIQUID_DEPTH_STEP_M, FAR_LIQUID_RECT_FIELDS, farLiquidRectDepths, farLiquidRects, SHAPE_FULL, VOXEL_ROLE } from '@thirdlight/voxel';
import { FarCacheReader, readFarCacheManifest, writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, describe, expect, it } from 'vitest';

const root = join(testTempBase(), `tl-far-liquid-depth-${process.pid}-${Date.now().toString(36)}`);
const jobs = createFarCacheJobs(new URL('../../../dist/backend/far-cache-worker.mjs', import.meta.url));
afterAll(() => {
  jobs.close();
  rmSync(root, { recursive: true, force: true });
});

const ROCK = 3;
const WATER = 5;

describe('far water depth from a worker build', () => {
  it("keeps a 2 m shelf's and a 20 m basin's depth at every level; the shelf's rectangles are shallower", async () => {
    const worldDir = join(root, 'voxels', 'w');
    mkdirSync(worldDir, { recursive: true });
    const grid = chunkGrid(32);
    const s = createWorldStore(grid);
    // Water up to row -1 (its surface at 0 m) over x, z −64 … 63; west of x 0 a shelf (bed face at row −4: 2 m), east a
    // basin (bed face at row −40: 20 m), rock under both down to row −48.
    for (let x = -64; x < 64; x++) {
      for (let z = -64; z < 64; z++) {
        const bed = x < 0 ? -4 : -40;
        for (let y = -48; y < 0; y++) s.setVoxel(x, y, z, y < bed ? { material: ROCK, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 } : { material: WATER, role: VOXEL_ROLE.liquid, shape: SHAPE_FULL, wetness: 0 });
      }
    }
    writeVoxelWorld(worldDir, { worldId: 'c0112233445566778899aabbccddeeff', edge: 32, layout: 'stacked', footprint: 512 }, s);
    const dir = join(root, 'far');
    await jobs.build(worldDir, dir);
    const m = readFarCacheManifest(dir);
    const r = new FarCacheReader(dir);
    const shelf = 2 / FAR_LIQUID_DEPTH_STEP_M;
    const basin = 20 / FAR_LIQUID_DEPTH_STEP_M;
    for (let level = m.minLevel; level <= Math.min(m.maxLevel, m.minLevel + 2); level++) {
      const span = 32 * 2 ** level;
      const cell = 2 ** level;
      const depths = new Map<number, number>();
      for (const nx of new Set([Math.floor(-64 / span), Math.floor(63 / span)])) {
        for (const nz of new Set([Math.floor(-64 / span), Math.floor(63 / span)])) {
          const ch = r.liquidChannel({ level, nx, ny: -1, nz });
          expect(ch, `level ${level} node ${nx},${nz}`).not.toBeNull();
          for (let k = 0; k < 32; k++) {
            for (let i = 0; i < 32; i++) {
              const wx = (nx * 32 + i) * cell;
              const wz = (nz * 32 + k) * cell;
              if (wx < -64 || wx >= 64 || wz < -64 || wz >= 64) continue;
              expect(ch!.material[k * 32 + i]).toBe(WATER);
              depths.set(ch!.depth[k * 32 + i]!, (depths.get(ch!.depth[k * 32 + i]!) ?? 0) + 1);
            }
          }
          // A far draw's rectangles: the shelf's corners (inside x < 0, clear of the step) shallower than the basin's.
          const rects = farLiquidRects(ch!);
          for (let q = 0; q < rects.length; q += FAR_LIQUID_RECT_FIELDS) {
            const x0 = (nx * 32 + rects[q]!) * cell;
            const x1 = (nx * 32 + rects[q + 2]!) * cell;
            const d = farLiquidRectDepths(rects, q);
            if (x1 <= -cell) expect(d, `shelf rect at x ${x0}…${x1}`).toEqual([shelf, shelf, shelf, shelf]);
            if (x0 >= cell) expect(d, `basin rect at x ${x0}…${x1}`).toEqual([basin, basin, basin, basin]);
          }
        }
      }
      // Every column is the shelf's or the basin's (none at the step: a column there takes one side's cells only).
      expect([...depths.keys()].sort((a, b) => a - b), `level ${level}`).toEqual([shelf, basin]);
      expect(depths.get(shelf), `level ${level}: half the columns`).toBe(depths.get(basin));
    }
  }, 120_000);
});
