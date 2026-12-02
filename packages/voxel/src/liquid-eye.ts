/**
 * The eye in a liquid, across a grid's chunks: what the underwater view and
 * the listener's muffle are told each frame, read from the chunks' liquid
 * parts (their runs, derived-liquid.ts), as the gas eye reads the gas part's.
 *
 * A column's liquid is split into runs at every section's and chunk's top,
 * so the eye's run is joined upward with the runs that continue it (the same
 * material, touching, the one below full) until the run that holds the
 * surface: its top cell's fill. The eye is **inside** below that surface.
 * An eye in the air (or in the top cell over its fill) a little over a
 * surface is told that surface too ({@link LIQUID_EYE_REACH_CELLS}), so the
 * view can draw the waterline where waves rise over the eye's height. A
 * liquid that is not resident above the eye (a chunk not drawn) ends the
 * join there: its surface is read as that run's top.
 */
import { LIQUID_STEPS_PER_CELL, type LiquidPart } from './derived-liquid';
import { mediumRunAt } from './derived-medium';

/**
 * Rows over a liquid's surface (2 m) the eye still reads that surface from: the waves of a lake or a swell can rise
 * over an eye this close, so the view splits at the waterline; farther up the eye is in the air with no water near.
 */
export const LIQUID_EYE_REACH_CELLS = 4;

/** Runs joined upward at most: 256 m of liquid over the eye (the deepest sea a world holds reads its surface). */
export const LIQUID_EYE_JOIN_STEPS = 512;

/** The liquid at the eye: whether the eye is in it (else just over it), its material and its surface (rows of the grid, the top cell's fill). */
export interface LiquidEyeAnswer {
  readonly inside: boolean;
  readonly material: number;
  readonly surface: number;
}

/** A grid's chunks' liquid parts, by chunk (null or undefined: none, or not drawn), and the chunks' edge in cells. */
export interface LiquidEyeGrid {
  readonly edge: number;
  part(cx: number, cy: number, cz: number): LiquidPart | null | undefined;
}

/** The run holding grid cell (x, y, z) as its chunk's part gives it, its rows in the grid's. */
function cellRun(g: LiquidEyeGrid, x: number, y: number, z: number): { y0: number; y1: number; material: number; value: number } | null {
  const e = g.edge;
  const cx = Math.floor(x / e);
  const cy = Math.floor(y / e);
  const cz = Math.floor(z / e);
  const p = g.part(cx, cy, cz);
  if (p == null || p.runCount === 0) return null;
  const r = mediumRunAt(p.runs, p.runCount, x - cx * e, y - cy * e, z - cz * e);
  return r === null ? null : { y0: r.y0 + cy * e, y1: r.y1 + cy * e, material: r.material, value: r.value };
}

/** The surface (rows) of the liquid whose run holds grid cell (x, y, z), joined upward; null: no liquid in that cell. */
export function liquidSurfaceOver(g: LiquidEyeGrid, x: number, y: number, z: number): { material: number; surface: number } | null {
  let r = cellRun(g, x, y, z);
  if (r === null) return null;
  const material = r.material;
  for (let k = 0; k < LIQUID_EYE_JOIN_STEPS && r.value >= LIQUID_STEPS_PER_CELL; k++) {
    const up = cellRun(g, x, r.y1, z);
    if (up === null || up.material !== material || up.y0 !== r.y1) break;
    r = up;
  }
  return { material, surface: r.y1 - 1 + r.value / LIQUID_STEPS_PER_CELL };
}

/**
 * The liquid at the eye (x, y, z: cells of the grid, fractions within them), or null: no liquid holds the eye and
 * none lies within {@link LIQUID_EYE_REACH_CELLS} under it in its column.
 */
export function liquidEyeIn(g: LiquidEyeGrid, x: number, y: number, z: number): LiquidEyeAnswer | null {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  for (let d = 0; d <= LIQUID_EYE_REACH_CELLS; d++) {
    const s = liquidSurfaceOver(g, ix, iy - d, iz);
    if (s === null) continue;
    if (y < s.surface) return { inside: true, material: s.material, surface: s.surface };
    return y - s.surface <= LIQUID_EYE_REACH_CELLS ? { inside: false, material: s.material, surface: s.surface } : null;
  }
  return null;
}
