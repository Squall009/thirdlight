/**
 * The gas part: a derive unit's gas as runs up its columns and each gas
 * cell's density. What the page's camera window of fog density is filled
 * from; derived like every other part, never stored.
 *
 * The part reads the unit's own cells and nothing round them, and every
 * other derived output reads a gas cell as the air it stands in: a cell
 * changing to or from gas, or a gas's density or material, makes this part
 * stale, and a change with no gas on either side never does (record.ts
 * `changeFeeds`).
 *
 * **Runs.** Each column's gas as runs of touching cells of one material
 * ({@link GAS_RUN_BYTES} a run, little-endian: x, z, the first row and the
 * row past the last as u8, cells from the unit's corner; material u16; the
 * sum of the cells' densities u16): what says a point is in the gas (a bank
 * lying in a hollow, mist under a roof). A gas cell holds density 1 … 15;
 * density 0 holds nothing and counts as air.
 *
 * **Densities.** Each gas cell's own density (1 … 15), a nibble a cell in the
 * runs' order (run 0's cells bottom up, then run 1's, …), two cells a byte,
 * the first in the low nibble, an odd count's last high nibble 0: what a
 * camera window of the gas's density is filled from (a run's sum does not say
 * how the density varies up its column). A part whose densities are not its
 * runs' cells halved, rounded up, is refused where it is joined or read.
 *
 * A unit with no gas cell has no part (null) and costs one look at its cells.
 */
import type { Neighbourhood } from './assembly';
import { joinMediumRuns, MEDIUM_RUN_BYTES, mediumRun, mediumRunAt, MediumRunWriter } from './derived-medium';
import { MATERIAL_ID_MAX, ROLE_MASK, ROLE_SHIFT, SHAPE_FULL, SHAPE_SHIFT } from './record';
import { isGasRole, roleBitmask } from './role-traits';

/** Cells round a unit the gas part reads: none (its runs and densities are its own cells'), the apron of a gas-only derive. */
export const GAS_REACH_CELLS = 0;

/** Bytes of one run: the media's shared run (derived-medium.ts), its value the sum of the cells' densities. */
export const GAS_RUN_BYTES = MEDIUM_RUN_BYTES;

/** A gas cell's full density: its material's full density per metre is drawn at this level. */
export const GAS_DENSITY_FULL = SHAPE_FULL;

/** A unit's (or a joined chunk's) gas: its runs and its cells' densities. */
export interface GasPart {
  readonly runCount: number;
  /** {@link GAS_RUN_BYTES} a run, columns in x then z order, a column's runs upward. */
  readonly runs: Uint8Array;
  /** Each gas cell's density (1 … 15), a nibble a cell in the runs' order, the first of a byte in its low nibble. */
  readonly densities: Uint8Array;
}

/** Density (1 … 15) of a gas value; 0 for anything else. */
function densityOf(v: number): number {
  if ((v & MATERIAL_ID_MAX) === 0 || !isGasRole((v >>> ROLE_SHIFT) & ROLE_MASK)) return 0;
  return (v >>> SHAPE_SHIFT) & SHAPE_FULL;
}

const GAS_ROLE_MASK = roleBitmask((t) => t.medium === 'gas');

function reachesGas(n: Neighbourhood): boolean {
  if (n.roleMask !== undefined && (n.roleMask & GAS_ROLE_MASK) === 0) return false;
  const { edge: e, pad: p, side: s, values } = n;
  for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) {
    const base = ((x + p) * s + (z + p)) * s + p;
    for (let y = 0; y < e; y++) {
      const v = values[base + y]!;
      if (v === 0) continue;
      if (densityOf(v) > 0) return true;
    }
  }
  return false;
}

/** The gas part of a neighbourhood's own cells, or null when they hold no gas. */
export function gasOfNeighbourhood(n: Neighbourhood): GasPart | null {
  if (!reachesGas(n)) return null;
  const { edge: e, pad: p, side: s, values } = n;
  // The runs: each column's touching gas cells of one material; their cells' densities in the same order.
  const runs = new MediumRunWriter();
  const run = (x: number, z: number, y0: number, y1: number, material: number, sum: number): void => runs.add(x, z, y0, y1, material, sum);
  const cells = new Uint8Array(e * e * e);
  let cellCount = 0;
  for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) {
    const base = ((x + p) * s + (z + p)) * s + p;
    let y0 = -1;
    let material = 0;
    let sum = 0;
    for (let y = 0; y <= e; y++) {
      const v = y < e ? values[base + y]! : 0;
      const d = densityOf(v);
      const m = d > 0 ? v & MATERIAL_ID_MAX : 0;
      if (y0 >= 0 && m !== material) {
        run(x, z, y0, y, material, sum);
        y0 = -1;
      }
      if (d > 0) {
        if (y0 < 0) {
          y0 = y;
          material = m;
          sum = 0;
        }
        sum += d;
        cells[cellCount++] = d;
      }
    }
  }
  if (runs.count === 0) return null;
  return { runCount: runs.count, runs: runs.runs(), densities: packNibbles(cells, cellCount) };
}

/** `count` values (0 … 15) as nibbles, two a byte, the first in the low nibble. */
function packNibbles(values: Uint8Array, count: number): Uint8Array {
  const out = new Uint8Array((count + 1) >>> 1);
  for (let i = 0; i < count; i++) out[i >>> 1] = out[i >>> 1]! | (values[i]! << ((i & 1) << 2));
  return out;
}

/** Cells a part's runs hold (the count of its densities). */
export function gasCellCount(g: Pick<GasPart, 'runCount' | 'runs'>): number {
  let n = 0;
  for (let at = 0, end = g.runCount * GAS_RUN_BYTES; at < end; at += GAS_RUN_BYTES) n += g.runs[at + 3]! - g.runs[at + 2]!;
  return n;
}

/** Throws unless a part's densities are its runs' cells halved, rounded up; returns the cell count. */
export function checkGasDensities(g: Pick<GasPart, 'runCount' | 'runs' | 'densities'>): number {
  const n = gasCellCount(g);
  if (g.densities.length !== (n + 1) >>> 1) throw new RangeError(`gas part: ${g.densities.length} density bytes for ${n} cells (want ${(n + 1) >>> 1})`);
  return n;
}

/** Density (1 … 15) of the `i`th cell in a part's runs' order. */
export function gasCellDensity(densities: Uint8Array, i: number): number {
  return (densities[i >>> 1]! >>> ((i & 1) << 2)) & 15;
}

/** Bytes a gas part holds. */
export function gasBytes(g: GasPart | null | undefined): number {
  return g == null ? 0 : g.runs.byteLength + g.densities.byteLength;
}

/** One run's fields: rows [y0, y1) of column (x, z), its material and the sum of its cells' densities. */
export interface GasRun {
  x: number;
  z: number;
  y0: number;
  y1: number;
  material: number;
  sum: number;
}

/** Run `k` of a part. */
export function gasRun(g: GasPart, k: number): GasRun {
  const { value, ...r } = mediumRun(g.runs, k);
  return { ...r, sum: value };
}

/** The run holding cell (x, y, z) of a part (cells from its corner), or null: no gas there. */
export function gasRunAt(g: GasPart | null | undefined, x: number, y: number, z: number): GasRun | null {
  if (g == null) return null;
  const r = mediumRunAt(g.runs, g.runCount, x, y, z);
  if (r === null) return null;
  const { value, ...rest } = r;
  return { ...rest, sum: value };
}

/**
 * The gas parts of a chunk's sections (by section id; null: none) as one
 * part of the chunk, positions moved from each section's corner to the
 * chunk's (`origin(id)`, cells); null when no section holds gas. A run that
 * crosses a section's top is two runs (as one that crosses a chunk's). The
 * densities follow the joined runs: each part's in turn, repacked when a part
 * before held an odd count. Throws on a part whose densities do not match its
 * runs.
 */
export function joinGas(parts: ReadonlyArray<GasPart | null | undefined>, origin: (id: number) => readonly [number, number, number]): GasPart | null {
  const { runCount, runs } = joinMediumRuns(parts, origin);
  if (runCount === 0) return null;
  let total = 0;
  const counts = parts.map((g) => (g == null || g.runCount === 0 ? 0 : checkGasDensities(g)));
  for (const n of counts) total += n;
  const densities = new Uint8Array((total + 1) >>> 1);
  let at = 0;
  parts.forEach((g, id) => {
    const n = counts[id]!;
    if (g == null || n === 0) return;
    if ((at & 1) === 0) densities.set(g.densities.subarray(0, (n + 1) >>> 1), at >>> 1);
    else for (let i = 0; i < n; i++) densities[(at + i) >>> 1] = densities[(at + i) >>> 1]! | (gasCellDensity(g.densities, i) << (((at + i) & 1) << 2));
    at += n;
  });
  return { runCount, runs, densities };
}
