/**
 * The fog's density window filled from the gas parts: a box of texels of a
 * window over the world grid, each texel `k` cells a side (1: a cell, 2: the
 * mean of 2 × 2 × 2 cells), holding two bytes: the gas's density (0 … 255,
 * the texel's mean of its cells' densities over the full density, air 0) and
 * a material slot (0: no gas; else the window's slot of the densest cell's
 * gas, the first such cell in its part's runs' order where two are as dense).
 * The one arithmetic the page's window and the tests' reference both run;
 * what the parts say, read cell by cell from their runs and densities
 * (derived-gas.ts), never from the voxels again.
 *
 * Texels are in the window's absolute texel coordinates (a texel's first
 * cell divided by `k`): a chunk's cells are whole texels when `k` divides the
 * chunk's edge, so no texel takes cells from two chunks and the bytes do not
 * depend on the order chunks are read in (the slots' numbers do: a slot is
 * given to a gas when the window first meets it).
 */
import { checkGasDensities, GAS_DENSITY_FULL, GAS_RUN_BYTES, gasCellDensity, type GasPart } from './derived-gas';

/** Bytes a window texel holds: the density, then the material slot. */
export const GAS_WINDOW_TEXEL_BYTES = 2;

/** The slots a window texel can name (its byte, 0 kept for no gas). */
export const GAS_WINDOW_SLOTS = 255;

/** A box of window texels: its first texel and the one past its last, per axis (x, y, z). */
export interface GasWindowBox {
  readonly lo: readonly [number, number, number];
  readonly hi: readonly [number, number, number];
}

/** A chunk's gas as the window reads it: the chunk's coordinates and its joined part (cells from its corner). */
export interface GasWindowChunk {
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  readonly part: GasPart;
}

/** Texels a box holds. */
export function gasWindowBoxTexels(b: GasWindowBox): number {
  return Math.max(0, b.hi[0] - b.lo[0]) * Math.max(0, b.hi[1] - b.lo[1]) * Math.max(0, b.hi[2] - b.lo[2]);
}

/** A chunk's texels (window texels of `k` cells), as a box. */
export function gasChunkBox(cx: number, cy: number, cz: number, chunkEdge: number, k: number): GasWindowBox {
  const n = chunkEdge / k;
  return { lo: [cx * n, cy * n, cz * n], hi: [(cx + 1) * n, (cy + 1) * n, (cz + 1) * n] };
}

/** The part of `a` inside `b` (empty: a box whose `hi` is not past its `lo` on some axis). */
export function gasBoxMeet(a: GasWindowBox, b: GasWindowBox): GasWindowBox {
  return { lo: [Math.max(a.lo[0], b.lo[0]), Math.max(a.lo[1], b.lo[1]), Math.max(a.lo[2], b.lo[2])], hi: [Math.min(a.hi[0], b.hi[0]), Math.min(a.hi[1], b.hi[1]), Math.min(a.hi[2], b.hi[2])] };
}

/** Scratch a fill reuses: the sums and the densest cell's density a texel. */
export class GasWindowScratch {
  sums = new Uint16Array(0);
  best = new Uint8Array(0);

  ensure(texels: number): void {
    if (this.sums.length >= texels) return;
    this.sums = new Uint16Array(texels);
    this.best = new Uint8Array(texels);
  }
}

/**
 * Writes box `box`'s texels into `out` (the box's texels in x, then y, then z
 * order, {@link GAS_WINDOW_TEXEL_BYTES} each, from its start): air everywhere,
 * then every chunk's gas cells inside the box. `slotOf` gives a gas material's
 * slot (1 … {@link GAS_WINDOW_SLOTS}). `k` must divide the chunks' edge.
 * Returns the gas cells read inside the box.
 */
export function fillGasWindowBox(out: Uint8Array, box: GasWindowBox, k: number, chunkEdge: number, chunks: Iterable<GasWindowChunk>, slotOf: (material: number) => number, scratch = new GasWindowScratch()): number {
  if (chunkEdge % k !== 0) throw new RangeError(`gas window: a texel of ${k} cells does not divide a chunk of ${chunkEdge}`);
  const [x0, y0, z0] = box.lo;
  const w = box.hi[0] - x0;
  const h = box.hi[1] - y0;
  const d = box.hi[2] - z0;
  const texels = gasWindowBoxTexels(box);
  out.fill(0, 0, texels * GAS_WINDOW_TEXEL_BYTES);
  if (texels === 0) return 0;
  scratch.ensure(texels);
  const sums = scratch.sums;
  const best = scratch.best;
  sums.fill(0, 0, texels);
  best.fill(0, 0, texels);
  let read = 0;
  for (const c of chunks) {
    const p = c.part;
    checkGasDensities(p);
    const bx = c.cx * chunkEdge;
    const by = c.cy * chunkEdge;
    const bz = c.cz * chunkEdge;
    // The chunk's texels outside the box on x or z: its runs there are passed over whole.
    let cell = 0;
    for (let at = 0, end = p.runCount * GAS_RUN_BYTES; at < end; at += GAS_RUN_BYTES) {
      const ry0 = p.runs[at + 2]!;
      const ry1 = p.runs[at + 3]!;
      const tx = Math.floor((bx + p.runs[at]!) / k) - x0;
      const tz = Math.floor((bz + p.runs[at + 1]!) / k) - z0;
      if (tx < 0 || tx >= w || tz < 0 || tz >= d) {
        cell += ry1 - ry0;
        continue;
      }
      const material = p.runs[at + 4]! | (p.runs[at + 5]! << 8);
      let slot = -1;
      for (let y = ry0; y < ry1; y++, cell++) {
        const ty = Math.floor((by + y) / k) - y0;
        if (ty < 0 || ty >= h) continue;
        const density = gasCellDensity(p.densities, cell);
        const i = tx + w * (ty + h * tz);
        sums[i] = sums[i]! + density;
        read++;
        if (density > best[i]!) {
          best[i] = density;
          if (slot < 0) slot = slotOf(material);
          out[i * GAS_WINDOW_TEXEL_BYTES + 1] = slot;
        }
      }
    }
  }
  const full = GAS_DENSITY_FULL * k * k * k;
  for (let i = 0; i < texels; i++) if (sums[i]! > 0) out[i * GAS_WINDOW_TEXEL_BYTES] = Math.round((sums[i]! * 255) / full);
  return read;
}
