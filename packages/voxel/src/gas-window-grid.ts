/**
 * Structure grids' gas in fog's density window: a texel whose middle lies in
 * a grid's box (its structure's cells, the grid's own frame; the lowest grid
 * id where boxes overlap) takes that grid's gas, the world's gas giving way
 * there, so a house holds its own fog and none of the street's.
 *
 * The texel's k³ world-cell middles are each moved into the grid's frame
 * (`GridFrame.toGrid`) and take the grid cell they fall in (air outside the
 * box): the texel's density is their mean over the full density, its slot
 * the densest's (the first such in x, then y, then z order), as the world's
 * texels take their cells' (gas-window.ts). A grid turned by any yaw is
 * resampled so; one at yaw 0 on the world's cells reads its cells exactly.
 * What the page's window and the tests' reference both run.
 */
import { GAS_DENSITY_FULL, GAS_RUN_BYTES, gasCellDensity } from './derived-gas';
import { gasBoxMeet, gasWindowBoxTexels, GAS_WINDOW_TEXEL_BYTES, type GasWindowBox, type GasWindowChunk } from './gas-window';
import type { GridFrame } from './grid-place';
import { gridWorldCellBox } from './grid-resample';
import type { CellBox } from './stroke';

/** A grid's gas cells over its box (x, then y, then z): each cell's density (0 … full) and material (0: none). */
export interface GridGasCells {
  readonly density: Uint8Array;
  readonly material: Uint16Array;
}

/** A structure grid as the window reads it: its frame (world metres to its own), its structure's box (its cells, inclusive) and its gas there. */
export interface GasWindowGrid {
  readonly frame: GridFrame;
  readonly box: CellBox;
  readonly cells: GridGasCells;
}

/** A box's cells a side (x, y, z). */
function boxSize(b: CellBox): [number, number, number] {
  return [b.maxX - b.minX + 1, b.maxY - b.minY + 1, b.maxZ - b.minZ + 1];
}

/** A grid's gas cells over its box, read from its chunks' gas parts (cells outside the box are left out). */
export function gridGasCells(box: CellBox, chunkEdge: number, chunks: Iterable<GasWindowChunk>): GridGasCells {
  const [w, h, d] = boxSize(box);
  const density = new Uint8Array(w * h * d);
  const material = new Uint16Array(w * h * d);
  for (const c of chunks) {
    const p = c.part;
    let cell = 0;
    for (let at = 0, end = p.runCount * GAS_RUN_BYTES; at < end; at += GAS_RUN_BYTES) {
      const ry0 = p.runs[at + 2]!;
      const ry1 = p.runs[at + 3]!;
      const x = c.cx * chunkEdge + p.runs[at]! - box.minX;
      const z = c.cz * chunkEdge + p.runs[at + 1]! - box.minZ;
      if (x < 0 || x >= w || z < 0 || z >= d) {
        cell += ry1 - ry0;
        continue;
      }
      const m = p.runs[at + 4]! | (p.runs[at + 5]! << 8);
      for (let y = ry0; y < ry1; y++, cell++) {
        const gy = c.cy * chunkEdge + y - box.minY;
        if (gy < 0 || gy >= h) continue;
        const i = x + w * (gy + h * z);
        density[i] = gasCellDensity(p.densities, cell);
        material[i] = m;
      }
    }
  }
  return { density, material };
}

/** The window texels (of `k` cells of `cellM` metres) a grid's box may reach where it stands: the texels round its turned box's world cells. */
export function gridWindowBox(box: CellBox, frame: GridFrame, k: number, cellM: number): GasWindowBox {
  const w = gridWorldCellBox({ lo: [box.minX, box.minY, box.minZ], hi: [box.maxX + 1, box.maxY + 1, box.maxZ + 1] }, frame, cellM);
  return { lo: [Math.floor(w.lo[0] / k), Math.floor(w.lo[1] / k), Math.floor(w.lo[2] / k)], hi: [Math.ceil(w.hi[0] / k), Math.ceil(w.hi[1] / k), Math.ceil(w.hi[2] / k)] };
}

/**
 * Gives the grids their texels in box `box` of `out` (laid out as {@link fillGasWindowBox} writes it, the world's gas
 * already there): each texel whose middle lies in a grid's box (the lowest grid id first) is written again from that
 * grid's cells alone. `slotOf` gives a gas material's slot. Returns the texels the grids took.
 */
export function overlayGridGas(out: Uint8Array, box: GasWindowBox, k: number, cellM: number, grids: readonly GasWindowGrid[], slotOf: (material: number) => number): number {
  const [x0, y0, z0] = box.lo;
  const w = box.hi[0] - x0;
  const h = box.hi[1] - y0;
  const texels = gasWindowBoxTexels(box);
  if (texels === 0 || grids.length === 0) return 0;
  const taken = new Uint8Array(texels);
  const full = GAS_DENSITY_FULL * k * k * k;
  let given = 0;
  for (const g of [...grids].sort((a, b) => a.frame.gridId - b.frame.gridId)) {
    const meet = gasBoxMeet(gridWindowBox(g.box, g.frame, k, cellM), box);
    if (gasWindowBoxTexels(meet) === 0) continue;
    const [bw, bh, bd] = boxSize(g.box);
    const b = g.box;
    // The grid cell a world point (metres) falls in, as an index into its cells (-1: outside its box).
    const cellOf = (x: number, y: number, z: number): number => {
      const q = g.frame.toGrid(x, y, z);
      const gx = Math.floor(q[0] / cellM) - b.minX;
      const gy = Math.floor(q[1] / cellM) - b.minY;
      const gz = Math.floor(q[2] / cellM) - b.minZ;
      return gx < 0 || gx >= bw || gy < 0 || gy >= bh || gz < 0 || gz >= bd ? -1 : gx + bw * (gy + bh * gz);
    };
    for (let tz = meet.lo[2]; tz < meet.hi[2]; tz++) for (let ty = meet.lo[1]; ty < meet.hi[1]; ty++) for (let tx = meet.lo[0]; tx < meet.hi[0]; tx++) {
      const i = tx - x0 + w * (ty - y0 + h * (tz - z0));
      if (taken[i] === 1) continue;
      if (cellOf((tx + 0.5) * k * cellM, (ty + 0.5) * k * cellM, (tz + 0.5) * k * cellM) < 0) continue;
      taken[i] = 1;
      given++;
      let sum = 0;
      let best = 0;
      let bestMaterial = 0;
      for (let cz = 0; cz < k; cz++) for (let cy = 0; cy < k; cy++) for (let cx = 0; cx < k; cx++) {
        const c = cellOf((tx * k + cx + 0.5) * cellM, (ty * k + cy + 0.5) * cellM, (tz * k + cz + 0.5) * cellM);
        if (c < 0) continue;
        const dens = g.cells.density[c]!;
        sum += dens;
        if (dens > best) {
          best = dens;
          bestMaterial = g.cells.material[c]!;
        }
      }
      out[i * GAS_WINDOW_TEXEL_BYTES] = sum > 0 ? Math.round((sum * 255) / full) : 0;
      out[i * GAS_WINDOW_TEXEL_BYTES + 1] = best > 0 ? slotOf(bestMaterial) : 0;
    }
  }
  return given;
}
