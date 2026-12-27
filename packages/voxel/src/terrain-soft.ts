/**
 * The terrain mesher's soft fit: natural ground is drawn as a rounded
 * surface with smooth normals, never as the cells' edges and corners.
 *
 * The fill a cell holds is 4 bits, and a dig or a stamp leaves whole and
 * empty cells side by side, so the fill's own surface is a staircase of
 * cells wherever the ground is not a height function a column lattice can
 * take. The soft fit reads a blurred copy of the fill instead: the fill
 * filtered by (1, 2, 1) along each axis (a 3 × 3 × 3 tent), with cells of
 * other bodies (a wall, a footing) counted whole, so the ground's surface
 * closes into a building's foot rather than pulling back from it. A cell a
 * break cuts counts by the share of it that stands: no bank is left where a
 * wall was. A vertex goes to the mean of the blurred field's crossings on its
 * cube's edges (where it crosses none there, the fill's own crossings), and
 * its normal is the blurred field's gradient, taken at the cube's corners by
 * central differences and blended to the vertex: a step of cells becomes a
 * slope, a dug tube a round wall, and two neighbouring vertices' normals
 * differ only by the ground's own curvature.
 *
 * Only where a vertex lies and which way it faces change; which cubes have
 * one and how the quads join them are the fill's (the cells' sign changes),
 * so the surface keeps every opening and thin feature the cells hold and
 * every chunk and section meeting a vertex computes the same bits. The
 * blurred field at a cube's corners reads one cell past them, its gradient
 * one more: two cells past the cube's samples.
 *
 * At a coarser level of the chunk tree the fill is already the mean of the
 * cells under each one (the downsample), a blur of its own, so the soft fit
 * reads it unblurred: a second blur there rounded a cliff's lip and foot
 * over two of the level's cells, and a coarse ring stood out from level 0's
 * ground round every edge.
 */
import { SURFACE_ISO } from './derived-mesh';

/** What the blurred field sums to over a whole cell's neighbourhood: (1 + 2 + 1)³. */
export const SOFT_BLUR_SUM = 64;

/** Cells past a cube's samples the soft fit reads (the blur's reach, then its gradient's). */
export const SOFT_REACH = 2;

/** The blurred field's surface: the fill's (between 127 and 128 of 255) times the blur's sum. */
const SOFT_ISO = (SURFACE_ISO - 0.5) * SOFT_BLUR_SUM;

/** Below this gradient (blurred units a cell) a vertex's normal is not read from the blurred field (a plateau). */
const SOFT_GRADIENT_MIN = 0.5 * SOFT_BLUR_SUM;

let passA = new Uint16Array(0);
let passB = new Uint16Array(0);

/**
 * The field `src` (bytes, index (x · m + z) · ny + y over m × m columns of
 * ny cells) blurred by (1, 2, 1) along y, z and x, the ends repeated (with
 * `blur` false, only scaled): values 0 … 255 × {@link SOFT_BLUR_SUM}. The
 * returned array is this thread's and is overwritten by the next call.
 */
export function softField(src: Uint8Array, m: number, ny: number, blur = true): Uint16Array {
  const cells = m * m * ny;
  if (passA.length < cells) {
    passA = new Uint16Array(cells);
    passB = new Uint16Array(cells);
  }
  const A = passA;
  const B = passB;
  if (!blur) {
    for (let i = 0; i < cells; i++) A[i] = src[i]! * SOFT_BLUR_SUM;
    return A;
  }
  // Along y, inside each column.
  for (let c = 0; c < m * m; c++) {
    const o = c * ny;
    let prev = src[o]!;
    let cur = prev;
    for (let k = 0; k < ny; k++) {
      const next = k + 1 < ny ? src[o + k + 1]! : cur;
      A[o + k] = prev + 2 * cur + next;
      prev = cur;
      cur = next;
    }
  }
  // Along z (stride ny), then along x (stride m · ny).
  blurAxis(A, B, m, ny, ny);
  blurAxis(B, A, m, ny, m * ny);
  return A;
}

/** One (1, 2, 1) pass of `from` into `to` along the axis of `stride` (z: ny, x: m · ny), the ends repeated. */
function blurAxis(from: Uint16Array, to: Uint16Array, m: number, ny: number, stride: number): void {
  const along = stride === ny ? 1 : 0;
  for (let x = 0; x < m; x++) for (let z = 0; z < m; z++) {
    const o = (x * m + z) * ny;
    const t = along === 1 ? z : x;
    const lo = t === 0 ? 0 : stride;
    const hi = t === m - 1 ? 0 : stride;
    for (let k = 0; k < ny; k++) to[o + k] = from[o + k - lo]! + 2 * from[o + k]! + from[o + k + hi]!;
  }
}

/**
 * The mean of the blurred field's crossings on the cube's 12 edges (cube
 * corner 0 at field index `i`, x and z strides `sx`, `sz`, y stride 1),
 * cube-relative (0 … 1 each axis), into `place[0…2]`; false where the
 * blurred field crosses none of them.
 */
export function placeSoft(S: Uint16Array, i: number, sx: number, sz: number, place: Float64Array): boolean {
  let fx = 0, fy = 0, fz = 0, k = 0;
  for (let a = 0; a < 8; a++) {
    const va = S[i + (a & 1) * sx + ((a >> 1) & 1) + ((a >> 2) & 1) * sz]!;
    for (let bit = 1; bit < 8; bit <<= 1) {
      if ((a & bit) !== 0) continue;
      const c = a | bit;
      const vc = S[i + (c & 1) * sx + ((c >> 1) & 1) + ((c >> 2) & 1) * sz]!;
      if (va > SOFT_ISO === vc > SOFT_ISO) continue;
      const t = (SOFT_ISO - va) / (vc - va);
      fx += bit === 1 ? t : a & 1;
      fy += bit === 2 ? t : (a >> 1) & 1;
      fz += bit === 4 ? t : (a >> 2) & 1;
      k++;
    }
  }
  if (k === 0) return false;
  place[0] = fx / k;
  place[1] = fy / k;
  place[2] = fz / k;
  return true;
}

/**
 * The outward normal (any length) at cube-relative (fx, fy, fz) into
 * `place[3…5]`: the blurred field's gradient by central differences at the
 * cube's eight corners, blended trilinearly; false where it is too small
 * to point anywhere (the field flat round the cube).
 */
export function softNormal(S: Uint16Array, i: number, sx: number, sz: number, fx: number, fy: number, fz: number, place: Float64Array): boolean {
  let gx = 0, gy = 0, gz = 0;
  for (let c = 0; c < 8; c++) {
    const j = i + (c & 1) * sx + ((c >> 1) & 1) + ((c >> 2) & 1) * sz;
    const w = (c & 1 ? fx : 1 - fx) * ((c >> 1) & 1 ? fy : 1 - fy) * ((c >> 2) & 1 ? fz : 1 - fz);
    gx += w * (S[j + sx]! - S[j - sx]!);
    gy += w * (S[j + 1]! - S[j - 1]!);
    gz += w * (S[j + sz]! - S[j - sz]!);
  }
  if (gx * gx + gy * gy + gz * gz < 4 * SOFT_GRADIENT_MIN * SOFT_GRADIENT_MIN) return false;
  // The field rises into the ground: outward is down its gradient.
  place[3] = -gx;
  place[4] = -gy;
  place[5] = -gz;
  return true;
}
