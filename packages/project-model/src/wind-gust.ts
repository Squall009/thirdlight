/**
 * The wind's gust pattern: one definition of its bytes and of how they are
 * read, so the renderer's shaders and the simulation get the same gusts.
 *
 * The pattern is a tiling noise texture (`makeWindNoise`, single channel,
 * `WIND_NOISE_TEXELS`² bytes) read with repeat wrapping and bilinear
 * filtering at mip level 0, the way a GPU samples it: texel (i, j) holds
 * byte `j * size + i`, its centre at ((i + 0.5) / size, (j + 0.5) / size) in
 * tile units, and a value is the byte over 255. A ground point (x, z) is
 * read at u from x and v from z.
 *
 * The global pattern is read twice, at the wind's size and at a finer second
 * layer, each scrolled along the wind by an offset kept in tile units
 * (`WindScroll`, worked out in double precision); where a zone changes the
 * pattern's direction, speed or size, it flows instead (two reads half a
 * period apart, each restarting while its weight is zero), blended in by the
 * zone's deviation. The renderer's `WindField` mirrors `windGust` in TSL;
 * this file is the reference, written as plain arithmetic a shader can
 * follow step for step.
 */
import { tileHash } from '@thirdlight/shared';

import type { WindPoint, WindValues } from './wind';
import type { WindOctave } from './materials';

/** Texels a side of the engine's neutral gust pattern. */
export const WIND_NOISE_TEXELS = 128;
/** Seconds of one flow period where a zone moves the pattern (each read restarts once a period, unseen). */
export const WIND_FLOW_PERIOD_S = 6;
/** How much of the gust pattern each layer gives (sums to 1). */
export const WIND_LAYER_SHARE = Object.freeze([0.65, 0.35] as const);
/** Where the second layer is read from (a shift, so the two layers never start in step). */
export const WIND_SECOND_LAYER_SHIFT = Object.freeze([0.37, 0.71] as const);
/** How a flowing read's restart moves it (tile units a restart, wrapped): no two periods read the same place. */
export const WIND_FLOW_RESTART = Object.freeze([0.37, 0.61] as const);

const hash2 = (x: number, y: number, seed: number): number => tileHash(x, y, seed) / 4294967296;

/**
 * The engine's neutral gust pattern: tiling value noise (three octaves on
 * lattices that divide the tile), stretched to the full 0–255 range.
 * Deterministic; no look of its own beyond soft blobs.
 */
export function makeWindNoise(size = WIND_NOISE_TEXELS): Uint8Array {
  const out = new Float32Array(size * size);
  const octaves: readonly [number, number][] = [[4, 0.55], [8, 0.3], [16, 0.15]];
  for (const [cells, amp] of octaves) {
    const step = size / cells;
    for (let y = 0; y < size; y += 1) {
      const gy = y / step;
      const y0 = Math.floor(gy);
      const ty = gy - y0;
      const sy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < size; x += 1) {
        const gx = x / step;
        const x0 = Math.floor(gx);
        const tx = gx - x0;
        const sx = tx * tx * (3 - 2 * tx);
        const v = (i: number, j: number): number => hash2((x0 + i) % cells, (y0 + j) % cells, cells);
        const top = v(0, 0) + (v(1, 0) - v(0, 0)) * sx;
        const bottom = v(0, 1) + (v(1, 1) - v(0, 1)) * sx;
        out[y * size + x]! += (top + (bottom - top) * sy) * amp;
      }
    }
  }
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of out) {
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  const bytes = new Uint8Array(size * size);
  for (let i = 0; i < out.length; i += 1) bytes[i] = Math.round(((out[i]! - lo) / Math.max(1e-6, hi - lo)) * 255);
  return bytes;
}

const fract = (v: number): number => v - Math.floor(v);

/** The pattern at (u, v) in tile units as the GPU reads it: repeat wrapping, bilinear between texel centres, 0–1. */
export function sampleWindNoise(bytes: Uint8Array, size: number, u: number, v: number): number {
  const fx = u * size - 0.5;
  const fy = v * size - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const i0 = ((x0 % size) + size) % size;
  const j0 = ((y0 % size) + size) % size;
  const i1 = (i0 + 1) % size;
  const j1 = (j0 + 1) % size;
  const a = bytes[j0 * size + i0]!;
  const b = bytes[j0 * size + i1]!;
  const c = bytes[j1 * size + i0]!;
  const d = bytes[j1 * size + i1]!;
  const top = a + (b - a) * tx;
  const bottom = c + (d - c) * tx;
  return (top + (bottom - top) * ty) / 255;
}

/**
 * The global pattern's scroll (tile units, wrapped): [layer 1 u, v, layer 2
 * u, v]. Under a steady wind it is a function of the clock alone; when the
 * wind changes the scroll so far is kept and the new velocity carries on
 * from there, as the clouds' travel does, so the pattern never jumps or
 * races. The renderer ticks it each frame, the simulation each step.
 */
export class WindScroll {
  private readonly anchor = [0, 0, 0, 0];
  private readonly rate = [0, 0, 0, 0];
  private from: number | null = null;
  private readonly now = [0, 0, 0, 0];

  /** The scroll at `seconds` for the global wind `v` and its second layer's shares. */
  tick(v: Readonly<WindValues>, octave: Readonly<WindOctave>, seconds: number): readonly number[] {
    const s2 = v.scale * octave.scale;
    const u2 = v.speed * octave.speed;
    const u = this.rate;
    const ux = (v.dirX * v.speed) / v.scale;
    const uz = (v.dirZ * v.speed) / v.scale;
    const wx = (v.dirX * u2) / s2;
    const wz = (v.dirZ * u2) / s2;
    const a = this.anchor;
    if (this.from === null) {
      this.from = seconds;
      a[0] = fract(ux * seconds);
      a[1] = fract(uz * seconds);
      a[2] = fract(wx * seconds);
      a[3] = fract(wz * seconds);
    } else if (ux !== u[0] || uz !== u[1] || wx !== u[2] || wz !== u[3]) {
      const dt = seconds - this.from;
      for (let i = 0; i < 4; i++) a[i] = fract(a[i]! + u[i]! * dt);
      this.from = seconds;
    }
    u[0] = ux;
    u[1] = uz;
    u[2] = wx;
    u[3] = wz;
    const dt = seconds - this.from;
    const n = this.now;
    n[0] = fract(a[0]! + ux * dt);
    n[1] = fract(a[1]! + uz * dt);
    n[2] = fract(a[2]! + wx * dt);
    n[3] = fract(a[3]! + wz * dt);
    return n;
  }

  /** Forget the history (a new run): the next tick anchors at its clock. */
  reset(): void {
    this.from = null;
    this.anchor.fill(0);
    this.rate.fill(0);
  }
}

/** The pattern at ground point (x, z) for a pattern moved `ox`, `oz` metres, `scale` metres wide, its reads shifted by (`su`, `sv`). */
function flowingPattern(noise: Uint8Array, size: number, octave: Readonly<WindOctave>, x: number, z: number, ox: number, oz: number, scale: number, su: number, sv: number): number {
  const first = sampleWindNoise(noise, size, (x - ox) / scale + su, (z - oz) / scale + sv);
  const s2 = scale * octave.scale;
  const second = sampleWindNoise(noise, size, (x - ox * octave.speed) / s2 + su + WIND_SECOND_LAYER_SHIFT[0], (z - oz * octave.speed) / s2 + sv + WIND_SECOND_LAYER_SHIFT[1]);
  return first * WIND_LAYER_SHARE[0] + second * WIND_LAYER_SHARE[1];
}

/**
 * The gust pattern's value (0–1) at ground point (x, z): `global` the global
 * wind, `octave` its second layer's shares, `scroll` the global pattern's
 * ({@link WindScroll}), `point` the wind there (`windAt`), `seconds` the
 * clock the flowing reads use. The wind's strength there is
 * `point.strength + point.gust * windGust(…)`.
 */
export function windGust(noise: Uint8Array, size: number, global: Readonly<WindValues>, octave: Readonly<WindOctave>, scroll: ArrayLike<number>, point: Readonly<WindPoint>, x: number, z: number, seconds: number): number {
  const first = sampleWindNoise(noise, size, x / global.scale - scroll[0]!, z / global.scale - scroll[1]!);
  const s2 = global.scale * octave.scale;
  const second = sampleWindNoise(noise, size, x / s2 - scroll[2]! + WIND_SECOND_LAYER_SHIFT[0], z / s2 - scroll[3]! + WIND_SECOND_LAYER_SHIFT[1]);
  let gust = first * WIND_LAYER_SHARE[0] + second * WIND_LAYER_SHARE[1];
  if (point.deviation > 0) {
    const phase = seconds / WIND_FLOW_PERIOD_S;
    let sum = 0;
    let norm2 = 0;
    for (const k of [0, 0.5]) {
      const f = fract(phase + k);
      const whole = Math.floor(phase + k);
      const travel = point.speed * f * WIND_FLOW_PERIOD_S;
      const n = flowingPattern(noise, size, octave, x, z, point.dirX * travel, point.dirZ * travel, point.scale, fract(whole * WIND_FLOW_RESTART[0]), fract(whole * WIND_FLOW_RESTART[1]));
      const w = 1 - Math.abs(f * 2 - 1);
      sum += n * w;
      norm2 += w * w;
    }
    const local = Math.min(1, Math.max(0, (sum - 0.5) / Math.max(Math.sqrt(norm2), 1e-3) + 0.5));
    gust += (local - gust) * point.deviation;
  }
  return gust;
}
