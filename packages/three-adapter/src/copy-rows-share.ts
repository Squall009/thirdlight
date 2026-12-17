/**
 * What the culled-instance table's copy rows need to draw several sets of one model through one row per mesh
 * (`copy-rows.ts`): where each set's copies sit in the share's lists, and its copies written composed with its
 * holder's world into the share's frame. No GPU here.
 *
 * A set keeps its own places, state and selection; only its model's lists and rows are shared. A shared draw reads
 * one frame for every copy it draws, so a set's copies are written again into the share's places as the share's
 * frame sees them: place, turn and scale composed exactly with the set's world, which therefore must be rigid with
 * one scale on all three axes (`rigidUniformScale`).
 */
import * as THREE from 'three';

import { COPY_ROW_FLOATS } from './copy-rows-rule';

/** How far a world's axes may differ in length or lean from square and still count as one scale (relative). */
const RIGID_TOLERANCE = 1e-4;

/**
 * The one scale of a world matrix that turns, moves and scales alike on all three axes without a mirror (column-major
 * elements), else null (a set under such a holder keeps its own rows).
 */
export function rigidUniformScale(e: ArrayLike<number>): number | null {
  const ax = [e[0]!, e[1]!, e[2]!];
  const ay = [e[4]!, e[5]!, e[6]!];
  const az = [e[8]!, e[9]!, e[10]!];
  const len = (v: number[]): number => Math.hypot(v[0]!, v[1]!, v[2]!);
  const dot = (a: number[], b: number[]): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  const sx = len(ax);
  const sy = len(ay);
  const sz = len(az);
  if (!(sx > 0) || !Number.isFinite(sx) || e[3] !== 0 || e[7] !== 0 || e[11] !== 0 || e[15] !== 1) return null;
  if (Math.abs(sy - sx) > RIGID_TOLERANCE * sx || Math.abs(sz - sx) > RIGID_TOLERANCE * sx) return null;
  const s2 = sx * sx;
  if (Math.abs(dot(ax, ay)) > RIGID_TOLERANCE * s2 || Math.abs(dot(ax, az)) > RIGID_TOLERANCE * s2 || Math.abs(dot(ay, az)) > RIGID_TOLERANCE * s2) return null;
  // A mirror turns the copies inside out: no turn of the copies' own stands for it.
  const det = ax[0]! * (ay[1]! * az[2]! - ay[2]! * az[1]!) - ax[1]! * (ay[0]! * az[2]! - ay[2]! * az[0]!) + ax[2]! * (ay[0]! * az[1]! - ay[1]! * az[0]!);
  return det > 0 ? sx : null;
}

const scratchM = new THREE.Matrix4();
const scratchInv = new THREE.Matrix4();
const scratchP = new THREE.Vector3();
const scratchQ = new THREE.Quaternion();
const scratchS = new THREE.Vector3();
const scratchC = new THREE.Quaternion();

/**
 * `count` copies' rows from `source` at copy `from` written into `target` at copy `to`, composed with `world` and
 * then brought into `frame` (inverse): each place moved, each turn turned and each scale (and largest scale) scaled
 * by the composed matrix's one scale. The last float (1 in a set's own rows) carries 1 + `shift`, the first slot of
 * the set's range in the share's lists, so a draw gives each copy its own index back (`rowsIndex`: a material's
 * per-copy variation is the set's). Returns false when the composed matrix is not rigid with one scale (nothing
 * written).
 */
export function writeComposedCopies(source: Float32Array, from: number, count: number, world: THREE.Matrix4, frame: THREE.Matrix4, target: Float32Array, to: number, shift = 0): boolean {
  const m = scratchM.multiplyMatrices(scratchInv.copy(frame).invert(), world);
  const k = rigidUniformScale(m.elements);
  if (k === null) return false;
  m.decompose(scratchP, scratchQ, scratchS);
  const e = m.elements;
  for (let c = 0; c < count; c += 1) {
    const s = (from + c) * COPY_ROW_FLOATS;
    const t = (to + c) * COPY_ROW_FLOATS;
    const x = source[s]!, y = source[s + 1]!, z = source[s + 2]!;
    target[t] = e[0]! * x + e[4]! * y + e[8]! * z + e[12]!;
    target[t + 1] = e[1]! * x + e[5]! * y + e[9]! * z + e[13]!;
    target[t + 2] = e[2]! * x + e[6]! * y + e[10]! * z + e[14]!;
    target[t + 3] = source[s + 3]!;
    scratchC.set(source[s + 4]!, source[s + 5]!, source[s + 6]!, source[s + 7]!).premultiply(scratchQ);
    target[t + 4] = scratchC.x;
    target[t + 5] = scratchC.y;
    target[t + 6] = scratchC.z;
    target[t + 7] = scratchC.w;
    target[t + 8] = source[s + 8]! * k;
    target[t + 9] = source[s + 9]! * k;
    target[t + 10] = source[s + 10]! * k;
    target[t + 11] = source[s + 11]!;
    target[t + 12] = source[s + 12]! * k;
    target[t + 13] = source[s + 13]!;
    target[t + 14] = source[s + 14]!;
    target[t + 15] = source[s + 15]! + shift;
  }
  return true;
}

/**
 * Where the sets of a share sit in its lists: a range of slots each, first fit (a range let go is used again), the
 * share's capacity the end of the last range in use at most (its owner grows its capacity to it; it never shrinks
 * for a set leaving).
 */
export class ShareSlots {
  private readonly ranges: { start: number; size: number }[] = [];

  /** The first slot of a range of `n` (kept in start order). */
  take(n: number): number {
    const size = Math.max(1, Math.floor(n));
    let at = 0;
    let i = 0;
    for (; i < this.ranges.length; i += 1) {
      const r = this.ranges[i]!;
      if (r.start - at >= size) break;
      at = r.start + r.size;
    }
    this.ranges.splice(i, 0, { start: at, size });
    return at;
  }

  /** The range at `start` let go. */
  give(start: number): void {
    const i = this.ranges.findIndex((r) => r.start === start);
    if (i >= 0) this.ranges.splice(i, 1);
  }

  /** The end of the last range in use (the capacity the share needs now). */
  get end(): number {
    const last = this.ranges.at(-1);
    return last === undefined ? 0 : last.start + last.size;
  }

  get size(): number {
    return this.ranges.length;
  }
}
