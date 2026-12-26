/**
 * Seeded curl noise (the Turbulence block).
 *
 * The field is the curl of three decorrelated potentials, each Perlin's
 * improved 3D gradient noise over a permutation table shuffled by the effect
 * seed: a divergence-free swirl field, so particles circulate instead of
 * bunching up or thinning out.
 *
 * A curl needs the potentials' slopes only, and those have a closed form: one
 * visit of the noise for each potential. Differences between points around
 * would take four times the visits, and in the GPU executor's 32-bit floats
 * they were half a percent off at the offsets below.
 */
import { Rng } from './rng';
import type { Vec3 } from './math';

/** The offsets of the curl's three potentials (noise units). The GPU executor reads them, so both evaluate the same field. */
export const CURL_OFFSETS: readonly [Vec3, Vec3, Vec3] = [[0, 0, 0], [31.416, 47.853, 12.679], [-19.37, 71.19, -53.11]];

export class GradientNoise {
  private readonly perm = new Uint8Array(512);
  constructor(seed: number) {
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    const rng = new Rng(seed ^ 0x5bd1e995);
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rng.next() * (i + 1));
      const t = p[i]!;
      p[i] = p[j]!;
      p[j] = t;
    }
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255]!;
  }

  /**
   * Adds the noise's slope at a point to `out`. The noise is the sum over the
   * cell's eight corners of (corner's weight) × (corner's direction · way from
   * the corner to the point), so its slope is weight × direction, plus the
   * weight's own slope × that product.
   */
  private addSlope(x: number, y: number, z: number, out: Vec3): void {
    const P = this.perm;
    const X = Math.floor(x);
    const Y = Math.floor(y);
    const Z = Math.floor(z);
    x -= X;
    y -= Y;
    z -= Z;
    const u = fade(x);
    const v = fade(y);
    const w = fade(z);
    const du = fadeSlope(x);
    const dv = fadeSlope(y);
    const dw = fadeSlope(z);
    for (let i = 0; i < 2; i++) {
      const a = P[(X & 255) + i]! + (Y & 255);
      const wx = i === 0 ? 1 - u : u;
      const sx = i === 0 ? -du : du;
      for (let j = 0; j < 2; j++) {
        const b = P[a + j]! + (Z & 255);
        const wy = j === 0 ? 1 - v : v;
        const sy = j === 0 ? -dv : dv;
        for (let k = 0; k < 2; k++) {
          const wz = k === 0 ? 1 - w : w;
          const sz = k === 0 ? -dw : dw;
          // The corner's direction: ±1 along two of the axes, picked by the hash.
          const h = P[b + k]! & 15;
          const s1 = (h & 1) === 0 ? 1 : -1;
          const s2 = (h & 2) === 0 ? 1 : -1;
          const gx = h < 8 ? s1 : h === 12 || h === 14 ? s2 : 0;
          const gy = h < 4 ? s2 : h < 8 ? 0 : s1;
          const gz = h < 4 || h === 12 || h === 14 ? 0 : s2;
          const along = gx * (x - i) + gy * (y - j) + gz * (z - k);
          const weight = wx * wy * wz;
          out[0] += weight * gx + sx * wy * wz * along;
          out[1] += weight * gy + wx * sy * wz * along;
          out[2] += weight * gz + wx * wy * sz * along;
        }
      }
    }
  }

  /**
   * The slope of one potential at a point: octaves of noise, each of twice the
   * frequency and half the height of the one before, so each as steep.
   */
  private potentialSlope(p: Vec3, offset: Vec3, octaves: number): Vec3 {
    const out: Vec3 = [0, 0, 0];
    for (let o = 0, f = 1; o < octaves; o++, f *= 2) this.addSlope((p[0] + offset[0]) * f, (p[1] + offset[1]) * f, (p[2] + offset[2]) * f, out);
    return out;
  }

  /** The curl of the three potentials at p (in noise units): a divergence-free vector field. */
  curl(p: Vec3, octaves = 1): Vec3 {
    const [a, b, c] = CURL_OFFSETS.map((o) => this.potentialSlope(p, o, octaves)) as [Vec3, Vec3, Vec3];
    return [c[1] - b[2], a[2] - c[0], b[0] - a[1]];
  }
}

const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
const fadeSlope = (t: number): number => 30 * t * t * (t * (t - 2) + 1);
