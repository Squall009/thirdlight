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
 * Memory: the tiles are written in rows of tiles, top to bottom (z), each
 * row's tiles left to right; only the image rows one tile row samples are
 * held ({@link RowWindow}: the tile's 256 m in pixels, plus one row each
 * side for the mix), with one tile's column heights (512 × 512 floats) and
 * one region file of it (its bytes as read, the entries being written) at a
 * time. Counted in {@link HeightmapWriteCounts}, never timed. Nothing is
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
import {
  chunksPerRegionSide,
  createDenseChunk,
  fillShapeAt,
  localIndex,
  parseRegionFileName,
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
import { heightAt, nearestPixel, noDataOf, rowSpan, RowCount, RowWindow, type HeightmapSpec, type HeightSource } from './heightmap-source';
import { importRead, pickStore, storeEntry } from './voxel-world-files';

/** Whole chunks of ground an import keeps under the chunk its lowest surface lies in (as a flat start). */
export const HEIGHTMAP_CHUNKS_BELOW = 2;

/** What a write held at most at once, and what it wrote (the memory bound's proof is these counts). */
export interface HeightmapWriteCounts {
  /** Image rows held at once (the window, or a strip of the range pass). */
  readonly rows: RowCount;
  /** Region files held in memory at once (read and being written). */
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

/**
 * Writes the heightmap into the world grid's folder `gridDir` over `box` (from {@link heightmapBox}); `existing`: the
 * grid's region files now (names), which are read and kept outside the columns. Each file the write replaces is handed
 * to `put` (which writes it); returns the cells written and the files' names after.
 */
export async function writeHeightmapTiles(gridDir: string, g: HeightmapGrid, source: HeightSource, spec: HeightmapSpec, box: CellBox, existing: ReadonlySet<string>, put: HeightmapFileWrite, counts: HeightmapWriteCounts, mats?: HeightmapMaterialsRead): Promise<{ cells: number; regions: Set<string>; top: number }> {
  const E = g.grid.edge;
  const side = chunksPerRegionSide(g.grid, g.footprint);
  const tileCells = side * E;
  const full = recordValue(spec.material, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
  const noData = noDataOf(spec, source);
  const regions = new Set(existing);
  const window = new RowWindow(source, counts.rows);
  const levels = new Float32Array(tileCells * tileCells);
  // A materials image: its own window over the same rows, each column's material, and how deep it reaches in cells.
  const matWindow = mats === undefined ? null : new RowWindow(mats.source, mats.rows);
  const colMat = mats === undefined ? null : new Uint16Array(tileCells * tileCells);
  const depthCells = spec.materials === undefined ? 0 : spec.materials.depth / VOXEL_SIZE_M;
  const dense = createDenseChunk(g.grid);
  const cyLo = Math.floor(box.minY / E);
  const cyHi = Math.floor(box.maxY / E);
  let cells = 0;
  let top = box.maxY;
  const [rx0, rx1, rz0, rz1] = [Math.floor(box.minX / tileCells), Math.floor(box.maxX / tileCells), Math.floor(box.minZ / tileCells), Math.floor(box.maxZ / tileCells)];
  for (let rz = rz0; rz <= rz1; rz++) {
    const z0 = Math.max(box.minZ, rz * tileCells);
    const z1 = Math.min(box.maxZ, rz * tileCells + tileCells - 1);
    const [lo, hi] = rowSpan(spec, z0, z1);
    await window.need(lo, hi);
    if (matWindow !== null) await matWindow.need(lo, hi);
    for (let rx = rx0; rx <= rx1; rx++) {
      const x0 = Math.max(box.minX, rx * tileCells);
      const x1 = Math.min(box.maxX, rx * tileCells + tileCells - 1);
      // The tile's column surfaces in cells (NaN: not the import's, or no data).
      levels.fill(NaN);
      for (let z = z0; z <= z1; z++)
        for (let x = x0; x <= x1; x++) {
          const k = (x - rx * tileCells) * tileCells + (z - rz * tileCells);
          const l = heightAt(window, source, spec, noData, x, z) / VOXEL_SIZE_M;
          levels[k] = l;
          if (colMat === null || Number.isNaN(l)) continue;
          const v = matWindow!.at(nearestPixel(spec.origin[0], spec.metresPerPixel, source.width, x), nearestPixel(spec.origin[1], spec.metresPerPixel, source.height, z));
          const id = v === 0 ? spec.material : v;
          colMat[k] = id;
          mats!.columns[id]!++;
        }
      const column = (cx: number, cz: number, lx: number, lz: number): number => (cx * E + lx - rx * tileCells) * tileCells + (cz * E + lz - rz * tileCells);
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
          const k = (x >> g.grid.shift) * side + (z >> g.grid.shift);
          covers[k]!++;
          if (l < lows[k]!) lows[k] = l;
          if (l > highs[k]!) highs[k] = l;
          if (colMat !== null && colMat[x * tileCells + z] !== spec.material) mixed[k] = 1;
        }
      // The stacks: those the box reaches, and those the column holds already above it (their cells over the surface are cleared).
      const stacks = new Set<number>();
      for (let cy = cyLo; cy <= cyHi; cy++) stacks.add(g.layout === 'stacked' ? Math.floor(cy / side) : 0);
      if (g.layout === 'stacked')
        for (const name of regions) {
          const t = parseRegionFileName(g.layout, name);
          if (t !== null && t.rx === rx && t.rz === rz && t.ry > Math.floor(cyHi / side)) stacks.add(t.ry);
        }
      for (const ry of [...stacks].sort((a, b) => a - b)) {
        const name = regionFileName(g.layout, rx, ry, rz);
        const path = join(gridDir, name);
        const before = regions.has(name) && existsSync(path) ? new Uint8Array(readFileSync(path)) : null;
        counts.regionsMost = Math.max(counts.regionsMost, 1);
        const index = before === null ? null : RegionIndex.parse(before, { expect: { worldId: g.worldId, gridId: WORLD_GRID_ID, layout: g.layout, grid: g.grid, footprint: g.footprint, rx, ry, rz } });
        const store = pickStore(g.grid);
        const out: RegionEntry[] = [];
        const done = new Set<number>();
        const key = (cx: number, cy: number, cz: number): number => ((cx - rx * side) * side + (cz - rz * side)) * 4096 + (cy - (g.layout === 'stacked' ? ry * side : -2048));
        const cyFrom = g.layout === 'stacked' ? ry * side : -Infinity;
        const cyTo = g.layout === 'stacked' ? ry * side + side - 1 : Infinity;
        const chunkCols: Array<[number, number]> = [];
        for (let cx = Math.floor(x0 / E); cx <= Math.floor(x1 / E); cx++) for (let cz = Math.floor(z0 / E); cz <= Math.floor(z1 / E); cz++) chunkCols.push([cx, cz]);
        const inBox = (cx: number, cz: number): boolean => cx >= Math.floor(x0 / E) && cx <= Math.floor(x1 / E) && cz >= Math.floor(z0 / E) && cz <= Math.floor(z1 / E);
        /** One chunk of the import's columns: written from what it held (`had`: null air, a number its one value, else its read). */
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
          if (had !== null) top = Math.max(top, y0 + E - 1);
          // Wholly in the ground and under every column's material depth (a surface cell sits at most a cell under its level).
          if (whole && lowest >= y0 + E && (mixed[k] === 0 || lowest - 1 - depthCells >= y0 + E)) {
            out.push({ cx, cy, cz, uniform: full });
            counts.uniform++;
            cells += E * E * E;
            return;
          }
          if (whole && highest <= y0 && (had === null || typeof had === 'number')) {
            cells += had === null ? 0 : E * E * E;
            return;
          }
          if (had === null && highest <= y0) return;
          // Built cell by cell over what the chunk held.
          if (typeof had === 'function') {
            had();
            store.exportChunk(cx, cy, cz, dense);
          } else fillDense(dense, had ?? 0);
          for (let lx = 0; lx < E; lx++)
            for (let lz = 0; lz < E; lz++) {
              const c = column(cx, cz, lx, lz);
              const l = levels[c]!;
              if (Number.isNaN(l)) continue;
              // The column's material from its surface cell down `depthCells` cells; the import's own under it.
              const own = colMat === null ? 0 : colMat[c]!;
              const cut = colMat === null ? Infinity : surfaceRow(l) - depthCells + 1;
              for (let ly = 0; ly < E; ly++) {
                const y = y0 + ly;
                if (y < box.minY) continue;
                const shape = fillShapeAt(l, y);
                const i = localIndex(g.grid, lx, ly, lz);
                setCell(dense, i, y >= cut ? own : spec.material, shape);
                cells++;
              }
            }
          store.importChunk(cx, cy, cz, dense);
          const e = storeEntry(store, { cx, cy, cz });
          store.dropChunk(cx, cy, cz);
          counts.built++;
          if (e !== null) out.push(e);
        };
        // What the file holds: kept as it is outside the columns, else written over.
        if (index !== null) {
          for (let i = 0; i < index.size; i++) {
            const c = index.coordOf(i);
            done.add(key(c.cx, c.cy, c.cz));
            if (!inBox(c.cx, c.cz)) {
              out.push(index.entry(i, before!)!);
              continue;
            }
            const read = index.read(i, before!);
            build(c.cx, c.cy, c.cz, read.kind === 'uniform' ? read.value : () => importRead(store, read));
          }
        }
        // The chunks of the box's rows the file did not hold.
        for (let cy = Math.max(cyLo, cyFrom); cy <= Math.min(cyHi, cyTo); cy++) for (const [cx, cz] of chunkCols) if (!done.has(key(cx, cy, cz))) build(cx, cy, cz, null);
        const after = out.length === 0 ? null : writeRegion({ worldId: g.worldId, gridId: WORLD_GRID_ID, layout: g.layout, grid: g.grid, footprint: g.footprint, rx, ry, rz, compressor: 'zstd' }, out);
        if (before === null && after === null) continue;
        put(name, before, after);
        if (after === null) regions.delete(name);
        else regions.add(name);
      }
      counts.tiles++;
    }
  }
  window.release();
  matWindow?.release();
  return { cells, regions, top };
}

function fillDense(d: DenseChunk, v: number): void {
  d.material.fill(valueMaterial(v));
  d.role.fill(valueRole(v));
  d.shape.fill(valueShape(v));
  d.wetness.fill(valueWetness(v));
}

function setCell(d: DenseChunk, i: number, material: number, shape: number): void {
  if (shape === 0) {
    d.material[i] = 0;
    d.role[i] = 0;
    d.shape[i] = 0;
    d.wetness[i] = 0;
    return;
  }
  d.material[i] = material;
  d.role[i] = VOXEL_ROLE.terrain;
  d.shape[i] = shape;
  d.wetness[i] = 0;
}
