/**
 * What the shaders find a pixel's probe tile with, in one float texture (`texel-sheet.ts`; one, so the probes take two
 * of a lit program's texture units) whose parts keep their places, so a change writes what it changes:
 *
 * - **Rows**, one a tile: where it is and how to read it (`probeTableRow`).
 * - **The bricks' map** (`probe-brick-cells.ts`): live and saved light's bricks tile space without overlapping, and a
 *   place finds its own in two reads.
 * - **The spatial index** of the tiles that are not bricks (`probe-index.ts`): a few large ones that may overlap, made
 *   again when one of them comes or goes.
 */
import type * as THREE from 'three/webgpu';

import { BlockTable, RecordBlock } from './block-table';
import { BrickCells, type BrickBox, type CellGrid } from './probe-brick-cells';
import { buildProbeIndex, EMPTY_PROBE_INDEX, PROBE_INDEX_WIDTH, type ProbeIndex, type ProbeIndexTile } from './probe-index';
import { TABLE_ROW_FLOATS } from './probe-pack';
import type { RegionTextureRenderer } from './region-texture';
import { TexelSheet } from './texel-sheet';

/** Numbers of a texel. */
const TEXEL = 4;
/** Lines the texture has, and tiles it has rows for, at first. */
const LEAST_LINES = 4;
const LEAST_ROWS = 256;

/** The map's cells before there is a brick. */
const NO_CELLS: CellGrid = { origin: [0, 0, 0], top: 1, dims: [0, 0, 0], at: 0 };

export class ProbeTables {
  private readonly sheet = new TexelSheet(PROBE_INDEX_WIDTH, LEAST_LINES);
  private readonly blocks = new BlockTable(this.sheet, 0);
  private readonly rows = new RecordBlock(this.blocks, TABLE_ROW_FLOATS, LEAST_ROWS);
  private readonly freeRows: number[] = [];
  private usedRows = 0;
  private cells: BrickCells | null = null;
  /** The index of the tiles that are not bricks, and where it is (words). */
  index: ProbeIndex = EMPTY_PROBE_INDEX;
  private indexAt = 0;
  private indexWords = 0;

  get texture(): THREE.DataTexture {
    return this.sheet.texture;
  }

  /** Their bytes on the GPU. */
  get bytes(): number {
    return this.sheet.bytes;
  }

  /** The first texel of the rows and of the index. */
  get rowsTexel(): number {
    return Math.max(0, this.rows.at) / TEXEL;
  }

  get indexTexel(): number {
    return this.indexAt / TEXEL;
  }

  /** The bricks' map as the shaders read it. */
  get map(): CellGrid {
    return this.cells?.grid ?? NO_CELLS;
  }

  /** A row holding `values` (`probeTableRow`). */
  takeRow(values: readonly number[]): number {
    const row = this.freeRows.pop() ?? this.usedRows++;
    this.rows.reserve(row + 1);
    this.rows.f.set(values, row * TABLE_ROW_FLOATS);
    this.rows.touch(row);
    return row;
  }

  /** Row `row` is another tile's from now on. */
  giveRow(row: number): void {
    this.freeRows.push(row);
  }

  /** Numbers `k` × 4 on of row `row`. */
  readRow(row: number, k: number, into: THREE.Vector4): THREE.Vector4 {
    const o = row * TABLE_ROW_FLOATS + k * TEXEL;
    const { f } = this.rows;
    return into.set(f[o]!, f[o + 1]!, f[o + 2]!, f[o + 3]!);
  }

  /**
   * How large (m) the coarsest bricks are. `there`: the bricks in the map now, put in again where that is another size
   * than before (light saved with another spacing of its probes).
   */
  setCoarsest(top: number, there: Iterable<{ readonly grid: BrickBox; readonly row: number }>): void {
    if (this.cells?.top === top) return;
    this.cells?.clear();
    this.cells = new BrickCells(this.blocks, top);
    for (const { grid, row } of there) this.cells.put(grid, row);
  }

  putBrick(box: BrickBox, row: number): void {
    this.cells!.put(box, row);
  }

  takeBrick(box: BrickBox): void {
    this.cells!.take(box);
  }

  /** The tiles that are not bricks, in the order in which the first holding a point wins. */
  setIndex(tiles: readonly ProbeIndexTile[]): void {
    if (this.indexWords > 0) this.blocks.release(this.indexAt, this.indexWords);
    this.index = buildProbeIndex(tiles);
    const texels = this.index.cells + this.index.entries;
    this.indexWords = texels * TEXEL;
    this.indexAt = 0;
    if (texels === 0) return;
    this.indexAt = this.blocks.alloc(this.indexWords);
    // A cell says where in the texture its tiles are listed.
    const f = this.index.data.slice(0, this.indexWords);
    for (let c = 0; c < this.index.cells; c += 1) f[c * TEXEL]! += this.indexAt / TEXEL;
    this.blocks.write(this.indexAt, new Uint32Array(f.buffer));
  }

  /** Room for as many tiles, made at once. */
  reserveRows(count: number): void {
    this.rows.reserve(count);
  }

  /** The GPU has none of them (another renderer): all of them go there with the next {@link flush}. */
  anew(): void {
    this.sheet.anew();
  }

  /** What changed goes to the GPU; the texture it was in, where it is another one now. */
  flush(renderer: RegionTextureRenderer): THREE.DataTexture | null {
    this.rows.flush();
    this.cells?.flush();
    return this.sheet.flush(renderer);
  }

  dispose(): void {
    this.sheet.dispose();
  }
}
