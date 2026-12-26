/**
 * A heightmap written into a world's grid a region tile column at a time:
 * the ground of one terrain material from the import's bottom up to the
 * surface under each cell column, the surface's cell filled to the share of
 * it under the surface (so a slope is soft, not stepped: the soft mesher
 * draws the fill), and every cell above it in the columns cleared to air.
 * Columns the image does not cover, or whose sample holds no data, are left
 * as they were; so are cells below the bottom.
 *
 * With a materials image, each column's material (its pixel nearest the
 * column's centre) fills its surface cell and the cells under it to the
 * image's depth, the import's material under that; its rows are held by a
 * second window over the same rows.
 *
 * A tile is a job of its own ({@link HeightmapTileTask}): plain data in, its
 * files' bytes out. With threads ({@link HeightmapTileThreads}) several are
 * made side by side, and this thread reads the image and writes the files, a
 * tile at a time in the tiles' order; without them it makes each one too.
 *
 * Memory: the tiles are written in rows of tiles, top to bottom (z), each
 * row's tiles left to right; only the image rows one tile row samples are
 * held ({@link RowWindow}: the tile's 256 m in pixels, plus one row each
 * side for the mix), with one tile's column heights (512 × 512 floats) and
 * one region file of it (its bytes as read, the entries being written) at a
 * time; with threads, those of the tiles in hand (one a thread and one
 * waiting) and the image rows of the tile rows they lie in. Counted in
 * {@link HeightmapWriteCounts}, never timed. Nothing is
 * kept per chunk written: what changed is the box and the region files (a
 * list per chunk grows with the area, millions over a few km, and took the
 * backend past V8's heap).
 *
 * Chunks are classified before any cell is touched: a chunk wholly under
 * the surface of every column is a uniform entry, one wholly over it (with
 * nothing in it) stays air; only the chunks the surface cuts (or that hold
 * cells already) are built cell by cell and encoded. Chunks outside the
 * import's columns or under its bottom are carried over as the file held
 * them (their stored bytes, untouched).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { orderedLimited } from '@thirdlight/shared';
import {
  chunkGrid,
  chunksPerRegionSide,
  createDenseChunk,
  decodeDenseChunk,
  encodeDenseChunk,
  fillShapeAt,
  HEIGHTMAP_NO_LEVEL,
  HEIGHTMAP_STEP_M,
  packRegionChunk,
  parseRegionFileName,
  regionChunkCodecBytes,
  regionFileName,
  RegionIndex,
  recordValue,
  SHAPE_FULL,
  valueMaterial,
  valueRole,
  valueShape,
  valueWetness,
  VOXEL_ROLE,
  VOXEL_SIZE_M,
  WORLD_GRID_ID,
  writeRegion,
  type CellBox,
  type ChunkGrid,
  type DenseChunk,
  type RegionEntry,
  type RegionFootprint,
  type RegionLayout,
} from '@thirdlight/voxel';
import { encodeHeightmapGrid, type HeightmapLevelsPut } from './heightmap-layer';
import { BandSamples, bandRows, heightAt, nearestPixel, noDataOf, rowSpan, RowCount, RowWindow, type HeightmapSpec, type HeightSource, type RowBand } from './heightmap-source';
import { zstdCompress, zstdDecompress } from './voxel-world-files';

/** Whole chunks of ground an import keeps under the chunk its lowest surface lies in (as a flat start). */
export const HEIGHTMAP_CHUNKS_BELOW = 2;

/** What a write held at most at once, and what it wrote (the memory bound's proof is these counts). */
export interface HeightmapWriteCounts {
  /** Image rows held at once (the window, or a strip of the range pass). */
  readonly rows: RowCount;
  /** Region files held in memory at once (read and being written, over the tiles in hand). */
  regionsMost: number;
  /** Tiles (region tile columns) written. */
  tiles: number;
  /** Chunks built cell by cell (the surface cut them or they held cells). */
  built: number;
  /** Chunks written as one value (wholly in the ground). */
  uniform: number;
}

export const newWriteCounts = (): HeightmapWriteCounts => ({ rows: new RowCount(), regionsMost: 0, tiles: 0, built: 0, uniform: 0 });

/** The world's storage the write follows. */
export interface HeightmapGrid {
  readonly grid: ChunkGrid;
  readonly layout: RegionLayout;
  readonly footprint: RegionFootprint;
  readonly worldId: Uint8Array;
}

/** Where an import writes: the cells (x, z its columns; y from its bottom to its highest surface cell). */
export interface HeightmapBox {
  readonly box: CellBox;
}

/** The box a heightmap's samples make: its covered columns, and from the bottom under the lowest surface up to the highest. */
export function heightmapBox(covered: { minX: number; maxX: number; minZ: number; maxZ: number }, range: { min: number; max: number }, edge: number): CellBox {
  const low = Math.floor(range.min / VOXEL_SIZE_M);
  const bottom = (Math.floor((low - 1) / edge) - HEIGHTMAP_CHUNKS_BELOW) * edge;
  return { minX: covered.minX, maxX: covered.maxX, minY: bottom, maxY: Math.ceil(range.max / VOXEL_SIZE_M) - 1, minZ: covered.minZ, maxZ: covered.maxZ };
}

/**
 * A materials image read beside the heights (the same pixel size and placement): its source, the rows its window held
 * at most, and the columns written by material id (the import's own material for a 0 sample).
 */
export interface HeightmapMaterialsRead {
  readonly source: HeightSource;
  readonly rows: RowCount;
  readonly columns: Float64Array;
}

/** The topmost cell a surface at `level` (cells) fills: its partial cell, or the full one under a share too thin to hold. */
export function surfaceRow(level: number): number {
  const t = Math.ceil(level) - 1;
  return fillShapeAt(level, t) > 0 ? t : t - 1;
}

/** A region file the write replaced: its bytes before (null: it was not there) and after (null: it went, all air). */
export type HeightmapFileWrite = (name: string, before: Uint8Array | null, after: Uint8Array | null) => void;

/** The world grid's files an import writes: over those `existing` names (read, and kept outside the columns). */
export interface HeightmapGroundFiles {
  readonly gridDir: string;
  readonly existing: ReadonlySet<string>;
  /** Writes a file the import replaced. */
  readonly put: HeightmapFileWrite;
}

/** The column grids of a heightmap layer an import writes (heightmap-layer.ts). */
export interface HeightmapLayerGrids {
  /** The layer's id (its grids' header). */
  readonly layerId: number;
  /** Writes a grid. */
  readonly put: HeightmapLevelsPut;
}

/** What an import makes of the image: the world grid's ground, a heightmap layer's grids, or both from one reading. */
export interface HeightmapOutputs {
  readonly ground?: HeightmapGroundFiles;
  readonly levels?: HeightmapLayerGrids;
}

/**
 * One region tile column of an import: everything it is made from, so any thread can make it. The image's rows are
 * shared memory; the region files it writes over are read by the thread that makes it.
 */
export interface HeightmapTileTask {
  readonly edge: ChunkGrid['edge'];
  readonly layout: RegionLayout;
  readonly footprint: RegionFootprint;
  readonly worldId: Uint8Array;
  readonly spec: HeightmapSpec;
  readonly image: Pick<HeightSource, 'width' | 'height' | 'unitMax' | 'noData'>;
  readonly rows: RowBand;
  /** The same rows of the materials image. */
  readonly materials?: RowBand;
  readonly box: CellBox;
  readonly rx: number;
  readonly rz: number;
  /** The world grid's folder and its files in this column now (absent: the ground is not written). */
  readonly ground?: { readonly gridDir: string; readonly files: readonly string[] };
  /** The heightmap layer whose grid is made (absent: none is). */
  readonly layerId?: number;
}

/** What a tile's job made besides its region files. */
export interface HeightmapTileMade {
  readonly cells: number;
  /** The highest cell written over in chunks the files held (the box's top: none above it). */
  readonly top: number;
  readonly built: number;
  readonly uniform: number;
  /** Columns written by material id, with a materials image. */
  readonly columns: ReadonlyArray<readonly [number, number]>;
  /** The heightmap layer's grid of the column (null: no column of it holds data, or none was asked). */
  readonly level: { readonly name: string; readonly bytes: Uint8Array } | null;
}

/** A tile made on another thread: its region files held until they are written. */
export interface HeightmapTileResult extends HeightmapTileMade {
  readonly files: ReadonlyArray<{ readonly name: string; readonly before: Uint8Array | null; readonly after: Uint8Array | null }>;
}

/** Threads that make an import's tiles. */
export interface HeightmapTileThreads {
  /** Tiles made at once. */
  readonly threads: number;
  run(task: HeightmapTileTask): Promise<HeightmapTileResult>;
}

/**
 * Writes the image over `box` (from {@link heightmapBox}) a region tile column at a time: the world grid's region
 * files, a heightmap layer's grids, or both, each file handed to its `put` in the tiles' order. Returns the cells
 * written, the names of the region files and grids after, and the highest cell row it wrote or cleared.
 */
export async function writeHeightmapTiles(g: HeightmapGrid, source: HeightSource, spec: HeightmapSpec, box: CellBox, out: HeightmapOutputs, counts: HeightmapWriteCounts, mats?: HeightmapMaterialsRead, threads?: HeightmapTileThreads): Promise<{ cells: number; regions: Set<string>; levels: Set<string>; top: number }> {
  const tileCells = chunksPerRegionSide(g.grid, g.footprint) * g.grid.edge;
  const image = { width: source.width, height: source.height, unitMax: source.unitMax, noData: noDataOf(spec, source) };
  const regions = new Set(out.ground?.existing);
  const levels = new Set<string>();
  // The world grid's files now, by their tile column.
  const now = new Map<string, string[]>();
  for (const name of regions) {
    const t = parseRegionFileName(g.layout, name);
    if (t === null) continue;
    const at = `${t.rx},${t.rz}`;
    now.set(at, [...(now.get(at) ?? []), name]);
  }
  const window = new RowWindow(source, new RowCount());
  // A materials image: its own window over the same rows.
  const matWindow = mats === undefined ? null : new RowWindow(mats.source, mats.rows);
  /** The bands tiles are being made from, and how many each. */
  const bands = new Map<RowBand, number>();
  const holdRows = (): void => counts.rows.hold([...bands.keys()].reduce((n, b) => n + bandRows(b), 0));
  const [rx0, rx1, rz0, rz1] = [Math.floor(box.minX / tileCells), Math.floor(box.maxX / tileCells), Math.floor(box.minZ / tileCells), Math.floor(box.maxZ / tileCells)];
  async function* tasks(): AsyncGenerator<HeightmapTileTask> {
    for (let rz = rz0; rz <= rz1; rz++) {
      const [lo, hi] = rowSpan(spec, Math.max(box.minZ, rz * tileCells), Math.min(box.maxZ, rz * tileCells + tileCells - 1));
      const rows = await window.need(lo, hi);
      const materials = await matWindow?.need(lo, hi);
      bands.set(rows, rx1 - rx0 + 1);
      holdRows();
      for (let rx = rx0; rx <= rx1; rx++) {
        yield {
          edge: g.grid.edge,
          layout: g.layout,
          footprint: g.footprint,
          worldId: g.worldId,
          spec,
          image,
          rows,
          ...(materials !== undefined ? { materials } : {}),
          box,
          rx,
          rz,
          ...(out.ground !== undefined ? { ground: { gridDir: out.ground.gridDir, files: now.get(`${rx},${rz}`) ?? [] } } : {}),
          ...(out.levels !== undefined ? { layerId: out.levels.layerId } : {}),
        };
      }
    }
  }
  const put: HeightmapFileWrite = (name, before, after) => {
    out.ground!.put(name, before, after);
    if (after === null) regions.delete(name);
    else regions.add(name);
  };
  let cells = 0;
  let top = box.maxY;
  /** Files of tiles made and not yet written, and tiles being made. */
  let waiting = 0;
  let making = 0;
  const made = orderedLimited(tasks(), threads === undefined ? 1 : threads.threads + 1, async (task): Promise<{ task: HeightmapTileTask; tile: HeightmapTileMade; files: HeightmapTileResult['files'] }> => {
    // In this thread each region file is written as it is made, so one is held.
    if (threads === undefined) {
      counts.regionsMost = Math.max(counts.regionsMost, 1);
      return { task, tile: buildHeightmapTile(task, put), files: [] };
    }
    making++;
    try {
      const tile = await threads.run(task);
      waiting += tile.files.length;
      counts.regionsMost = Math.max(counts.regionsMost, waiting + making - 1);
      return { task, tile, files: tile.files };
    } finally {
      making--;
    }
  });
  for await (const { task, tile, files } of made) {
    for (const f of files) put(f.name, f.before, f.after);
    waiting -= files.length;
    if (tile.level !== null) {
      out.levels!.put(tile.level.name, tile.level.bytes);
      levels.add(tile.level.name);
    }
    cells += tile.cells;
    top = Math.max(top, tile.top);
    counts.tiles++;
    counts.built += tile.built;
    counts.uniform += tile.uniform;
    for (const [id, n] of tile.columns) mats!.columns[id]! += n;
    const left = bands.get(task.rows)! - 1;
    if (left === 0) bands.delete(task.rows);
    else bands.set(task.rows, left);
  }
  window.release();
  matWindow?.release();
  counts.rows.hold(0);
  return { cells, regions, levels, top };
}

/**
 * Makes one tile: its columns' surfaces sampled from the rows, the heightmap layer's grid of them, and the world
 * grid's region files of the column, each handed to `put` as it is made.
 */
export function buildHeightmapTile(t: HeightmapTileTask, put: HeightmapFileWrite): HeightmapTileMade {
  const { spec, image, box, rx, rz } = t;
  const grid = chunkGrid(t.edge);
  const E = grid.edge;
  const side = chunksPerRegionSide(grid, t.footprint);
  const tileCells = side * E;
  const rows = new BandSamples(t.rows);
  const matRows = t.materials === undefined ? null : new BandSamples(t.materials);
  const [x0, x1, z0, z1] = [Math.max(box.minX, rx * tileCells), Math.min(box.maxX, rx * tileCells + tileCells - 1), Math.max(box.minZ, rz * tileCells), Math.min(box.maxZ, rz * tileCells + tileCells - 1)];
  // The tile's column surfaces in cells (NaN: not the import's, or no data), a layer's grid of them in its own steps, and
  // with a materials image each column's material.
  const levels = new Float32Array(tileCells * tileCells).fill(NaN);
  const steps = t.layerId === undefined ? null : new Int32Array(tileCells * tileCells).fill(HEIGHTMAP_NO_LEVEL);
  const colMat = matRows === null ? null : new Uint16Array(tileCells * tileCells);
  const columns = new Map<number, number>();
  for (let z = z0; z <= z1; z++)
    for (let x = x0; x <= x1; x++) {
      const k = (x - rx * tileCells) * tileCells + (z - rz * tileCells);
      const metres = heightAt(rows, image, spec, image.noData, x, z);
      if (Number.isNaN(metres)) continue;
      levels[k] = metres / VOXEL_SIZE_M;
      if (steps !== null) steps[k] = Math.round(metres / HEIGHTMAP_STEP_M);
      if (colMat === null) continue;
      const v = matRows!.at(nearestPixel(spec.origin[0], spec.metresPerPixel, image.width, x), nearestPixel(spec.origin[1], spec.metresPerPixel, image.height, z));
      const id = v === 0 ? spec.material : v;
      colMat[k] = id;
      columns.set(id, (columns.get(id) ?? 0) + 1);
    }
  const level = steps === null ? null : encodeHeightmapGrid(t, t.layerId!, steps, { x0, x1, z0, z1 });
  const made = { cells: 0, top: box.maxY, built: 0, uniform: 0 };
  if (t.ground !== undefined) buildGround(t, t.ground, grid, levels, colMat, { x0, x1, z0, z1 }, put, made);
  return { ...made, columns: [...columns], level };
}

/** The world grid's region files of one tile: the ground under its columns' surfaces. */
function buildGround(t: HeightmapTileTask, ground: NonNullable<HeightmapTileTask['ground']>, grid: ChunkGrid, levels: Float32Array, colMat: Uint16Array | null, at: { x0: number; x1: number; z0: number; z1: number }, put: HeightmapFileWrite, made: { cells: number; top: number; built: number; uniform: number }): void {
  const { spec, box, rx, rz, layout } = t;
  const E = grid.edge;
  const side = chunksPerRegionSide(grid, t.footprint);
  const tileCells = side * E;
  const full = recordValue(spec.material, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
  // How deep a materials image's materials reach, in cells.
  const depthCells = spec.materials === undefined ? 0 : spec.materials.depth / VOXEL_SIZE_M;
  const dense = createDenseChunk(grid);
  const cyLo = Math.floor(box.minY / E);
  const cyHi = Math.floor(box.maxY / E);
  // Each chunk column's columns at a glance: how many the import covers, its lowest and highest surface, and whether
  // any takes a material other than the import's.
  const covers = new Int32Array(side * side);
  const lows = new Float32Array(side * side).fill(Infinity);
  const highs = new Float32Array(side * side).fill(-Infinity);
  const mixed = new Uint8Array(side * side);
  for (let x = 0; x < tileCells; x++)
    for (let z = 0; z < tileCells; z++) {
      const l = levels[x * tileCells + z]!;
      if (Number.isNaN(l)) continue;
      const k = (x >> grid.shift) * side + (z >> grid.shift);
      covers[k]!++;
      if (l < lows[k]!) lows[k] = l;
      if (l > highs[k]!) highs[k] = l;
      if (colMat !== null && colMat[x * tileCells + z] !== spec.material) mixed[k] = 1;
    }
  const [cx0, cx1, cz0, cz1] = [Math.floor(at.x0 / E), Math.floor(at.x1 / E), Math.floor(at.z0 / E), Math.floor(at.z1 / E)];
  // The stacks: those the box reaches, and those the column holds already above it (their cells over the surface are cleared).
  const held = new Set(ground.files);
  const stacks = new Set<number>();
  for (let cy = cyLo; cy <= cyHi; cy++) stacks.add(layout === 'stacked' ? Math.floor(cy / side) : 0);
  if (layout === 'stacked')
    for (const name of held) {
      const f = parseRegionFileName(layout, name);
      if (f !== null && f.ry > Math.floor(cyHi / side)) stacks.add(f.ry);
    }
  for (const ry of [...stacks].sort((a, b) => a - b)) {
    const name = regionFileName(layout, rx, ry, rz);
    const path = join(ground.gridDir, name);
    const before = held.has(name) && existsSync(path) ? new Uint8Array(readFileSync(path)) : null;
    const place = { worldId: t.worldId, gridId: WORLD_GRID_ID, layout, grid, footprint: t.footprint, rx, ry, rz };
    const index = before === null ? null : RegionIndex.parse(before, { expect: place });
    const out: RegionEntry[] = [];
    const done = new Set<number>();
    const key = (cx: number, cy: number, cz: number): number => ((cx - rx * side) * side + (cz - rz * side)) * 4096 + (cy - (layout === 'stacked' ? ry * side : -2048));
    const cyFrom = layout === 'stacked' ? ry * side : -Infinity;
    const cyTo = layout === 'stacked' ? ry * side + side - 1 : Infinity;
    /** One chunk of the import's columns: written from what it held (`had`: null air, a number its one value, else its cells read into `dense`). */
    const build = (cx: number, cy: number, cz: number, had: null | number | (() => void)): void => {
      const y0 = cy * E;
      const k = (cx - rx * side) * side + (cz - rz * side);
      const covered = covers[k]!;
      const lowest = lows[k]!;
      const highest = highs[k]!;
      const whole = covered === E * E && y0 >= box.minY;
      if (covered === 0 || y0 + E <= box.minY) {
        if (had === null) return;
        const i = index!.find(cx, cy, cz);
        out.push(index!.entry(i, before!)!);
        return;
      }
      if (had !== null) made.top = Math.max(made.top, y0 + E - 1);
      // Wholly in the ground and under every column's material depth (a surface cell sits at most a cell under its level).
      if (whole && lowest >= y0 + E && (mixed[k] === 0 || lowest - 1 - depthCells >= y0 + E)) {
        out.push({ cx, cy, cz, uniform: full });
        made.uniform++;
        made.cells += E * E * E;
        return;
      }
      if (whole && highest <= y0 && (had === null || typeof had === 'number')) {
        made.cells += had === null ? 0 : E * E * E;
        return;
      }
      if (had === null && highest <= y0) return;
      // Built column by column over what the chunk held.
      if (typeof had === 'function') had();
      else fillDense(dense, had ?? 0);
      const from = Math.max(0, box.minY - y0);
      for (let lx = 0; lx < E; lx++)
        for (let lz = 0; lz < E; lz++) {
          const c = (cx * E + lx - rx * tileCells) * tileCells + (cz * E + lz - rz * tileCells);
          const l = levels[c]!;
          if (Number.isNaN(l)) continue;
          // The column's material from its surface cell down `depthCells` cells; the import's own under it.
          const own = colMat === null ? spec.material : colMat[c]!;
          const cut = colMat === null ? -Infinity : surfaceRow(l) - depthCells + 1;
          fillColumn(dense, ((lx << grid.shift) | lz) << grid.shift, from, E, l - y0, cut - y0, own, spec.material);
          made.cells += E - from;
        }
      made.built++;
      const bytes = encodeDenseChunk(grid, dense);
      if (bytes !== null) out.push(packRegionChunk(grid, cx, cy, cz, bytes, 'zstd', zstdCompress));
    };
    // What the file holds: kept as it is outside the columns, else written over.
    if (index !== null) {
      for (let i = 0; i < index.size; i++) {
        const c = index.coordOf(i);
        done.add(key(c.cx, c.cy, c.cz));
        if (c.cx < cx0 || c.cx > cx1 || c.cz < cz0 || c.cz > cz1) {
          out.push(index.entry(i, before!)!);
          continue;
        }
        const read = index.read(i, before!);
        build(c.cx, c.cy, c.cz, read.kind === 'uniform' ? read.value : () => decodeDenseChunk(grid, regionChunkCodecBytes(grid, read, zstdDecompress), dense));
      }
    }
    // The chunks of the box's rows the file did not hold.
    for (let cy = Math.max(cyLo, cyFrom); cy <= Math.min(cyHi, cyTo); cy++) for (let cx = cx0; cx <= cx1; cx++) for (let cz = cz0; cz <= cz1; cz++) if (!done.has(key(cx, cy, cz))) build(cx, cy, cz, null);
    const after = out.length === 0 ? null : writeRegion({ ...place, compressor: 'zstd' }, out);
    if (before === null && after === null) continue;
    put(name, before, after);
  }
}

/**
 * One column of a chunk (its cells lie side by side from index `i0`, bottom up) from row `from` up, under a surface at
 * `level` cells over the chunk's bottom: full ground, the surface's cell filled to its share, air over it; cells from
 * row `cut` up take `own`, those under it `base`.
 */
function fillColumn(d: DenseChunk, i0: number, from: number, edge: number, level: number, cut: number, own: number, base: number): void {
  const { material, role, shape, wetness } = d;
  // The rows wholly under the surface (fillShapeAt: a share of one or more), then its own cell's share.
  const surface = Math.floor(level);
  const fullTo = Math.min(edge, surface);
  let y = from;
  for (; y < fullTo; y++) {
    const i = i0 + y;
    material[i] = y >= cut ? own : base;
    role[i] = VOXEL_ROLE.terrain;
    shape[i] = SHAPE_FULL;
    wetness[i] = 0;
  }
  if (y < edge && y === surface) {
    const share = fillShapeAt(level, y);
    if (share > 0) {
      const i = i0 + y;
      material[i] = y >= cut ? own : base;
      role[i] = VOXEL_ROLE.terrain;
      shape[i] = share;
      wetness[i] = 0;
      y++;
    }
  }
  for (; y < edge; y++) {
    const i = i0 + y;
    material[i] = 0;
    role[i] = 0;
    shape[i] = 0;
    wetness[i] = 0;
  }
}

function fillDense(d: DenseChunk, v: number): void {
  d.material.fill(valueMaterial(v));
  d.role.fill(valueRole(v));
  d.shape.fill(valueShape(v));
  d.wetness.fill(valueWetness(v));
}
