/**
 * The fluid's waves: one function, shared by the simulation (a surface's
 * height under a floating body, `ctx.water`) and the fluid shader's vertex
 * stage, so what floats rides the waves that are drawn.
 *
 * A small sum of directional Gerstner waves from the fluid's `waves` block.
 * The waves' main direction turns from the world's +x toward the wind's
 * direction at the point by `windTurn`; their height is `amplitude` scaled
 * by the wind's strength there (gusts included) to the power `windDrive`
 * (0: the wind does not change it; 1: in proportion; 2: as its square), so
 * with no wind, or an amplitude of 0, the surface is exactly flat. Each of
 * the `count` waves is one row of {@link WAVE_SET}: turned from the main
 * direction, a share of the wavelength (and of the height, so every wave is
 * as steep), its own phase; it travels at deep water's speed for its length.
 * `steepness` sharpens the crests by moving the surface toward them, never
 * far enough to fold it (the waves' horizontal reach times their wave
 * numbers sums to at most `steepness`).
 *
 * Plain arithmetic in a fixed order (no randomness, no clock read), so the
 * same inputs give the same bits on any thread, and a shader can follow it
 * step for step. The time term is worked out in double precision as a
 * fraction of each wave's period, so the phase stays exact over hours.
 */
import { FALL_GRAVITY_MS2 } from '@thirdlight/voxel';

import type { ResolvedVoxelFluid } from './voxel-fluid';

/** A fluid's waves group with every field given. */
export type FluidWaves = Readonly<Required<ResolvedVoxelFluid['waves']>>;

/** The wind the waves see at a point: its direction (unit, x and z) and its strength with gusts (`windAt` and `windGust`). */
export interface WaveWind {
  readonly dirX: number;
  readonly dirZ: number;
  readonly amount: number;
}

/** One wave of the set: its turn from the main direction (radians), its share of the wavelength and height, its phase (radians). */
export interface WaveRow {
  readonly turn: number;
  readonly length: number;
  readonly phase: number;
}

/**
 * The waves a fluid sums, in order (a block's `count` takes the first
 * rows). Turns spread to both sides of the main direction and lengths
 * that are no simple ratio of each other, so the sum never repeats in
 * a pattern the eye picks out; the first is the longest and lies along
 * the main direction.
 */
export const WAVE_SET: readonly WaveRow[] = Object.freeze([
  { turn: 0, length: 1, phase: 0 },
  { turn: 0.42, length: 0.71, phase: 1.7 },
  { turn: -0.55, length: 0.53, phase: 4.1 },
  { turn: 0.9, length: 0.39, phase: 2.6 },
  { turn: -1.05, length: 0.29, phase: 5.3 },
  { turn: 0.2, length: 0.83, phase: 0.9 },
  { turn: -0.3, length: 0.61, phase: 3.4 },
  { turn: 1.25, length: 0.23, phase: 6 },
].map((r) => Object.freeze(r)));

/** The turns' cosines and sines, worked out once (the shader takes the same numbers as constants). */
const TURN_COS = WAVE_SET.map((r) => Math.cos(r.turn));
const TURN_SIN = WAVE_SET.map((r) => Math.sin(r.turn));

const TWO_PI = 2 * Math.PI;

/** What the waves do at a point of the still surface. */
export interface WaveAnswer {
  /** Metres above the still surface. */
  height: number;
  /** Metres the surface point moved along x and z (toward the crests). */
  dx: number;
  dz: number;
  /** The surface's unit normal there. */
  nx: number;
  ny: number;
  nz: number;
}

/** A flat answer: no height, no move, the normal up. */
export const flatWave = (): WaveAnswer => ({ height: 0, dx: 0, dz: 0, nx: 0, ny: 1, nz: 0 });

/**
 * The waves at still-surface point (x, z) at `seconds` of the clock, for a
 * fluid's `waves` group and the wind there (`out`: an answer to fill, else
 * a new one). The surface point lies at (x + dx, height, z + dz).
 */
export function waveAt(waves: FluidWaves, wind: WaveWind, x: number, z: number, seconds: number, out: WaveAnswer = flatWave()): WaveAnswer {
  const count = Math.min(waves.count, WAVE_SET.length);
  const height = waves.amplitude * Math.pow(Math.max(0, wind.amount), waves.windDrive);
  out.height = 0;
  out.dx = 0;
  out.dz = 0;
  out.nx = 0;
  out.ny = 1;
  out.nz = 0;
  if (!(height > 0) || count <= 0) return out;
  // The main direction: +x turned toward the wind's by windTurn (opposite and half turned: the wind's).
  const t = waves.windTurn;
  let bx = 1 + (wind.dirX - 1) * t;
  let bz = wind.dirZ * t;
  const len = Math.sqrt(bx * bx + bz * bz);
  if (len > 1e-4) {
    bx /= len;
    bz /= len;
  } else {
    bx = wind.dirX;
    bz = wind.dirZ;
  }
  let h = 0;
  let dx = 0;
  let dz = 0;
  let gx = 0;
  let gz = 0;
  let sxx = 0;
  let sxz = 0;
  let szz = 0;
  for (let i = 0; i < count; i += 1) {
    const row = WAVE_SET[i]!;
    const c = TURN_COS[i]!;
    const s = TURN_SIN[i]!;
    const ux = bx * c - bz * s;
    const uz = bx * s + bz * c;
    const k = TWO_PI / (waves.wavelength * row.length);
    const a = height * row.length;
    // The horizontal reach: steepness of a circle's orbit for small waves, bounded so the sum never folds.
    const q = waves.steepness * Math.min(a, 1 / (count * k));
    // Deep water: ω = √(g k); the time term as a fraction of the period, exact over hours.
    const cycles = seconds * (Math.sqrt(FALL_GRAVITY_MS2 * k) / TWO_PI);
    const theta = k * (ux * x + uz * z) - TWO_PI * (cycles - Math.floor(cycles)) + row.phase;
    const sn = Math.sin(theta);
    const cs = Math.cos(theta);
    h += a * sn;
    dx += q * ux * cs;
    dz += q * uz * cs;
    gx += a * k * ux * cs;
    gz += a * k * uz * cs;
    const qs = q * k * sn;
    sxx += qs * ux * ux;
    sxz += qs * ux * uz;
    szz += qs * uz * uz;
  }
  // The surface's tangents along x and z, crossed (z × x points up).
  const txx = 1 - sxx;
  const tzz = 1 - szz;
  const nx = -gz * sxz - tzz * gx;
  const ny = tzz * txx - sxz * sxz;
  const nz = -sxz * gx - gz * txx;
  const n = Math.sqrt(nx * nx + ny * ny + nz * nz);
  out.height = h;
  out.dx = dx;
  out.dz = dz;
  out.nx = nx / n;
  out.ny = ny / n;
  out.nz = nz / n;
  return out;
}

/**
 * The waves' height over a world point (x, z): the still-surface point
 * whose moved place lies over (x, z), found by `steps` fixed steps (the
 * surface moves by at most `steepness / k` of a wave, so three steps land
 * within millimetres). What a floating body asks.
 */
export function waveHeightAt(waves: FluidWaves, wind: WaveWind, x: number, z: number, seconds: number, steps = 3, out: WaveAnswer = flatWave()): WaveAnswer {
  let px = x;
  let pz = z;
  waveAt(waves, wind, px, pz, seconds, out);
  for (let i = 0; i < steps && (out.dx !== 0 || out.dz !== 0); i += 1) {
    px = x - out.dx;
    pz = z - out.dz;
    waveAt(waves, wind, px, pz, seconds, out);
  }
  return out;
}
