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
 * The arithmetic the wave sum is written in: plain numbers on the CPU
 * ({@link NUMBER_MATH}), the shader's nodes in the fluid shader's vertex
 * and pixel stages. One definition ({@link waveSum}) for both, so the GPU
 * follows the CPU step for step; `C` is what a comparison gives.
 */
export interface WaveMath<T, C = boolean> {
  num(v: number): T;
  add(a: T, b: T): T;
  sub(a: T, b: T): T;
  mul(a: T, b: T): T;
  div(a: T, b: T): T;
  neg(a: T): T;
  min(a: T, b: T): T;
  max(a: T, b: T): T;
  sqrt(a: T): T;
  sin(a: T): T;
  cos(a: T): T;
  floor(a: T): T;
  /** a to the power b, a ≥ 0 (0 to the power 0 is 1). */
  pow(a: T, b: T): T;
  greater(a: T, b: T): C;
  /** `yes` where `c`, else `no`. */
  choose(c: C, yes: T, no: T): T;
}

/** {@link WaveMath} over JavaScript numbers (double precision): what {@link waveAt} sums with. */
export const NUMBER_MATH: WaveMath<number> = Object.freeze({
  num: (v: number) => v,
  add: (a: number, b: number) => a + b,
  sub: (a: number, b: number) => a - b,
  mul: (a: number, b: number) => a * b,
  div: (a: number, b: number) => a / b,
  neg: (a: number) => -a,
  min: Math.min,
  max: Math.max,
  sqrt: Math.sqrt,
  sin: Math.sin,
  cos: Math.cos,
  floor: Math.floor,
  pow: Math.pow,
  greater: (a: number, b: number) => a > b,
  choose: (c: boolean, yes: number, no: number) => (c ? yes : no),
});

/** A fluid's `waves` group as a {@link waveSum} reads it, in its arithmetic. */
export interface WaveInputs<T> {
  readonly amplitude: T;
  readonly wavelength: T;
  readonly steepness: T;
  /** How many rows of {@link WAVE_SET} are summed. */
  readonly count: T;
  readonly windTurn: T;
  readonly windDrive: T;
}

/** What {@link waveSum} gives: the height, the move along x and z, and the unit normal. */
export interface WaveSum<T> {
  readonly height: T;
  readonly dx: T;
  readonly dz: T;
  readonly nx: T;
  readonly ny: T;
  readonly nz: T;
}

/** The way a wave of the sum runs (unit, x and z) and its wave number (2π over its length, a metre). */
export interface WaveLine<T> {
  readonly ux: T;
  readonly uz: T;
  readonly k: T;
}

/** The waves' height scale: the amplitude times the wind's strength (gusts included) to the power `windDrive`. */
export function waveHeightScale<T, C>(o: WaveMath<T, C>, w: WaveInputs<T>, amount: T): T {
  return o.mul(w.amplitude, o.pow(o.max(o.num(0), amount), w.windDrive));
}

/**
 * Wave `i`'s place in its period at `seconds` for a fluid of `wavelength` (0 … 1): what the time term reads. Worked
 * out in the sum's own arithmetic; a shader is handed it worked out on the page in double precision ({@link
 * waveFractions}), never the clock, so its phase stays exact over hours.
 */
export function waveFraction<T, C>(o: WaveMath<T, C>, wavelength: T, i: number, seconds: T): T {
  const n = o.num;
  const k = o.div(n(TWO_PI), o.mul(wavelength, n(WAVE_SET[i]!.length)));
  // Deep water: ω = √(g k); the time term as a fraction of the period.
  const cycles = o.mul(seconds, o.div(o.sqrt(o.mul(n(FALL_GRAVITY_MS2), k)), n(TWO_PI)));
  return o.sub(cycles, o.floor(cycles));
}

/** Every wave's {@link waveFraction} at `seconds` for a fluid of `wavelength`, in double precision (`out`: 8 numbers). */
export function waveFractions(wavelength: number, seconds: number, out: number[] = new Array<number>(WAVE_SET.length).fill(0)): number[] {
  for (let i = 0; i < WAVE_SET.length; i += 1) out[i] = waveFraction(NUMBER_MATH, wavelength, i, seconds);
  return out;
}

/**
 * The wave sum at still-surface point (x, z) at `seconds`, its height
 * scale `height` ({@link waveHeightScale}) and the wind's direction there:
 * the first `rows` rows of {@link WAVE_SET}, each multiplied by `active(i)`
 * when given (a shader sums every row and switches off those past the
 * fluid's count, and those too short for its pixel to show; the CPU sums
 * `count` rows), each wave's place in its period
 * `fraction(i)` when given (a shader's, worked out on the page), else
 * {@link waveFraction} of `seconds`. The order of every operation is the
 * CPU's: in numbers it is {@link waveAt} bit for bit.
 */
export function waveSum<T, C>(o: WaveMath<T, C>, w: WaveInputs<T>, height: T, dirX: T, dirZ: T, x: T, z: T, seconds: T, rows: number, active?: (i: number, wave: WaveLine<T>) => T, fraction?: (i: number) => T): WaveSum<T> {
  const n = o.num;
  // The main direction: +x turned toward the wind's by windTurn (opposite and half turned: the wind's).
  const t = w.windTurn;
  const tx = o.add(n(1), o.mul(o.sub(dirX, n(1)), t));
  const tz = o.mul(dirZ, t);
  const len = o.sqrt(o.add(o.mul(tx, tx), o.mul(tz, tz)));
  const turned = o.greater(len, n(1e-4));
  const bx = o.choose(turned, o.div(tx, len), dirX);
  const bz = o.choose(turned, o.div(tz, len), dirZ);
  let h = n(0);
  let dx = n(0);
  let dz = n(0);
  let gx = n(0);
  let gz = n(0);
  let sxx = n(0);
  let sxz = n(0);
  let szz = n(0);
  for (let i = 0; i < rows; i += 1) {
    const row = WAVE_SET[i]!;
    const c = n(TURN_COS[i]!);
    const s = n(TURN_SIN[i]!);
    const ux = o.sub(o.mul(bx, c), o.mul(bz, s));
    const uz = o.add(o.mul(bx, s), o.mul(bz, c));
    const k = o.div(n(TWO_PI), o.mul(w.wavelength, n(row.length)));
    const a0 = o.mul(height, n(row.length));
    const a = active === undefined ? a0 : o.mul(a0, active(i, { ux, uz, k }));
    // The horizontal reach: steepness of a circle's orbit for small waves, bounded so the sum never folds.
    const q = o.mul(w.steepness, o.min(a, o.div(n(1), o.mul(w.count, k))));
    // The time term as a fraction of the period, exact over hours.
    const f = fraction !== undefined ? fraction(i) : waveFraction(o, w.wavelength, i, seconds);
    const theta = o.add(o.sub(o.mul(k, o.add(o.mul(ux, x), o.mul(uz, z))), o.mul(n(TWO_PI), f)), n(row.phase));
    const sn = o.sin(theta);
    const cs = o.cos(theta);
    h = o.add(h, o.mul(a, sn));
    dx = o.add(dx, o.mul(o.mul(q, ux), cs));
    dz = o.add(dz, o.mul(o.mul(q, uz), cs));
    gx = o.add(gx, o.mul(o.mul(o.mul(a, k), ux), cs));
    gz = o.add(gz, o.mul(o.mul(o.mul(a, k), uz), cs));
    const qs = o.mul(o.mul(q, k), sn);
    sxx = o.add(sxx, o.mul(o.mul(qs, ux), ux));
    sxz = o.add(sxz, o.mul(o.mul(qs, ux), uz));
    szz = o.add(szz, o.mul(o.mul(qs, uz), uz));
  }
  // The surface's tangents along x and z, crossed (z × x points up).
  const txx = o.sub(n(1), sxx);
  const tzz = o.sub(n(1), szz);
  const nx = o.sub(o.mul(o.neg(gz), sxz), o.mul(tzz, gx));
  const ny = o.sub(o.mul(tzz, txx), o.mul(sxz, sxz));
  const nz = o.sub(o.mul(o.neg(sxz), gx), o.mul(gz, txx));
  const nl = o.sqrt(o.add(o.add(o.mul(nx, nx), o.mul(ny, ny)), o.mul(nz, nz)));
  return { height: h, dx, dz, nx: o.div(nx, nl), ny: o.div(ny, nl), nz: o.div(nz, nl) };
}

/**
 * The waves at still-surface point (x, z) at `seconds` of the clock, for a
 * fluid's `waves` group and the wind there (`out`: an answer to fill, else
 * a new one). The surface point lies at (x + dx, height, z + dz).
 */
export function waveAt(waves: FluidWaves, wind: WaveWind, x: number, z: number, seconds: number, out: WaveAnswer = flatWave()): WaveAnswer {
  const count = Math.min(waves.count, WAVE_SET.length);
  const height = waveHeightScale(NUMBER_MATH, waves, wind.amount);
  out.height = 0;
  out.dx = 0;
  out.dz = 0;
  out.nx = 0;
  out.ny = 1;
  out.nz = 0;
  if (!(height > 0) || count <= 0) return out;
  const r = waveSum(NUMBER_MATH, waves, height, wind.dirX, wind.dirZ, x, z, seconds, count);
  out.height = r.height;
  out.dx = r.dx;
  out.dz = r.dz;
  out.nx = r.nx;
  out.ny = r.ny;
  out.nz = r.nz;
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
