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
 *
 * Tiles made out of order, as threads make them (here each tile's plain data
 * cloned, as a thread gets it, and answered last first; the threads themselves
 * are the backend's landscape-threads.test.ts), are the same files, written
 * in the tiles' order.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, fillShapeAt, HEIGHTMAP_STEP_M, recordValue, SHAPE_FULL, valueOf, VOXEL_ROLE, VOXEL_SIZE_M, type VoxelRecord } from '@thirdlight/voxel';
import { afterAll, describe, expect, it } from 'vitest';
import { sha256HexNative } from './digest';
import { coveredCells, heightRange, HEIGHTMAP_PASS_ROWS, RowCount, type HeightmapSpec, type HeightSource } from './heightmap-source';
import { buildHeightmapTile, heightmapBox, newWriteCounts, surfaceRow, writeHeightmapTiles, type HeightmapTileTask, type HeightmapTileThreads } from './heightmap-write';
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
    const put = (name: string, _before: Uint8Array | null, after: Uint8Array | null): void => {
      const r = replaceFile(gridDir, name, after, null);
      if (!r.ok) throw new Error(r.why);
      written.push(name);
    };
    const out = await writeHeightmapTiles(g, source, spec, box, { ground: { gridDir, existing: new Set(), put } }, counts);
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

/** A windowed source of `width` × `height` samples of `at`. */
function sampled(width: number, height: number, unitMax: number, at: (i: number, j: number) => number): HeightSource {
  const rows = (y0: number, count: number): Promise<Float64Array> => {
    const out = new Float64Array(count * width);
    for (let j = 0; j < count; j++) for (let i = 0; i < width; i++) out[j * width + i] = at(i, y0 + j);
    return Promise.resolve(out);
  };
  return { format: 'test', width, height, unitMax, noData: null, windowed: true, rows, close: () => Promise.resolve() };
}

describe('tiles made side by side', () => {
  const g = { grid: chunkGrid(32), layout: 'stacked' as const, footprint: 512 as const, worldId: new Uint8Array(16).fill(9) };
  // Hills round the corner four tiles share, with a hole that holds no data; materials in stripes.
  const PIXELS = [60, 50] as const;
  const NO_DATA = 65535;
  const spec: HeightmapSpec = { image: 'hills.r16', metresPerPixel: 2, heights: { metresPerUnit: 0.01, offset: -30 }, origin: [-61.3, -47.9], material: 3, noData: NO_DATA, materials: { image: 'mats.png', depth: 1.5 } };
  const hills = (): HeightSource => sampled(...PIXELS, 65535, (i, j) => (i > 20 && i < 29 && j > 14 && j < 22 ? NO_DATA : Math.round(4000 + 2200 * Math.sin(i / 8) * Math.cos(j / 7) + 300 * Math.sin(i * 1.3 + j))));
  const stripes = (): HeightSource => sampled(...PIXELS, 255, (i, j) => ((i + j) % 7 === 0 ? 0 : 4 + (i % 3)));

  /** The import written over what `had` holds: every file handed over, in order. */
  async function write(had: ReadonlyMap<string, Uint8Array>, heights: HeightmapSpec, threads?: HeightmapTileThreads): Promise<{ files: Map<string, Uint8Array | null>; order: string[]; grids: Map<string, Uint8Array>; out: Awaited<ReturnType<typeof writeHeightmapTiles>>; counts: ReturnType<typeof newWriteCounts>; columns: number[] }> {
    const gridDir = mkdtempSync(join(base, 'side-'));
    for (const [name, bytes] of had) writeFileSync(join(gridDir, name), bytes);
    const source = hills();
    const counts = newWriteCounts();
    const range = await heightRange(source, heights, counts.rows);
    const box = heightmapBox(coveredCells(heights, source.width, source.height), range!, 32);
    const files = new Map<string, Uint8Array | null>();
    const order: string[] = [];
    const grids = new Map<string, Uint8Array>();
    const mats = { source: stripes(), rows: new RowCount(), columns: new Float64Array(16) };
    const outputs = { ground: { gridDir, existing: new Set(had.keys()), put: (name: string, _before: Uint8Array | null, after: Uint8Array | null) => void (files.set(name, after), order.push(name)) }, levels: { layerId: 2, put: (name: string, bytes: Uint8Array) => void grids.set(name, bytes) } };
    const out = await writeHeightmapTiles(g, source, heights, box, outputs, counts, mats, threads);
    return { files, order, grids, out, counts, columns: [...mats.columns] };
  }

  /** Tiles made as threads make them, each from its own copy of the task, every other one after the one that follows it. */
  function side(threads: number): HeightmapTileThreads & { most: number; finished: string[] } {
    let [now, n] = [0, 0];
    const s = {
      threads,
      most: 0,
      finished: [] as string[],
      run: async (task: HeightmapTileTask) => {
        s.most = Math.max(s.most, ++now);
        const own = structuredClone(task);
        await new Promise((go) => setTimeout(go, n++ % 2 === 0 ? 20 : 0));
        const files: { name: string; before: Uint8Array | null; after: Uint8Array | null }[] = [];
        const made = buildHeightmapTile(own, (name, before, after) => files.push({ name, before, after }));
        s.finished.push(`${own.rz},${own.rx}`);
        now--;
        return { ...made, files };
      },
    };
    return s;
  }

  const digests = (files: ReadonlyMap<string, Uint8Array | null>): [string, string | null][] => [...files].map(([name, bytes]) => [name, bytes === null ? null : sha256HexNative(bytes)]);

  it('are the files one after another makes, over an empty world and over ground there already, handed over in the same order', async () => {
    const empty = await write(new Map(), spec);
    const ground = new Map([...empty.files].flatMap(([n, b]) => (b === null ? [] : [[n, b] as const])));
    // The same picture again, lower and moved: some of the old ground stays, some goes to air.
    const lower: HeightmapSpec = { ...spec, heights: { metresPerUnit: 0.004, offset: -45 }, origin: [-50, -47.9] };
    for (const [had, heights, alone] of [[new Map<string, Uint8Array>(), spec, empty], [ground, lower, await write(ground, lower)]] as const) {
      const threads = side(3);
      const made = await write(had, heights, threads);
      expect(made.order).toEqual(alone.order);
      expect(digests(made.files)).toEqual(digests(alone.files));
      expect(digests(made.grids)).toEqual(digests(alone.grids));
      expect([made.out, made.columns, made.counts.tiles, made.counts.built, made.counts.uniform]).toEqual([alone.out, alone.columns, alone.counts.tiles, alone.counts.built, alone.counts.uniform]);
      // More than one was made at once, never more than a thread each and one waiting; not in the order they were handed over.
      expect(threads.most).toBeGreaterThan(1);
      expect(threads.most).toBeLessThanOrEqual(4);
      expect([threads.finished.length, threads.finished[0] === '-1,-1']).toEqual([4, false]);
    }
  }, 60_000);

  it('hold the ground of the picture: full under the surface, its own cell filled to its share, air over it, none in the hole', async () => {
    // Placed so that every fourth cell's centre is a pixel's centre: those columns take the pixel's height as it is.
    const near: HeightmapSpec = { ...spec, origin: [-60.25, -47.75] };
    const cellOf = (axis: 0 | 1, pixel: number): number => (near.origin[axis] + (pixel + 0.5) * near.metresPerPixel) / VOXEL_SIZE_M - 0.5;
    const { files, out } = await write(new Map(), near);
    const gridDir = mkdtempSync(join(base, 'read-'));
    for (const [name, bytes] of files) writeFileSync(join(gridDir, name), bytes!);
    const { world } = await RegionWorld.open(gridDir, { grid: g.grid, worldId: g.worldId, layout: g.layout, footprint: g.footprint }, [...out.regions]);
    const rec: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
    const at = (x: number, y: number, z: number): number => valueOf(world.store.voxelAt(x, y, z, rec));
    const ground = (material: number, share = SHAPE_FULL): number => recordValue(material, VOXEL_ROLE.terrain, share, 0);
    const [heights, mats] = [await hills().rows(0, PIXELS[1]), await stripes().rows(0, PIXELS[1])];
    // Under the lowest surface, over the import's bottom.
    const deep = -90;
    const seen = { hole: 0, partial: 0 };
    for (let j = 0; j < PIXELS[1]; j += 2) for (let i = 0; i < PIXELS[0]; i += 2) {
      const [x, z, sample, mat] = [cellOf(0, i), cellOf(1, j), heights[j * PIXELS[0] + i]!, mats[j * PIXELS[0] + i]!];
      if (sample === NO_DATA) {
        seen.hole++;
        expect(at(x, deep, z)).toBe(0);
        continue;
      }
      const level = (Math.round((-30 + sample * 0.01) / HEIGHTMAP_STEP_M) * HEIGHTMAP_STEP_M) / VOXEL_SIZE_M;
      const top = surfaceRow(level);
      if (fillShapeAt(level, top) !== SHAPE_FULL) seen.partial++;
      // 1.5 m of the picture's material (its 0 samples: the import's own), the import's under it.
      const own = mat === 0 ? 3 : mat;
      expect([top + 1, top, top - 1, top - 2, top - 3, deep].map((y) => at(x, y, z)), `pixel ${i}, ${j}`).toEqual([0, ground(own, fillShapeAt(level, top)), ground(own), ground(own), ground(3), ground(3)]);
    }
    expect(seen.hole).toBeGreaterThan(8);
    expect(seen.partial).toBeGreaterThan(500);
  }, 60_000);
});
