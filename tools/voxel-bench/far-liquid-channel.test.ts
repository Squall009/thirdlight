/**
 * The far cache's liquid channel built from real bench worlds on disk (the hilly world's small lake; the dense town
 * with a sea a metre over its ground, composed by the far build from the world's sea mask): every node's channel at
 * the lowest kept level equals a reference read of the cells, column by column (a 2 m column is liquid where any of
 * its 0.5 m cell columns' highest drawn or liquid cell is a liquid, at the highest such surface, in eighths of the
 * node's 2 m cell, in the node holding that cell), and the coarser levels hold the same water. The houses and
 * fences standing out of the town's sea, and the hills round the lake, are checked by that reference.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, seaMaskAt, farCellsDense, FAR_MIN_LEVEL, isFarBodyRole, isLiquidRole, localIndex, mipNodeKey, SHAPE_FULL, type FarCells, type MipNode, type PaletteStore } from '@thirdlight/voxel';
import { buildFarCache, FarCacheReader, FarWorldSource, readVoxelWorldManifest, worldSeaMask, writeVoxelWorld, type FarSea } from '@thirdlight/workspace';
import { afterAll, describe, expect, it } from 'vitest';
import { townWorld } from './town';
import { loadAreaCached } from './world-cache';
import { hillyWorld } from './worlds';

const grid = chunkGrid(32);
const root = join(process.env['TMPDIR'] ?? join(process.cwd(), '.cache'), `tl-far-liquid-channel-${process.pid}`);
afterAll(() => rmSync(root, { recursive: true, force: true }));

function onDisk(name: string, store: PaletteStore): string {
  const dir = join(root, name, 'voxels', 'w');
  mkdirSync(dir, { recursive: true });
  writeVoxelWorld(dir, { worldId: 'c0ffee00112233445566778899aabbcc', edge: 32, layout: 'stacked', footprint: 512 }, store);
  return dir;
}

/**
 * The reference: each 0.5 m cell column of the box read from the top of the world's chunk rows down, cell by cell,
 * to its first liquid (with a fill and a material) or far body; then each 2 m column's highest liquid surface (cells).
 */
function reference(world: FarWorldSource, x0: number, z0: number, x1: number, z1: number, rows: readonly [number, number]): Map<string, { height: number; material: number; node: MipNode }> {
  const e = grid.edge;
  const chunks = new Map<string, FarCells>();
  const cellAt = (x: number, y: number, z: number): { role: number; shape: number; material: number } | null => {
    const cx = Math.floor(x / e), cy = Math.floor(y / e), cz = Math.floor(z / e);
    const key = `${cx},${cy},${cz}`;
    if (!chunks.has(key)) chunks.set(key, world.chunk(cx, cy, cz));
    const d = farCellsDense(grid, chunks.get(key)!);
    if (d === null) return null;
    const i = localIndex(grid, x - cx * e, y - cy * e, z - cz * e);
    return { role: d.role[i]!, shape: d.shape[i]!, material: d.material[i]! };
  };
  const s = 2 ** FAR_MIN_LEVEL;
  const span = e * s;
  const out = new Map<string, { height: number; material: number; node: MipNode }>();
  for (let X = Math.floor(x0 / s); X < Math.ceil(x1 / s); X++) {
    for (let Z = Math.floor(z0 / s); Z < Math.ceil(z1 / s); Z++) {
      let best = -Infinity;
      let material = 0;
      for (let x = X * s; x < X * s + s; x++) {
        for (let z = Z * s; z < Z * s + s; z++) {
          for (let y = (rows[1] + 1) * e - 1; y >= rows[0] * e; y--) {
            const c = cellAt(x, y, z);
            if (c === null) continue;
            const liquid = isLiquidRole(c.role) && c.shape !== 0 && c.material !== 0;
            if (!liquid && !(isFarBodyRole(c.role) && c.shape !== 0)) continue;
            if (liquid && y + c.shape / SHAPE_FULL > best) {
              best = y + c.shape / SHAPE_FULL;
              material = c.material;
            }
            break;
          }
        }
      }
      if (best === -Infinity) continue;
      const row = Math.ceil(best) - 1;
      const ny = Math.floor(row / span);
      const node = { level: FAR_MIN_LEVEL, nx: Math.floor(X / e), ny, nz: Math.floor(Z / e) };
      out.set(`${X},${Z}`, { height: Math.min(255, Math.round(((best - ny * span) / s) * 8)), material, node });
    }
  }
  return out;
}

/** The channels the cache holds over the box's columns at the lowest level, by column, and the liquid columns at the coarsest level. */
function built(cacheDir: string, x0: number, z0: number, x1: number, z1: number, rows: readonly [number, number]): { columns: Map<string, { height: number; material: number; node: MipNode }>; coarse: number } {
  const r = new FarCacheReader(cacheDir);
  const e = grid.edge;
  const s = 2 ** FAR_MIN_LEVEL;
  const columns = new Map<string, { height: number; material: number; node: MipNode }>();
  const nodeSpan = e * s;
  for (let nx = Math.floor(x0 / nodeSpan); nx <= Math.floor((x1 - 1) / nodeSpan); nx++) {
    for (let nz = Math.floor(z0 / nodeSpan); nz <= Math.floor((z1 - 1) / nodeSpan); nz++) {
      for (let ny = Math.floor((rows[0] * e) / nodeSpan); ny <= Math.floor(((rows[1] + 1) * e - 1) / nodeSpan); ny++) {
        const node = { level: FAR_MIN_LEVEL, nx, ny, nz };
        const c = r.liquidChannel(node);
        if (c === null) continue;
        for (let k = 0; k < e; k++) {
          for (let i = 0; i < e; i++) {
            const m = c.material[k * e + i]!;
            if (m === 0) continue;
            const key = `${nx * e + i},${nz * e + k}`;
            expect(columns.has(key), `column ${key} in two nodes`).toBe(false);
            columns.set(key, { height: c.height[k * e + i]!, material: m, node });
          }
        }
      }
    }
  }
  // The coarsest level holds the same water over the whole box.
  const top = r.manifest.maxLevel;
  const tspan = e << top;
  let coarse = 0;
  for (let nx = Math.floor(x0 / tspan); nx <= Math.floor((x1 - 1) / tspan); nx++) {
    for (let nz = Math.floor(z0 / tspan); nz <= Math.floor((z1 - 1) / tspan); nz++) {
      for (let ny = Math.floor((rows[0] * e) / tspan) - 1; ny <= Math.floor(((rows[1] + 1) * e - 1) / tspan); ny++) {
        const c = r.liquidChannel({ level: top, nx, ny, nz });
        if (c !== null) coarse += c.material.filter((m) => m !== 0).length;
      }
    }
  }
  return { columns, coarse };
}

function compare(name: string, want: ReturnType<typeof reference>, got: ReturnType<typeof built>['columns']): void {
  const wrong: string[] = [];
  for (const [k, w] of want) {
    const g = got.get(k);
    if (g === undefined || g.height !== w.height || g.material !== w.material || mipNodeKey(g.node) !== mipNodeKey(w.node)) wrong.push(`${k}: want ${w.height}/${w.material} in ${mipNodeKey(w.node)}, got ${g === undefined ? 'none' : `${g.height}/${g.material} in ${mipNodeKey(g.node)}`}`);
  }
  for (const k of got.keys()) if (!want.has(k)) wrong.push(`${k}: liquid where the cells hold none on top`);
  expect(wrong.slice(0, 10), `${name}: ${wrong.length} columns differ`).toEqual([]);
}

describe('the far liquid channel built from real worlds', () => {
  it("the hilly world's small lake: every 2 m column's surface and liquid as the cells say", { timeout: 180_000 }, async () => {
    const store = createWorldStore(grid);
    const area = [768, 800, 960, 1024] as const;
    loadAreaCached(hillyWorld().grids[0]!, store, area[0], area[1], area[2], area[3]);
    const dir = onDisk('hilly', store);
    const cache = join(dir, '..', '..', 'far');
    await buildFarCache(dir, cache);
    const world = new FarWorldSource(dir);
    const rows = [-4, 8] as const;
    const want = reference(world, area[0], area[1], area[2], area[3], rows);
    const got = built(cache, area[0], area[1], area[2], area[3], rows);
    console.log(JSON.stringify({ hilly: { liquidColumns: want.size, heights: new Set([...want.values()].map((w) => w.height)).size, coarse: got.coarse } }));
    expect(want.size, 'the lake holds water').toBeGreaterThan(200);
    compare('hilly', want, got.columns);
    expect(got.coarse).toBeGreaterThan(0);
  });

  it("the dense town under a sea a metre over its ground: the sea's columns and the ponds, none where houses and fences stand out", { timeout: 180_000 }, async () => {
    const store = createWorldStore(grid);
    loadAreaCached(townWorld({ footprint: 256 }).grids[0]!, store, 0, 0, 256, 256);
    const dir = onDisk('town', store);
    const cache = join(dir, '..', '..', 'far');
    const spec = { level: 1, material: 5 };
    const mask = worldSeaMask(new FarWorldSource(dir), spec);
    expect(mask).not.toBeNull();
    const sea: FarSea = { spec, mask: { ...mask!.mask, revision: readVoxelWorldManifest(dir).revision } };
    await buildFarCache(dir, cache, { sea });
    const world = new FarWorldSource(dir, [], true, sea);
    const rows = [-4, 2] as const;
    const want = reference(world, 0, 0, 256, 256, rows);
    const got = built(cache, 0, 0, 256, 256, rows);
    // The sea's surface: 2 cells over the ground's top face, in node row 0, 4 eighths of its 2 m cell up.
    const atSea = [...want.values()].filter((w) => w.material === 5 && w.height === 4 && w.node.ny === 0).length;
    console.log(JSON.stringify({ town: { liquidColumns: want.size, of: 64 * 64, seaLevelColumns: atSea, coarse: got.coarse } }));
    // The sea reaches the lots the flood from the world's edge opens (a lot fenced round stays dry): each column the
    // mask calls sea is water at the sea's height (a pond under it too); what stands out of it (houses, fences, rims) is not.
    let seaColumns = 0;
    let seaWet = 0;
    // The town's 2 m columns (the mask's box is the region's, wider than the town).
    for (let X = 0; X < 64; X++) {
      for (let Z = 0; Z < 64; Z++) {
        if (!seaMaskAt(sea.mask, X, Z)) continue;
        seaColumns++;
        const w = want.get(`${X},${Z}`);
        if (w !== undefined && w.height === 4 && w.node.ny === 0) seaWet++;
      }
    }
    console.log(JSON.stringify({ seaColumns, seaWet }));
    expect(seaColumns).toBeGreaterThan(2000);
    expect(seaWet).toBe(seaColumns);
    expect(want.size, 'houses stand out of the sea').toBeLessThan(64 * 64);
    compare('town', want, got.columns);
    expect(got.coarse).toBeGreaterThan(0);
  });
});
