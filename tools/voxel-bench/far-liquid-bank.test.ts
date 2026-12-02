/**
 * The far water's bank strips on real worlds on disk, each kept level's nodes handed to the far brick job as the far
 * field hands them (the cache's baked bricks and the stored channel): the dense town's round ponds (water 0.11 m
 * under the grass, a stone rim round each) and the hilly world's small lake (banks sloping through its surface).
 * Past a channel's own liquid columns the far water is drawn only over a column whose drawn ground (the node's
 * bricks) lies under the water at the column's middle: a strip a hair under flat ground is drawn through it from far,
 * so the town's ponds read as square plates reaching past their rims.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, encodeFarLiquidChannel, FAR_LIQUID_HEIGHT_STEPS, FAR_LIQUID_RECT_FIELDS, farBricksInside, farLiquidRects, streamJobHandlers, type FarBricks, type PaletteStore } from '@thirdlight/voxel';
import { buildFarCache, FarCacheReader, writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, describe, expect, it } from 'vitest';
import { zstdDecompress } from './regions';
import { townWorld } from './town';
import { loadAreaCached } from './world-cache';
import { hillyWorld } from './worlds';

const grid = chunkGrid(32);
const root = join(process.env['TMPDIR'] ?? join(process.cwd(), '.cache'), `tl-far-liquid-bank-${process.pid}`);
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The node's drawn ground over a point of its columns (node cells): the highest height its bricks call inside, in 1/64 cells. */
function groundOver(b: FarBricks, x: number, z: number): number {
  for (let y = b.side * 8; y >= 0; y -= 1 / 64) if (farBricksInside(b, [x, y, z])) return y;
  return -Infinity;
}

interface Strips {
  /** Liquid columns of the channels (every kept level). */
  readonly columns: number;
  /** Strip columns drawn past them. */
  readonly strips: number;
  /** Strip columns whose drawn ground at the middle stands at or over the water, as `level:x,z +metres`. */
  readonly overGround: string[];
}

/** Builds the world's far cache and reads every kept level's water over the box (cells) as the far field draws it. */
async function farStrips(name: string, store: PaletteStore, box: readonly [number, number, number, number], rows: readonly [number, number]): Promise<Strips> {
  const dir = join(root, name, 'voxels', 'w');
  mkdirSync(dir, { recursive: true });
  writeVoxelWorld(dir, { worldId: 'c0ffee00112233445566778899aabbcd', edge: 32, layout: 'stacked', footprint: 512 }, store);
  const cache = join(dir, '..', '..', 'far');
  await buildFarCache(dir, cache);
  const r = new FarCacheReader(cache);
  const handlers = streamJobHandlers({ decompress: zstdDecompress });
  let columns = 0;
  let strips = 0;
  const overGround: string[] = [];
  for (let level = r.manifest.minLevel; level <= r.manifest.maxLevel; level++) {
    const cell = 2 ** level;
    const span = grid.edge * cell;
    for (let nx = Math.floor(box[0] / span); nx <= Math.floor((box[2] - 1) / span); nx++) {
      for (let nz = Math.floor(box[1] / span); nz <= Math.floor((box[3] - 1) / span); nz++) {
        for (let ny = Math.floor((rows[0] * grid.edge) / span); ny <= Math.floor(((rows[1] + 1) * grid.edge - 1) / span); ny++) {
          const q = r.liquidChannel({ level, nx, ny, nz });
          if (q === null) continue;
          const baked = r.bricksEntry({ level, nx, ny, nz });
          expect(baked, `node ${level}:${nx},${ny},${nz}'s bricks are baked`).not.toBeNull();
          const job = await handlers['far-bricks']!({ edge: grid.edge, level, node: [nx, ny, nz], cells: [], rules: null, baked, liquid: { stored: encodeFarLiquidChannel(q), raw: true } } as never);
          const out = job.output as FarBricks & { liquid: Uint16Array };
          const own = farLiquidRects(q).length;
          for (let i = 0; i < grid.edge * grid.edge; i++) if (q.material[i] !== 0) columns++;
          for (let i = own; i < out.liquid.length; i += FAR_LIQUID_RECT_FIELDS) {
            const [x0, z0, x1, z1, h] = [out.liquid[i]!, out.liquid[i + 1]!, out.liquid[i + 2]!, out.liquid[i + 3]!, out.liquid[i + 4]!];
            for (let x = x0; x < x1; x++) {
              for (let z = z0; z < z1; z++) {
                strips++;
                const above = groundOver(out, x + 0.5, z + 0.5) - h / FAR_LIQUID_HEIGHT_STEPS;
                if (above >= 0) overGround.push(`${level}:${nx * grid.edge + x},${nz * grid.edge + z} +${(above * cell * 0.5).toFixed(2)} m`);
              }
            }
          }
        }
      }
    }
  }
  return { columns, strips, overGround };
}

describe('the far water past its own columns', () => {
  it("the town's ponds: no strip over the flat grass round their rims, so they stay round from far", { timeout: 180_000 }, async () => {
    const store = createWorldStore(grid);
    loadAreaCached(townWorld({ footprint: 256 }).grids[0]!, store, 0, 0, 256, 256);
    const s = await farStrips('town', store, [0, 0, 256, 256], [-1, 0]);
    console.log(JSON.stringify({ town: { columns: s.columns, strips: s.strips, overGround: s.overGround.length, first: s.overGround.slice(0, 3) } }));
    expect(s.columns, 'the ponds are in the channels').toBeGreaterThan(100);
    expect(s.overGround.slice(0, 8), `${s.overGround.length} strip columns under the grass`).toEqual([]);
  });

  it("the hilly world's lake: strips only where the drawn bank lies under the water at the column's middle", { timeout: 180_000 }, async () => {
    const store = createWorldStore(grid);
    const area = [768, 800, 960, 1024] as const;
    loadAreaCached(hillyWorld().grids[0]!, store, area[0], area[1], area[2], area[3]);
    const s = await farStrips('hilly', store, area, [-4, 8]);
    console.log(JSON.stringify({ hilly: { columns: s.columns, strips: s.strips, overGround: s.overGround.length, first: s.overGround.slice(0, 3) } }));
    expect(s.columns, 'the lake is in the channels').toBeGreaterThan(200);
    expect(s.overGround.slice(0, 8), `${s.overGround.length} strip columns under the bank`).toEqual([]);
  });
});
