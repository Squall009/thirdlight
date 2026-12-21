/**
 * Far nodes as distance-field bricks: a far-tree node (far-tree.ts) as a
 * sparse signed distance field of its surface, the far field drawn by ray
 * marching (the far meshes of far-mesh.ts are its fallback). The field is
 * built from the faces of the node's finer cells (far-bricks-faces.ts);
 * this module holds the format, the field the draw marches and its march
 * on the CPU.
 *
 * - **Format.** The distance-brick format (distance-brick-format.ts): a
 *   node's 32³ cells are 4³ bricks of 8³ cells; a brick the surface passes
 *   through stores its 9³ corner samples as bytes over ±
 *   {@link DISTANCE_BRICK_BAND_VOXELS} of the node's cells, the others say
 *   outside or inside in one word. Only a brick whose samples change sign
 *   is stored (a brick within the band but not crossed by the surface has
 *   nothing to draw).
 * - **Material.** Each sample carries a material and wetness word (as a
 *   far vertex does, `material | wetness << 12`), and with the far field's
 *   build its baked occlusion (far-bricks-shade.ts).
 * - **Skirts.** Neighbours drawn at different levels do not meet exactly,
 *   so a brick on its node's box face is marched {@link FAR_BRICK_LIP_CELLS}
 *   past that face, where the field is the face's own plus
 *   {@link FAR_BRICK_SKIRT_SLOPE} × the distance out: a steep skirt hanging
 *   {@link FAR_SKIRT_CELLS} cells into the ground, which shows only where
 *   the neighbour's surface lies lower (the gap a mesh skirt fills).
 *
 * {@link marchBrickBox} is one brick's march on the CPU, step for step (the
 * node march, far-bricks-node.ts, walks a node's bricks with it; the shader
 * in three-adapter `voxel-far-bricks.ts` is their port).
 */
import { BRICK_HIT_VOXELS, BRICK_MIN_STEP_VOXELS, DISTANCE_BRICK_BAND_VOXELS, DISTANCE_BRICK_CELLS, DISTANCE_BRICK_INSIDE, DISTANCE_BRICK_SAMPLES, DISTANCE_BRICK_SIDE, distanceOfSample } from './distance-brick-format';
import { FAR_SKIRT_CELLS } from './far-mesh';

/** How steeply a brick's skirt falls past its node's face (distance into the field a cell out). */
export const FAR_BRICK_SKIRT_SLOPE = 4;

/** How far past its node's box face a brick on it is marched (cells): its skirt reaches {@link FAR_SKIRT_CELLS} deep there. */
export const FAR_BRICK_LIP_CELLS = FAR_SKIRT_CELLS / FAR_BRICK_SKIRT_SLOPE;

/** Steps a ray takes through one brick at most (a ray still short of the surface then leaves it to the bricks behind). */
export const FAR_BRICK_STEPS = 32;

/** A far node's bricks. */
export interface FarBricks {
  /** Bricks a side of the node (its edge over {@link DISTANCE_BRICK_CELLS}). */
  readonly side: number;
  /** Per brick of the node (x fastest, then y, then z): its sample block, or `DISTANCE_BRICK_OUTSIDE` / `DISTANCE_BRICK_INSIDE`. */
  readonly bricks: Int32Array;
  /** Sample blocks of `DISTANCE_BRICK_SAMPLES` bytes (x fastest, then y, then z): 0 is −band, 255 is +band, in the node's cells. */
  readonly samples: Uint8Array;
  /** Each sample's material and wetness word (as {@link samples}). */
  readonly looks: Uint16Array;
  /** Per sample block: its brick within the node (x, y, z, one byte each) and the node box faces it lies on (bits −x +x −y +y −z +z). */
  readonly blocks: Uint8Array;
  /**
   * Per sample block: the cells of the brick the surface can be in (low x, y, z, then high x, y, z, brick cells
   * 0–8), so the draw's box and its march start there instead of at the brick's own box.
   */
  readonly bounds: Uint8Array;
  /** Per sample (as {@link samples}): its ambient occlusion, 0 shut … 255 open, made by a build asking for it ({@link FarBrickBuild.occlusion}). */
  readonly occlusion?: Uint8Array;
}

/** Bytes a block's entry in {@link FarBricks.bounds} takes. */
export const FAR_BRICK_BOUNDS_BYTES = 6;

/**
 * How a far node's bricks are made: the exact signed distance at each corner to the faces of the solid cells (their
 * union of cubes), read from cells `scale` times finer than the node's (its descendants that many levels down; the
 * node's own where it has none kept), each sample's look the material most top cells round it show
 * (far-bricks-faces.ts).
 */
export interface FarBrickBuild {
  /** Source cells a node cell an axis: 1, 2 or 4 (the node's own cells, its children's, its grandchildren's). */
  readonly scale: number;
  /** Whether the job also bakes each sample's ambient occlusion ({@link FarBricks.occlusion}), for a draw that shades from baked samples. */
  readonly occlusion?: boolean;
}

/**
 * The far field's brick build: faces from the node's children (cells twice finer: the mip's detail kept; the
 * grandchildren gained little more at seven times the build), each sample's occlusion baked in the job so the draw
 * shades with one read.
 */
export const FAR_BRICK_BUILD: FarBrickBuild = Object.freeze({ scale: 2, occlusion: true });

/** Bytes a block's entry in {@link FarBricks.blocks} takes. */
export const FAR_BRICK_BLOCK_BYTES = 4;

/** Sample blocks a far node's bricks hold. */
export function farBrickCount(b: FarBricks): number {
  return b.samples.length / DISTANCE_BRICK_SAMPLES;
}

/** Bytes a far node's bricks hold. */
export function farBricksBytes(b: FarBricks): number {
  return b.bricks.byteLength + b.samples.byteLength + b.looks.byteLength + b.blocks.byteLength + b.bounds.byteLength + (b.occlusion?.byteLength ?? 0);
}

/** The buffers a far node's bricks can hand over. */
export function farBricksTransfer(b: FarBricks, out: ArrayBuffer[] = []): ArrayBuffer[] {
  for (const a of [b.bricks, b.samples, b.looks, b.blocks, b.bounds, ...(b.occlusion !== undefined ? [b.occlusion] : [])]) if (a.buffer instanceof ArrayBuffer && !out.includes(a.buffer)) out.push(a.buffer);
  return out;
}

/**
 * Squared Euclidean distances (cells) from every cell of an n³ grid to the
 * nearest cell whose mask is `kind` (Felzenszwalb and Huttenlocher's
 * separable transform, an axis at a time); none on the grid: a large value.
 * With `every` > 1 the result holds only where x and y are `from` plus a
 * multiple of `every` (any z): the y and z passes then run only along those
 * lines, which is all a caller reading a coarser lattice needs.
 */
export function squaredDistances(mask: Uint8Array, n: number, kind: 0 | 1, every = 1, from = 0): Float32Array {
  const d = new Float32Array(n * n * n);
  for (let i = 0; i < d.length; i++) d[i] = mask[i] === kind ? 0 : DISTANCE_NONE;
  const lines = squaredDistanceLines(n);
  for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) lines(d, (z * n + y) * n, 1); // x: rows of (y, z)
  for (let z = 0; z < n; z++) for (let x = from; x < n; x += every) lines(d, z * n * n + x, n); // y: (x, z)
  for (let y = from; y < n; y += every) for (let x = from; x < n; x += every) lines(d, y * n + x, n * n); // z: (x, y)
  return d;
}

/** A squared distance standing for "none on the grid" in {@link squaredDistances} and {@link squaredDistanceLines}. */
export const DISTANCE_NONE = 1e12;

/**
 * One axis pass of the separable transform over lines of `n` values:
 * `pass(d, start, stride)` replaces the line's values (squared distances so
 * far, {@link DISTANCE_NONE} for none) by the least of value + squared
 * offset along it, in place.
 */
export function squaredDistanceLines(n: number): (d: Float32Array, start: number, stride: number) => void {
  const f = new Float64Array(n);
  const out = new Float64Array(n);
  const v = new Int32Array(n);
  const zz = new Float64Array(n + 1);
  return (d, s, stride) => {
    for (let q = 0; q < n; q++) f[q] = d[s + q * stride]!;
    lowerEnvelope(f, n, out, v, zz, DISTANCE_NONE);
    for (let q = 0; q < n; q++) d[s + q * stride] = out[q]!;
  };
}

function lowerEnvelope(f: Float64Array, n: number, out: Float64Array, v: Int32Array, z: Float64Array, INF: number): void {
  let k = 0;
  let first = -1;
  for (let q = 0; q < n; q++) if (f[q]! < INF) {
    first = q;
    break;
  }
  if (first < 0) {
    out.fill(INF);
    return;
  }
  v[0] = first;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = first + 1; q < n; q++) {
    if (f[q]! >= INF) continue;
    let s = (f[q]! + q * q - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
    while (s <= z[k]!) {
      k--;
      s = (f[q]! + q * q - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1]! < q) k++;
    out[q] = (q - v[k]!) ** 2 + f[v[k]!]!;
  }
}

function farBrickSampleAt(samples: Uint8Array, block: number, px: number, py: number, pz: number): number {
  const S = DISTANCE_BRICK_SIDE;
  const C = DISTANCE_BRICK_CELLS;
  const o = block * DISTANCE_BRICK_SAMPLES;
  const qx = px < 0 ? 0 : px > C ? C : px;
  const qy = py < 0 ? 0 : py > C ? C : py;
  const qz = pz < 0 ? 0 : pz > C ? C : pz;
  const ix = qx >= C ? C - 1 : Math.floor(qx);
  const iy = qy >= C ? C - 1 : Math.floor(qy);
  const iz = qz >= C ? C - 1 : Math.floor(qz);
  const fx = qx - ix;
  const fy = qy - iy;
  const fz = qz - iz;
  const i = o + (iz * S + iy) * S + ix;
  const a = samples[i]! + (samples[i + 1]! - samples[i]!) * fx;
  const b = samples[i + S]! + (samples[i + S + 1]! - samples[i + S]!) * fx;
  const c = samples[i + S * S]! + (samples[i + S * S + 1]! - samples[i + S * S]!) * fx;
  const d = samples[i + S * S + S]! + (samples[i + S * S + S + 1]! - samples[i + S * S + S]!) * fx;
  const ab = a + (b - a) * fy;
  const cd = c + (d - c) * fy;
  return distanceOfSample(ab + (cd - ab) * fz, DISTANCE_BRICK_BAND_VOXELS);
}

/** The trilinear distance (cells) at a point of a sample block (brick cells 0–8 an axis), as the GPU's filtered read. */
export function farBrickSample(samples: Uint8Array, block: number, p: readonly number[]): number {
  return farBrickSampleAt(samples, block, p[0]!, p[1]!, p[2]!);
}

/**
 * Whether a point of a node (its cells, 0 to the bricks' side × {@link DISTANCE_BRICK_CELLS} an axis) lies inside the
 * solid its bricks draw: a wholly inside brick, or a stored one whose field there is below zero. A camera there sees
 * the node from inside (box faces, no surface): what a coverage check counts.
 */
export function farBricksInside(b: FarBricks, p: readonly number[]): boolean {
  const C = DISTANCE_BRICK_CELLS;
  const max = b.side - 1;
  const px = p[0]!;
  const py = p[1]!;
  const pz = p[2]!;
  const ix = Math.min(max, Math.max(0, Math.floor(px / C)));
  const iy = Math.min(max, Math.max(0, Math.floor(py / C)));
  const iz = Math.min(max, Math.max(0, Math.floor(pz / C)));
  const brick = b.bricks[ix + b.side * (iy + b.side * iz)]!;
  if (brick === DISTANCE_BRICK_INSIDE) return true;
  if (brick < 0) return false;
  return farBrickSampleAt(b.samples, brick, px - ix * C, py - iy * C, pz - iz * C) < 0;
}

/** The field the draw marches at a point of a brick (cells): the block's distance, and past the brick's box its skirt's. */
export function farBrickField(samples: Uint8Array, block: number, p: readonly number[]): number {
  const C = DISTANCE_BRICK_CELLS;
  const px = p[0]!;
  const py = p[1]!;
  const pz = p[2]!;
  const qx = px < 0 ? 0 : px > C ? C : px;
  const qy = py < 0 ? 0 : py > C ? C : py;
  const qz = pz < 0 ? 0 : pz > C ? C : pz;
  const out = Math.hypot(px - qx, py - qy, pz - qz);
  return farBrickSampleAt(samples, block, qx, qy, qz) + FAR_BRICK_SKIRT_SLOPE * out;
}

/** One brick's march over a box of its cells (`lo`–`hi`, the draw's marched box) from where the ray enters it: where it hits (cells along the unit direction from the origin) and the steps taken; null: it leaves the box (or runs out of steps) first. */
/**
 * Metres from the eye within which a far draw's hit deep in a stand-in's solid (a side entered under its surface: the
 * camera low beside a coarse node drawn higher than the ground) is drawn as the ground's look from above instead of
 * the side's cells; farther out such a side is the step between two levels and is shaded as the face it is.
 */
export const FAR_INSIDE_LOOK_M = 64;

/** Cells under the surface (of the brick band's two) past which a hit is deep in the solid: the samples hold no surface there. */
export const FAR_DEEP_CELLS = 1.5;

/**
 * The same for a fine node (levels 0–1): there a ray entering a node's side under the surface is the seam with a
 * neighbour a cell or so lower, so any hit this far under (past a march step's overshoot) is one.
 */
export const FAR_FINE_DEEP_CELLS = 0.5;

/**
 * A node march's state across its bricks: whether the ray's first sample is taken, whether the ray is still inside the
 * solid that sample lay in (it is not hit until it has left it), and where it began (t, its block).
 */
export interface FarMarchStart {
  /** The eye is inside the node's box: only then does a ray beginning inside the solid wait to leave it. */
  readonly eyeIn: boolean;
  seen: boolean;
  inside: boolean;
  first: number;
  firstBlock: number;
}

export function marchBrickBox(samples: Uint8Array, block: number, lo: readonly number[], hi: readonly number[], o: readonly number[], d: readonly number[], start?: FarMarchStart): { t: number; steps: number } | null {
  let t0 = 0;
  let t1 = Infinity;
  for (let a = 0; a < 3; a++) {
    const inv = 1 / (Math.abs(d[a]!) < 1e-8 ? (d[a]! < 0 ? -1e-8 : 1e-8) : d[a]!);
    const ta = (lo[a]! - o[a]!) * inv;
    const tb = (hi[a]! - o[a]!) * inv;
    t0 = Math.max(t0, Math.min(ta, tb));
    t1 = Math.min(t1, Math.max(ta, tb));
  }
  if (!(t0 <= t1)) return null;
  let t = t0;
  for (let steps = 1; steps <= FAR_BRICK_STEPS; steps++) {
    const p = [o[0]! + d[0]! * t, o[1]! + d[1]! * t, o[2]! + d[2]! * t];
    const f = farBrickField(samples, block, p);
    const solid = f < BRICK_HIT_VOXELS;
    if (start !== undefined && !start.seen) {
      start.seen = true;
      if (solid && start.eyeIn) Object.assign(start, { inside: true, first: t, firstBlock: block });
    }
    if (start?.inside === true && !solid) start.inside = false;
    if (solid && start?.inside !== true) return { t, steps };
    if (t >= t1) return null;
    // The skirt's field grows faster than the distance: its steps are shortened to match. Inside the solid the ray
    // started in, the distance to its surface is the field's negative.
    const inBox = p.every((c) => c >= 0 && c <= DISTANCE_BRICK_CELLS);
    const dist = start?.inside === true ? -f : f;
    t = Math.min(t1, t + Math.max(inBox ? dist : dist / (1 + FAR_BRICK_SKIRT_SLOPE), BRICK_MIN_STEP_VOXELS));
  }
  return null;
}
