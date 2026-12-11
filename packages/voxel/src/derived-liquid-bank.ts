/**
 * The liquid's tops carried under their banks: where a top meets natural
 * ground in its own row, the surface goes on, flat at its height, over the
 * ground's cells until the ground drawn there stands over it, so the
 * waterline the eye sees is where the soft ground (terrain-mesher.ts)
 * crosses the surface, never a cell's edge, and no gap opens between the
 * water's edge and a bank that rounds away from it. The ground hides what
 * lies under it by depth. Derived and drawn only: the cells stay as stored
 * (the simulation, the settle and the queries read them alone).
 *
 * **Which cells.** In a layer of tops (row y), a cell of natural ground (a
 * fill role, filled to the surface or below it) carries the surface when
 * - one of its eight neighbours in the row shows a top (the first ring:
 *   always, as the soft ground's rounding of a steep bank can lie inside
 *   the bank's cells), or
 * - one of its eight neighbours carries it from the ring before and a corner
 *   the two share is not covered: the ground drawn there lies under the
 *   surface;
 * at most {@link LIQUID_BANK_RINGS} rings out. A cell carries the highest
 * surface its neighbours hand it (the lowest material among equals). The
 * open, a built body's cells and the media are never carried over: a kerb
 * or a wall meets the water on its own face, and nothing is drawn over air.
 *
 * **Covered.** A corner is covered when the ground drawn there stands at or
 * over the surface: the mean of the four columns round it, each its ground
 * as the column lattice measures it (the cells' fill from two rows under the
 * surface's row to three over it, a built body whole), the mesher's own
 * vertex on open ground.
 *
 * **Faces.** One top a carried cell, at the surface's height, its spare byte
 * {@link LIQUID_BANK} (the draw takes it as any top): its corners' depth the
 * mean of the tops meeting there (0 where none does), their shore distance
 * 0 (the waves stay flat over the bank), their flow the flow function's at
 * the corner, and a corner a liquid's top shares on the surface's slope
 * there (derived-liquid-smooth.ts), so the carried top meets it. Every value is read within the derive's pad, so a cell is
 * carried alike whichever unit derives it.
 */
import { risenDepth, type FlowOf, type LiquidCells, type VertexWriter } from './derived-liquid';
import type { LiquidSurface } from './derived-liquid-smooth';
import { MEDIUM_FACE, type MediumQuadWriter } from './derived-medium';
import { DENSITY_FULL, SHAPE_FULL } from './record';
import { LATTICE_WINDOW, TERRAIN_MESHER_REACH } from './terrain-mesher';
import { cornerFlow } from './water/flow';

/** Rings of bank cells a top is carried over at most: the derive's pad (each ring reads one cell further). */
export const LIQUID_BANK_RINGS = 3;

/** The spare byte of a top carried under a bank (a liquid's own faces hold 0). */
export const LIQUID_BANK = 1;

/**
 * Rows under and over the surface's row a column's ground is measured over: the terrain mesher's own column window
 * (its lattice window under, its reach over), so the waterline is measured on the ground the mesher draws.
 */
const UNDER = LATTICE_WINDOW;
const OVER = TERRAIN_MESHER_REACH;

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [-1, -1],
  [-1, 0],
  [-1, 1],
  [0, -1],
  [0, 1],
  [1, -1],
  [1, 0],
  [1, 1],
];

/** Per-thread working arrays, grown to the largest unit seen. */
let level = new Int32Array(0);
let carried = new Int32Array(0);
let ring = new Uint8Array(0);
let material = new Uint16Array(0);
let column = new Int32Array(0);
let next = new Int32Array(0);

/**
 * The bank tops of a unit's layers (`e` cells an edge), added to its quads
 * and vertices after its own tops.
 */
export function bankTops(c: LiquidCells, e: number, surface: LiquidSurface, out: MediumQuadWriter, verts: VertexWriter, fl: FlowOf): void {
  const R = c.r;
  const S = SHAPE_FULL;
  const w = e + 2 * R;
  if (level.length < w * w) {
    level = new Int32Array(w * w);
    carried = new Int32Array(w * w);
    ring = new Uint8Array(w * w);
    material = new Uint16Array(w * w);
    column = new Int32Array(w * w);
    next = new Int32Array(2 * w * w);
  }
  const at = (x: number, z: number): number => (x + R) * w + (z + R);
  const [ox, oy, oz] = fl.origin;
  const flow = [0, 0, 0];
  for (let y = 0; y < e; y++) {
    let any = false;
    for (let x = -R; x < e + R; x++) for (let z = -R; z < e + R; z++) {
      const h = c.top(x, y, z);
      level[at(x, z)] = h;
      if (h >= 0) any = true;
    }
    if (!any) continue;
    // Each column's ground in 1/DENSITY_FULL of a cell from the unit's floor, over the lattice's window round row y.
    for (let x = -R; x < e + R; x++) for (let z = -R; z < e + R; z++) {
      let sum = (y - UNDER) * DENSITY_FULL;
      const i = c.at(x, y, z);
      for (let d = -UNDER; d <= OVER; d++) sum += c.solid[i + d]!;
      column[at(x, z)] = sum;
    }
    /** Whether corner (cx, cz) lies under a surface `h` steps high: the ground drawn there is lower. */
    const open = (cx: number, cz: number, h: number): boolean => {
      const g = column[at(cx - 1, cz - 1)]! + column[at(cx, cz - 1)]! + column[at(cx - 1, cz)]! + column[at(cx, cz)]!;
      return g * S < 4 * DENSITY_FULL * h;
    };
    const lo = -R + 1;
    const hi = e + R - 1;
    carried.fill(-1);
    ring.fill(0);
    for (let x = lo; x < hi; x++) for (let z = lo; z < hi; z++) {
      const i = at(x, z);
      if (level[i]! >= 0 || c.fill[c.at(x, y, z)] !== 1) continue;
      let best = -1;
      let m = 0;
      for (const [dx, dz] of NEIGHBOURS) {
        const h = level[at(x + dx, z + dz)]!;
        if (h < 0) continue;
        const mn = c.mats[c.at(x + dx, y, z + dz)]!;
        if (h > best || (h === best && mn < m)) {
          best = h;
          m = mn;
        }
      }
      if (best < 0) continue;
      carried[i] = best;
      material[i] = m;
      ring[i] = 1;
    }
    for (let k = 2; k <= LIQUID_BANK_RINGS; k++) {
      let n = 0;
      for (let x = lo; x < hi; x++) for (let z = lo; z < hi; z++) {
        const i = at(x, z);
        if (ring[i] !== 0 || level[i]! >= 0 || c.fill[c.at(x, y, z)] !== 1) continue;
        let best = -1;
        let m = 0;
        for (const [dx, dz] of NEIGHBOURS) {
          const nx = x + dx;
          const nz = z + dz;
          if (nx < lo || nx >= hi || nz < lo || nz >= hi) continue;
          const j = at(nx, nz);
          if (ring[j] !== k - 1) continue;
          const h = carried[j]!;
          // The corners the two cells share: one across a diagonal, two across a face.
          const cx = x + (dx > 0 ? 1 : 0);
          const cz = z + (dz > 0 ? 1 : 0);
          const uncovered = dx !== 0 && dz !== 0 ? open(cx, cz, h) : dx !== 0 ? open(cx, z, h) || open(cx, z + 1, h) : open(x, cz, h) || open(x + 1, cz, h);
          if (!uncovered) continue;
          if (h > best || (h === best && material[j]! < m)) {
            best = h;
            m = material[j]!;
          }
        }
        if (best < 0) continue;
        next[2 * n] = i;
        next[2 * n + 1] = best;
        material[i] = m;
        n++;
      }
      if (n === 0) break;
      for (let q = 0; q < n; q++) {
        carried[next[2 * q]!] = next[2 * q + 1]!;
        ring[next[2 * q]!] = k;
      }
    }
    for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) {
      const i = at(x, z);
      const h = carried[i]!;
      if (h < 0) continue;
      const m = material[i]!;
      out.add(MEDIUM_FACE.py, m, x * S, h, z * S, (x + 1) * S, h, (z + 1) * S, LIQUID_BANK);
      for (const [cx, cz] of [
        [x, z],
        [x + 1, z],
        [x + 1, z + 1],
        [x, z + 1],
      ] as const) {
        let sum = 0;
        let tops = 0;
        for (let a = cx - 1; a <= cx; a++) for (let b = cz - 1; b <= cz; b++) {
          const t = level[at(a, b)]!;
          if (t < 0) continue;
          sum += c.depth(a, y, b, t);
          tops++;
        }
        cornerFlow(fl.cells, fl.field, cx + ox, y + oy, cz + oz, h + oy * S, m, flow);
        const rise = surface.corner(cx, cz, h, null, 0) - h;
        verts.add(tops === 0 ? 0 : risenDepth(Math.floor((2 * sum + tops) / (2 * tops)), rise), 0, flow, rise);
      }
    }
  }
}
