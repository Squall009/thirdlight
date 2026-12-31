/**
 * The gas's noise as a tile (fog-noise.ts) against the noise itself, worked out point by point as three's
 * `mx_noise_float` does: read with a sampler's filter it is the noise within a fiftieth of its range anywhere, across
 * the tile's sides too; and it spreads round its middle, so it neither thins nor thickens a gas.
 */
import { describe, expect, it } from 'vitest';

import { FOG_NOISE_SIDE, FOG_NOISE_TEXELS, FOG_NOISE_TILE, fogNoiseTexture, fogNoiseTile } from './fog-noise';

const wrap = (v: number, n: number): number => ((v % n) + n) % n;

/** MaterialX's hash of a corner, in 64-bit integers (the module's works in 32-bit ones). */
function hash(x: number, y: number, z: number): bigint {
  const u = (v: bigint): bigint => BigInt.asUintN(32, v);
  const rot = (v: bigint, k: bigint): bigint => u((v << k) | (v >> (32n - k)));
  let [a, b, c] = [x, y, z].map((v) => u(0xdeadbeefn + 12n + 13n + BigInt(v))) as [bigint, bigint, bigint];
  c = u((c ^ b) - rot(b, 14n));
  a = u((a ^ c) - rot(c, 11n));
  b = u((b ^ a) - rot(a, 25n));
  c = u((c ^ b) - rot(b, 16n));
  a = u((a ^ c) - rot(c, 4n));
  b = u((b ^ a) - rot(a, 14n));
  return u((c ^ b) - rot(b, 24n));
}

/** The noise at a point (noise lengths), its corners wrapping round the tile: 0 … 1. */
function noiseAt(p: readonly number[]): number {
  const cell = p.map(Math.floor);
  const f = p.map((v, a) => v - cell[a]!);
  const fade = f.map((t) => t * t * t * (t * (t * 6 - 15) + 10));
  let sum = 0;
  for (let c = 0; c < 8; c++) {
    const j = [c & 1, (c >> 1) & 1, (c >> 2) & 1];
    const [x, y, z] = f.map((v, a) => v - j[a]!) as [number, number, number];
    const h = Number(hash(...(cell.map((v, a) => wrap(v + j[a]!, FOG_NOISE_TILE)) as [number, number, number])) & 15n);
    const u = h < 8 ? x : y;
    const v = h < 4 ? y : h === 12 || h === 14 ? x : z;
    sum += ((h & 1 ? -u : u) + (h & 2 ? -v : v)) * j.reduce((w, on, a) => w * (on === 1 ? fade[a]! : 1 - fade[a]!), 1);
  }
  return Math.min(1, Math.max(0, sum * 0.982 * 0.5 + 0.5));
}

describe('the gas\'s noise as a tile', () => {
  const tile = fogNoiseTile();
  /** The tile at a point (noise lengths) as a repeating sampler reads it. */
  const read = (p: readonly number[]): number => {
    const at = p.map((v) => v * FOG_NOISE_TEXELS - 0.5);
    const i = at.map(Math.floor);
    let sum = 0;
    for (let c = 0; c < 8; c++) {
      const j = [c & 1, (c >> 1) & 1, (c >> 2) & 1];
      const [x, y, z] = i.map((v, a) => wrap(v + j[a]!, FOG_NOISE_SIDE)) as [number, number, number];
      sum += (tile[x + FOG_NOISE_SIDE * (y + FOG_NOISE_SIDE * z)]! / 255) * j.reduce((w, on, a) => w * (on === 1 ? at[a]! - i[a]! : 1 - at[a]! + i[a]!), 1);
    }
    return sum;
  };

  it('is the noise at every point, across its sides and past them', () => {
    let s = 7;
    const next = (): number => (s = (s * 16807) % 2147483647) / 2147483647;
    let worst = 0;
    for (let k = 0; k < 4000; k++) {
      const p = [0, 1, 2].map((a) => (k % 4 === a ? FOG_NOISE_TILE - 0.2 + next() * 0.4 : (next() * 3 - 1) * FOG_NOISE_TILE));
      worst = Math.max(worst, Math.abs(read(p) - noiseAt(p)));
    }
    expect(worst).toBeLessThan(0.02);
    expect(worst).toBeGreaterThan(0.001);
  });

  it('spreads evenly round its middle, over most of its range', () => {
    let sum = 0;
    let far = 0;
    for (const v of tile) {
      sum += v;
      if (Math.abs(v - 127.5) > 64) far++;
    }
    expect(sum / tile.length / 255).toBeCloseTo(0.5, 2);
    expect(far / tile.length).toBeGreaterThan(0.01);
    expect(tile.reduce((m, v) => Math.max(m, v), 0)).toBeGreaterThan(220);
  });

  it('is one byte a texel, filtered and repeating', () => {
    const t = fogNoiseTexture();
    expect([t.image.width, t.image.height, t.image.depth, (t.image.data as unknown as Uint8Array).length]).toEqual([128, 128, 128, 128 ** 3]);
    expect([t.wrapS, t.wrapT, t.wrapR].every((w) => w === t.wrapS)).toBe(true);
    expect(t.minFilter).toBe(t.magFilter);
    t.dispose();
  });
});
