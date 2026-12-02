/**
 * A 4 × 4 km heightmap written region by region within its memory bound: a
 * 4096 × 4096 image at 1 m a pixel (a source that counts the rows it is
 * asked for, as a strip reader's file reads would be) written into a new
 * world's grid folder on disk. The bound is counted, never timed: the image
 * rows held at once (one tile row's 256 m of rows and one row for the mix,
 * never the image), one region file in memory at a time, every one of the
 * 16 × 16 tiles written once, each image row read once by the height pass
 * and once by the write. The field is level at a chunk's top, so every chunk
 * is one value or air and the test writes 4 km in seconds; the cells of a
 * sloping import are the HTTP test's (voxel-heightmap.test.ts).
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, recordValue, SHAPE_FULL, valueOf, VOXEL_ROLE, type VoxelRecord } from '@thirdlight/voxel';
import { afterAll, describe, expect, it } from 'vitest';
import { coveredCells, heightRange, HEIGHTMAP_PASS_ROWS, type HeightmapSpec, type HeightSource } from './heightmap-source';
import { heightmapBox, newWriteCounts, writeHeightmapTiles } from './heightmap-write';
import { RegionWorld, replaceFile } from './voxel-world-files';

const base = mkdtempSync(join(tmpdir() === '/tmp' ? join(process.env.HOME ?? '.', '.cache', 'tmp') : tmpdir(), 'tl-heightmap-4km-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** A windowed source of `size` × `size` samples all `value`, counting the rows each call asks for. */
function levelSource(size: number, value: number): HeightSource & { asked: number; largest: number } {
  const s = {
    format: 'test',
    width: size,
    height: size,
    unitMax: 65535,
    noData: null,
    windowed: true,
    asked: 0,
    largest: 0,
    rows: (y0: number, count: number) => {
      if (y0 < 0 || y0 + count > size) throw new Error(`rows ${y0} … ${y0 + count - 1} outside the image`);
      s.asked += count;
      s.largest = Math.max(s.largest, count);
      return Promise.resolve(new Float64Array(count * size).fill(value));
    },
    close: () => Promise.resolve(),
  };
  return s;
}

describe('a 4 km heightmap import', () => {
  it('writes 16 × 16 region tiles a tile at a time, holding one tile row of image rows and one region file at once', async () => {
    const size = 4096;
    // 16 m: half a metre a unit, at sample 32 (a chunk's top: 32 cells).
    const spec: HeightmapSpec = { image: 'land.r16', metresPerPixel: 1, heights: { metresPerUnit: 0.5, offset: 0 }, origin: [-2048, -2048], material: 3 };
    const source = levelSource(size, 32);
    const counts = newWriteCounts();
    const range = await heightRange(source, spec, counts.rows);
    expect(range).toEqual({ min: 16, max: 16 });
    const box = heightmapBox(coveredCells(spec, size, size), range!, 32);
    expect(box).toEqual({ minX: -4096, maxX: 4095, minZ: -4096, maxZ: 4095, minY: -64, maxY: 31 });
    const gridDir = join(base, 'grid-0');
    mkdirSync(gridDir, { recursive: true });
    const written: string[] = [];
    const g = { grid: chunkGrid(32), layout: 'stacked' as const, footprint: 512 as const, worldId: new Uint8Array(16).fill(7) };
    const out = await writeHeightmapTiles(gridDir, g, source, spec, box, new Set(), (name, _before, after) => {
      const r = replaceFile(gridDir, name, after, null);
      if (!r.ok) throw new Error(r.why);
      written.push(name);
    }, counts);
    // Every tile once; two region files each (the ground, −32 … 16 m, lies in the stacks under and over 0 m), none written twice.
    expect(counts.tiles).toBe(256);
    expect(written.length).toBe(512);
    expect(new Set(written).size).toBe(512);
    expect(readdirSync(gridDir).filter((n) => n.endsWith('.vxr')).length).toBe(512);
    // The memory bound: rows of one tile row (256 m at 1 m a pixel, and one each side for the mix), never the image's 4096.
    expect(counts.rows.most).toBeLessThanOrEqual(Math.max(HEIGHTMAP_PASS_ROWS, 256 + 2));
    expect(counts.rows.most).toBeGreaterThanOrEqual(256);
    expect(counts.regionsMost).toBe(1);
    // Each row read once by the height pass and once by the write; no request larger than a pass's strip or a tile row's rows.
    expect(source.asked).toBe(2 * size);
    expect(source.largest).toBeLessThanOrEqual(258);
    // Three chunks under every chunk column (the surface at a chunk's top, two below it), each one value; none built cell by cell.
    expect(counts.uniform).toBe(256 * 16 * 16 * 3);
    expect(counts.built).toBe(0);
    expect(out.cells).toBe(8192 * 8192 * 96);
    // The ground read back at two corners and the middle: full terrain up to 16 m, air above.
    const opened = await RegionWorld.open(gridDir, { grid: g.grid, worldId: g.worldId, layout: g.layout, footprint: g.footprint }, written.filter((n) => /r\.(-8|7|0)\.(-1|0)\.(-8|7|0)\.vxr$/.test(n)));
    const w = opened.world;
    const ground = recordValue(3, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
    const rec: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
    const at = (x: number, y: number, z: number): number => valueOf(w.store.voxelAt(x, y, z, rec));
    for (const [x, z] of [[-4096, -4096], [4095, 4095], [0, 0]] as const) expect([at(x, 31, z), at(x, 32, z), at(x, -64, z), at(x, -65, z)]).toEqual([ground, 0, ground, 0]);
  }, 120_000);
});
