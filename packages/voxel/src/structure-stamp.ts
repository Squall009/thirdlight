/**
 * A structure grid stamped into its world grid's derived channels: where a
 * turned (or aligned) grid stands, each world cell takes what the grid's
 * cells under it say, so the world's light walk, sun heights and open
 * regions see the structure without stepping its grid.
 *
 * The stamp is derived and never stored: it is made from the grid's
 * resident voxel records and its place, and made again when either changes
 * (prop-channel.ts holds it beside the props, one coverage byte a world
 * cell joined into the light stop, and one class a world cell for the
 * regions). What is drawn and collided with stays the grid's own, exact.
 *
 * - **A grid cell's class** comes from its record alone ({@link stampClassOfValue}):
 *   it stops light where it is a construction cell whose integrity covers
 *   half or more, or ground filled to half; it is an opening where its role
 *   is `opening`; else it is open, a cell that closes no region (a prop
 *   cell, whose row the regions pass) among them. The derive's thin forms (a beam, a rail,
 *   a post: open there) read their neighbours, which a cell's record does
 *   not have, so a stamp counts them as stopping.
 * - **A cover cell** (a stamped object's, the `prop` row: a table standing
 *   in the house) is open to the regions, as the world's own cover cells
 *   are, and covers light by its shape, as level 0 of the world reads one:
 *   a grid cell keeps its coverage ({@link stampCellOfValue}), and each
 *   sample in it adds that share to its world cell's light byte, never to
 *   its class (so no room is closed and no mip stops by it).
 * - **Sampling.** Each world cell in the grid's turned box is sampled at
 *   {@link PROP_SAMPLES_PER_AXIS}³ points as a prop is; each point falls in
 *   one grid cell. Yaw is about the vertical, so a column's sixteen points
 *   meet the same grid columns at every height and are turned once.
 * - **The rule** ({@link StructureStampRule}) says how the samples make the
 *   world cell. A wall one cell thick turned 30° or 45° covers a staircase of
 *   world cells, some of them by less than half; a 6-connected ray slips
 *   between two cells that touch only by an edge, so the share rule props
 *   use leaks there and the conservative rules close it. The roles rule also
 *   keeps any world cell an opening's samples reach open, so a door or a
 *   window survives the conservative fill.
 */
import { localIndex, type ChunkGrid } from './coords';
import { createDenseChunk, type DenseChunk } from './dense-chunk';
import type { ChunkBox, GridFrame } from './grid-place';
import { LIGHT_STOP_COVERAGE } from './occupancy-walk';
import { PROP_SAMPLES_PER_AXIS, type PropLocalCoverage } from './prop-coverage';
import type { LitStamp } from './prop-channel';
import { damagedIntegrity, DENSITY_FULL, isConstructionRole, MATERIAL_AIR, recordValue, valueDensity, valueMaterial, valueRole, valueShape } from './record';
import { isCoverRole, isPortalRole, roleClosesRegions, roleStopsLight } from './role-traits';
import { integrityCoverage } from './damage-stages';

/** A grid cell's or a stamped world cell's class: open, stopping light (a body for the regions), or an opening (a portal). */
export const STAMP_CLASS = Object.freeze({ open: 0, stop: 1, opening: 2 });

/**
 * How a world cell is made from the samples of a grid's cells in it.
 * - `share`: as a prop: its coverage is the share of samples in stopping cells, so it stops at half.
 * - `quarter`: it stops from {@link STAMP_QUARTER_SAMPLES} of its samples on.
 * - `any`: one sample in a stopping cell fills it.
 * - `roles`: one sample in a stopping cell fills it unless a sample falls in an opening: then it is an opening.
 * - `majority`: one sample in a stopping cell fills it unless as many of its samples fall in an opening: then it is one.
 */
export const STRUCTURE_STAMP_RULES = Object.freeze(['share', 'quarter', 'any', 'roles', 'majority'] as const);
export type StructureStampRule = (typeof STRUCTURE_STAMP_RULES)[number];

/** Samples a world cell holds. */
const SAMPLES = PROP_SAMPLES_PER_AXIS ** 3;

/** Samples in stopping cells from which the `quarter` rule fills a world cell: a quarter of them. */
export const STAMP_QUARTER_SAMPLES = SAMPLES / 4;

/**
 * The rule a world stamps its structure grids by unless told otherwise: the props' share. Measured on the town's
 * houses turned 30° and 45° it lets almost no light through a closed wall, keeps doors and windows open best but for
 * `roles`, and takes the least of a room.
 */
export const STRUCTURE_STAMP_DEFAULT: StructureStampRule = 'share';

/** The page switch a bench names a stamp rule or `off` by (`?gridStamp=`). */
export const GRID_STAMP_URL_PARAM = 'gridStamp';

/** The class of a grid cell from its record value ({@link STAMP_CLASS}). */
export function stampClassOfValue(v: number): number {
  const role = valueRole(v);
  if (isPortalRole(role)) return STAMP_CLASS.opening;
  if (valueMaterial(v) === MATERIAL_AIR || !roleStopsLight(role) || !roleClosesRegions(role)) return STAMP_CLASS.open;
  // A block stops by its integrity's coverage, a surface where it is filled by half.
  if (isConstructionRole(role)) {
    const integrity = damagedIntegrity(v);
    return integrity === 0 || integrityCoverage(integrity) >= LIGHT_STOP_COVERAGE ? STAMP_CLASS.stop : STAMP_CLASS.open;
  }
  return valueDensity(v) * 2 >= DENSITY_FULL ? STAMP_CLASS.stop : STAMP_CLASS.open;
}

/**
 * A grid cell's byte in {@link GridStampCells}: its {@link STAMP_CLASS}, or for a cell whose row's shape is a cover
 * (a stamped object's) {@link STAMP_COVER_BASE} plus its shape, the fifteenths of the cell it covers (0: none).
 */
export function stampCellOfValue(v: number): number {
  const role = valueRole(v);
  // A cover row that stops no light (a barrier) is open to the stamp, as to light everywhere.
  if (isCoverRole(role) && roleStopsLight(role) && valueMaterial(v) !== MATERIAL_AIR) {
    const c = valueShape(v);
    return c === 0 ? STAMP_CLASS.open : STAMP_COVER_BASE + c;
  }
  return stampClassOfValue(v);
}

/** Where a grid cell's byte is a cover cell's: the byte less this is its coverage in fifteenths (1 … 15). */
export const STAMP_COVER_BASE = 16;

/**
 * A grid's cells as a stamp reads them: a box of its cells (its frame) and one byte a cell ({@link stampCellOfValue}:
 * a class, or a cover cell's coverage), index `(x · size[2] + z) · size[1] + y`.
 */
export interface GridStampCells {
  readonly lo: readonly [number, number, number];
  readonly size: readonly [number, number, number];
  readonly classes: Uint8Array;
}

/** A grid's cells in the box `lo` (size `size`), each cell's {@link STAMP_CLASS} read through `classAt`. */
export function gridStampCells(lo: readonly [number, number, number], size: readonly [number, number, number], classAt: (x: number, y: number, z: number) => number): GridStampCells {
  const classes = new Uint8Array(Math.max(0, size[0] * size[1] * size[2]));
  let i = 0;
  for (let x = 0; x < size[0]; x++) for (let z = 0; z < size[2]; z++) for (let y = 0; y < size[1]; y++, i++) classes[i] = classAt(lo[0] + x, lo[1] + y, lo[2] + z);
  return { lo, size, classes };
}

/**
 * A grid's cells from its chunks (`chunk` exports a resident chunk's cells, false: not resident, read as open) over
 * `extent`, cut to the box of the cells that are not open (null: none).
 */
export function gridStampCellsOfChunks(grid: ChunkGrid, extent: ChunkBox, chunk: (cx: number, cy: number, cz: number, out: DenseChunk) => boolean): GridStampCells | null {
  const E = grid.edge;
  const dense = createDenseChunk(grid);
  const lo0 = [extent.min[0] * E, extent.min[1] * E, extent.min[2] * E];
  const size0 = [(extent.max[0] - extent.min[0] + 1) * E, (extent.max[1] - extent.min[1] + 1) * E, (extent.max[2] - extent.min[2] + 1) * E];
  const all = new Uint8Array(size0[0]! * size0[1]! * size0[2]!);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let cx = extent.min[0]; cx <= extent.max[0]; cx++) for (let cy = extent.min[1]; cy <= extent.max[1]; cy++) for (let cz = extent.min[2]; cz <= extent.max[2]; cz++) {
    if (!chunk(cx, cy, cz, dense)) continue;
    const ox = cx * E - lo0[0]!;
    const oy = cy * E - lo0[1]!;
    const oz = cz * E - lo0[2]!;
    for (let x = 0; x < E; x++) for (let z = 0; z < E; z++) for (let y = 0; y < E; y++) {
      const i = localIndex(grid, x, y, z);
      if (dense.material[i] === MATERIAL_AIR && !isPortalRole(dense.role[i]!)) continue;
      const k = stampCellOfValue(recordValue(dense.material[i]!, dense.role[i]!, dense.shape[i]!, dense.wetness[i]!));
      if (k === STAMP_CLASS.open) continue;
      const p = [ox + x, oy + y, oz + z];
      all[(p[0]! * size0[2]! + p[2]!) * size0[1]! + p[1]!] = k;
      for (let a = 0; a < 3; a++) {
        if (p[a]! < min[a]!) min[a] = p[a]!;
        if (p[a]! > max[a]!) max[a] = p[a]!;
      }
    }
  }
  if (min[0] === Infinity) return null;
  const size: [number, number, number] = [max[0]! - min[0]! + 1, max[1]! - min[1]! + 1, max[2]! - min[2]! + 1];
  const classes = new Uint8Array(size[0] * size[1] * size[2]);
  for (let x = 0; x < size[0]; x++) for (let z = 0; z < size[2]; z++) {
    const from = ((x + min[0]!) * size0[2]! + (z + min[2]!)) * size0[1]! + min[1]!;
    classes.set(all.subarray(from, from + size[1]), (x * size[2] + z) * size[1]);
  }
  return { lo: [lo0[0]! + min[0]!, lo0[1]! + min[1]!, lo0[2]! + min[2]!], size, classes };
}

/** A stamp of a grid in world cells: a prop's local coverage (light) and one {@link STAMP_CLASS} a cell of the same box (regions). */
export interface StructureStampLocal extends PropLocalCoverage {
  readonly classes: Uint8Array;
}

/** The world box (metres) a grid's cell box covers where it stands. */
export function gridStampBounds(cells: Pick<GridStampCells, 'lo' | 'size'>, frame: GridFrame, cellM: number): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < 8; k++) {
    const gx = (cells.lo[0] + (k & 1 ? cells.size[0] : 0)) * cellM;
    const gy = (cells.lo[1] + (k & 2 ? cells.size[1] : 0)) * cellM;
    const gz = (cells.lo[2] + (k & 4 ? cells.size[2] : 0)) * cellM;
    const w = frame.toWorld(gx, gy, gz);
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a]!, w[a]!);
      max[a] = Math.max(max[a]!, w[a]!);
    }
  }
  return { min, max };
}

/**
 * A world cell's light byte and class from its samples in stopping cells and in openings, and the fifteenths its samples
 * in cover cells cover (`cover`: their sum): those add their share to the light byte under every rule, and leave the
 * class as the stopping and opening samples make it.
 */
function cellOf(rule: StructureStampRule, stop: number, opening: number, cover: number): [number, number] {
  const [own, cls] = classOf(rule, stop, opening);
  if (cover === 0) return [own, cls];
  // The share rule's stopping samples and the cover's fifteenths in one share; another rule's byte is 0 or 255.
  const light = rule === 'share' ? Math.round(((stop * 15 + cover) * 255) / (15 * SAMPLES)) : own === 255 ? 255 : Math.round((cover * 255) / (15 * SAMPLES));
  return [Math.min(255, light), cls];
}

function classOf(rule: StructureStampRule, stop: number, opening: number): [number, number] {
  switch (rule) {
    case 'share': {
      const cover = Math.round((stop * 255) / SAMPLES);
      return cover >= LIGHT_STOP_COVERAGE ? [cover, STAMP_CLASS.stop] : [cover, opening > 0 ? STAMP_CLASS.opening : STAMP_CLASS.open];
    }
    case 'quarter':
      return stop >= STAMP_QUARTER_SAMPLES ? [255, STAMP_CLASS.stop] : [0, opening > 0 ? STAMP_CLASS.opening : STAMP_CLASS.open];
    case 'any':
      return stop > 0 ? [255, STAMP_CLASS.stop] : [0, opening > 0 ? STAMP_CLASS.opening : STAMP_CLASS.open];
    case 'roles':
      return opening > 0 ? [0, STAMP_CLASS.opening] : stop > 0 ? [255, STAMP_CLASS.stop] : [0, STAMP_CLASS.open];
    case 'majority':
      return opening > 0 && opening >= stop ? [0, STAMP_CLASS.opening] : stop > 0 ? [255, STAMP_CLASS.stop] : [0, STAMP_CLASS.open];
  }
}

/**
 * A grid stamped into world cells where it stands (`frame`), by `rule`: the world cells of its turned box (as
 * {@link propCellBox} makes a prop's), each sampled at {@link PROP_SAMPLES_PER_AXIS}³ points.
 */
export function stampGrid(cells: GridStampCells, frame: GridFrame, rule: StructureStampRule, cellM: number): StructureStampLocal {
  const run = new GridStampSampler(cells, frame, rule, cellM);
  while (!run.step()) {
    // One row of world cells a step; all of them here.
  }
  return run.result();
}

/**
 * {@link stampGrid} in pieces: each {@link step} samples one row of world cells (one x of the turned box, every z and
 * y of it) and goes on with the next while `more()` says so, so a large building arriving takes several steps of a
 * time slice instead of one long one. The cells it ends with are those {@link stampGrid} makes.
 */
export class GridStampSampler {
  private readonly lo: [number, number, number];
  private readonly size: [number, number, number];
  private readonly bytes: Uint8Array;
  private readonly classes: Uint8Array;
  private readonly cols = new Int32Array(PROP_SAMPLES_PER_AXIS * PROP_SAMPLES_PER_AXIS);
  /** The grid row index of each of a cell's P heights in each world row y (-1: outside the grid's box). */
  private readonly ys: Int32Array;
  private x = 0;
  private covered = 0;

  constructor(
    private readonly cells: GridStampCells,
    private readonly frame: GridFrame,
    private readonly rule: StructureStampRule,
    private readonly cellM: number,
  ) {
    const b = gridStampBounds(cells, frame, cellM);
    this.lo = [0, 1, 2].map((a) => Math.floor(b.min[a]! / cellM)) as [number, number, number];
    this.size = [0, 1, 2].map((a) => Math.max(0, Math.ceil(b.max[a]! / cellM) - this.lo[a]!)) as [number, number, number];
    const n = this.size[0] * this.size[1] * this.size[2];
    this.bytes = new Uint8Array(n);
    this.classes = new Uint8Array(n);
    const P = PROP_SAMPLES_PER_AXIS;
    this.ys = new Int32Array(this.size[1] * P);
    for (let y = 0; y < this.size[1]; y++) {
      for (let j = 0; j < P; j++) {
        const wy = (this.lo[1] + y + (j + 0.5) / P) * cellM;
        const gy = Math.floor((wy - frame.position[1]) / cellM) - cells.lo[1];
        this.ys[y * P + j] = gy >= 0 && gy < cells.size[1] ? gy : -1;
      }
    }
  }

  /** World rows (x) left to sample. */
  get rowsLeft(): number {
    return this.size[0] - this.x;
  }

  /** Samples one row at least, more while `more()`; true once every row is sampled. */
  step(more: () => boolean = () => false): boolean {
    do {
      if (this.x >= this.size[0]) return true;
      this.row(this.x++);
    } while (this.x < this.size[0] && more());
    return this.x >= this.size[0];
  }

  /** The stamp (every row sampled). */
  result(): StructureStampLocal {
    if (this.x < this.size[0]) throw new Error(`stamp sampled ${this.x} of ${this.size[0]} rows`);
    return { lo: this.lo, size: this.size, bytes: this.bytes, classes: this.classes, cells: this.covered };
  }

  private row(x: number): void {
    const { cells, frame, cellM, lo, size, cols, ys } = this;
    const P = PROP_SAMPLES_PER_AXIS;
    const [gx0, , gz0] = cells.lo;
    const [sx, sy, sz] = cells.size;
    for (let z = 0; z < size[2]; z++) {
      let any = false;
      for (let i = 0; i < P; i++) for (let k = 0; k < P; k++) {
        const q = frame.toGrid((lo[0] + x + (i + 0.5) / P) * cellM, frame.position[1], (lo[2] + z + (k + 0.5) / P) * cellM);
        const gx = Math.floor(q[0] / cellM) - gx0;
        const gz = Math.floor(q[2] / cellM) - gz0;
        const inside = gx >= 0 && gx < sx && gz >= 0 && gz < sz;
        cols[i * P + k] = inside ? (gx * sz + gz) * sy : -1;
        any ||= inside;
      }
      if (!any) continue;
      for (let y = 0; y < size[1]; y++) {
        let stop = 0;
        let opening = 0;
        let covered = 0;
        for (let c = 0; c < P * P; c++) {
          const row = cols[c]!;
          if (row < 0) continue;
          for (let j = 0; j < P; j++) {
            const gy = ys[y * P + j]!;
            if (gy < 0) continue;
            const k = cells.classes[row + gy]!;
            if (k === STAMP_CLASS.stop) stop++;
            else if (k === STAMP_CLASS.opening) opening++;
            else if (k > STAMP_COVER_BASE) covered += k - STAMP_COVER_BASE;
          }
        }
        if (stop === 0 && opening === 0 && covered === 0) continue;
        const [cover, cls] = cellOf(this.rule, stop, opening, covered);
        const idx = (x * size[2] + z) * size[1] + y;
        this.bytes[idx] = cover;
        this.classes[idx] = cls;
        if (cover !== 0 || cls !== STAMP_CLASS.open) this.covered++;
      }
    }
  }
}

/** The id a structure grid's stamp has in its world's prop channel (beside the props' object ids). */
export const gridStampId = (gridId: number): string => `grid:${gridId}`;

/** What a grid's stamp reads of the streamer holding its cells: which chunks are resident and their cells. */
export interface GridStampStream {
  readonly grid: ChunkGrid;
  isResident(cx: number, cy: number, cz: number): boolean;
  readonly overlay: { exportChunk(cx: number, cy: number, cz: number, out: DenseChunk): boolean };
}

/**
 * A grid's stamp into its world grid by `rule` from the cells `stream` holds over `extent`, where `frame` places it,
 * as the world's prop channel places it (a {@link LitStamp}: its world box, and its sampling whole or a row of world
 * cells at a time; `timed` hears the µs of each step), and the box of its cells that are not open (null: none held).
 * Every view that stamps a world's grids (a game's world, the editor's Scene view) makes the stamp here.
 */
export function structureLitStamp(stream: GridStampStream, extent: ChunkBox, frame: GridFrame, rule: StructureStampRule, cellM: number, timed?: (us: number) => void): { readonly stamp: LitStamp; readonly cells: Pick<GridStampCells, 'lo' | 'size'> } | null {
  const cells = gridStampCellsOfChunks(stream.grid, extent, (cx, cy, cz, out) => stream.isResident(cx, cy, cz) && stream.overlay.exportChunk(cx, cy, cz, out));
  if (cells === null) return null;
  const b = gridStampBounds(cells, frame, cellM);
  const stamp: LitStamp = {
    stamp: true,
    bounds: () => b,
    sample: (m) => stampGrid(cells, frame, rule, m),
    sampler: (m) => {
      const run = new GridStampSampler(cells, frame, rule, m);
      return {
        step: (more) => {
          const t0 = performance.now();
          const done = run.step(more);
          timed?.((performance.now() - t0) * 1000);
          return done ? run.result() : null;
        },
      };
    },
  };
  return { stamp, cells: { lo: cells.lo, size: cells.size } };
}
