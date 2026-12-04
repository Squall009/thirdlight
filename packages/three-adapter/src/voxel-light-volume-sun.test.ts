/**
 * The sun's first bounce aimed at (voxel-light-volume-sun.ts) in the update's Node model against the path-traced
 * reference, on the bench room (lit through a window by the sky and a low sun: a sun patch on its floor, a lit sill):
 * the neighbours' spread falls at the first settle and refined, the error against the reference does not grow, and
 * the sun's light is counted once (the room's light the same with and without the aimed ray).
 */
import { describe, expect, it } from 'vitest';

import { SH_Y0 } from './surface-probes';
import { volumeSolidAt } from './voxel-light-volume-layout';
import { VolumeUpdateModel, volumePredicateSource, volumeReferenceFace, volumeSunWorldOf, type VolumeLightWorld } from './voxel-light-volume-reference';
import { volumeSunPicked, volumeSunPicks, volumeSunRecordIndex, volumeSunRecords, volumeSunUnword } from './voxel-light-volume-sun';

function uniformSky(l: number): Float32Array {
  const s = new Float32Array(12);
  for (let k = 0; k < 3; k++) s[k] = l / SH_Y0;
  return s;
}

/** The bench room: 4 × 2.5 × 5 m inside (cells x 0 … 7, y 0 … 4, z 0 … 9), walls a cell thick, a 1 × 1 m window in its west wall. */
const roomSolid = (x: number, y: number, z: number): boolean => {
  if (y < 0) return true;
  const inside = x >= 0 && x < 8 && y >= 0 && y < 5 && z >= 0 && z < 10;
  const shell = x >= -1 && x < 9 && y >= 0 && y < 6 && z >= -1 && z < 11;
  const window = x === -1 && y >= 2 && y < 4 && z >= 4 && z < 6;
  return shell && !inside && !window;
};

/** The room under a sky of radiance `skyL` and the sun low from the west through the window (intensity `sunI`). */
function roomWorld(skyL: number, sunI: number): VolumeLightWorld {
  const sun = new Float32Array(7);
  const d = [-0.7, 0.5, 0.1];
  const len = Math.hypot(d[0]!, d[1]!, d[2]!);
  sun.set([d[0]! / len, d[1]! / len, d[2]! / len, 1, sunI, sunI, sunI]);
  return { src: volumePredicateSource(roomSolid, [-2, -2, -2], [2, 2, 2]), sky: uniformSky(skyL), sun, lamps: new Float32Array(0), lampCount: 0, albedo: () => [0.6, 0.6, 0.6] };
}

const grey = (c: readonly number[] | null | undefined): number => (c === null || c === undefined ? 0 : (c[0]! + c[1]! + c[2]!) / 3);
const mean = (v: readonly number[]): number => v.reduce((s, x) => s + x, 0) / v.length;
type Face = [number, number, number, number];

/** The surface faces of the room's cells (a solid behind the face): what the read takes. */
function surfaceFaces(m: VolumeUpdateModel, w: VolumeLightWorld): Face[] {
  const out: Face[] = [];
  for (const cell of m.cells.values()) for (let f = 0; f < 6; f++) {
    const back = [...cell.c];
    back[f >> 1]! -= (f & 1) === 1 ? -1 : 1;
    if (volumeSolidAt(w.src, back[0]!, back[1]!, back[2]!)) out.push([cell.c[0], cell.c[1], cell.c[2], f]);
  }
  return out;
}

/** The bench's `cells` measure over the surface faces: the mean relative difference of same-face neighbours (each pair once). */
function spread(m: VolumeUpdateModel, faces: readonly Face[]): number {
  const on = new Set(faces.map((f) => f.join(',')));
  const out: number[] = [];
  for (const [x, y, z, f] of faces) for (const t of [((f >> 1) + 1) % 3, ((f >> 1) + 2) % 3]) {
    const nb = [x, y, z];
    nb[t]! += 1;
    if (!on.has([...nb, f].join(','))) continue;
    const a = grey(m.held([x, y, z], f));
    const b = grey(m.held(nb, f));
    if ((a + b) / 2 >= 1e-3) out.push(Math.abs(a - b) / ((a + b) / 2));
  }
  return mean(out);
}

interface Reading {
  readonly spread: number;
  readonly error: number;
  readonly bias: number;
}

/** The model on the room (the low tier's 4 rays, filter on) at 8 and 64 updates: spread, mean relative error and mean against the reference. */
function readings(w: VolumeLightWorld, sun: boolean, seed: number, faces: readonly Face[], ref: ReadonlyMap<string, number>): [Reading, Reading] {
  const m = new VolumeUpdateModel(w, [0, 0, 0], [8, 5, 10], { rays: 4, reach: 24, sunReach: 48, filter: true, sun, seed });
  const out: Reading[] = [];
  for (let u = 1; u <= 64; u++) {
    m.step();
    if (u !== 8 && u !== 64) continue;
    const got = [...ref].map(([k, r]) => {
      const [x, y, z, f] = k.split(',').map(Number);
      return [grey(m.held([x!, y!, z!], f!)), r] as const;
    });
    out.push({ spread: spread(m, faces), error: mean(got.map(([g, r]) => Math.abs(g - r) / Math.max(r, 1e-3))), bias: mean(got.map(([g]) => g)) / mean(got.map(([, r]) => r)) });
  }
  return [out[0]!, out[1]!];
}

const SEEDS = [1, 2];
const avg = (rs: readonly Reading[], k: keyof Reading): number => mean(rs.map((r) => r[k]));

describe("the sun's first bounce aimed at its source", () => {
  it("keeps per brick a record of its sun-lit faces of each cover, the sill under the window's lintel and the street's ground apart", () => {
    const w = roomWorld(0.8, 3);
    const sw = volumeSunWorldOf(w);
    // The brick holding the window's sill (open cells x −1, y 2, z 4 … 5) and the ground outside the house (x −4 … −2).
    const [open, under] = volumeSunRecords(sw, [-1, 0, 1], 2, w.sun, 48, 24);
    const o = volumeSunUnword(open[0]!);
    const u = volumeSunUnword(under[0]!);
    // Outside: the ground plane (y 0); under the lintel: the sill (plane 2), its two faces.
    expect([o.plane, u.plane]).toEqual([0, 2]);
    expect(u.mask).toBe((1 << (0 + 4 * 3)) | (1 << (1 + 4 * 3)));
    expect(grey([open[1]!, open[2]!, open[3]!])).toBeGreaterThan(grey([under[1]!, under[2]!, under[3]!]));
    // A face turned from the sun has none.
    expect(Array.from(volumeSunRecords(sw, [-1, 0, 1], 3, w.sun, 48, 24)[0])).toEqual([0, 0, 0, 0]);
    // The room's ceiling cells pick the sill and the floor's patch, never the street's sunny ground behind the wall.
    const recordOf = (b: readonly number[], axis: number, cov: boolean): Float32Array => volumeSunRecords(sw, b, axis * 2 + (w.sun[axis]! < 0 ? 1 : 0), w.sun, 48, 24)[cov ? 1 : 0];
    const picks = volumeSunPicks([0, 1, 1], 3, w.sun, true, recordOf);
    expect(picks.length).toBeGreaterThan(1);
    expect(picks.some((p) => p.brick[0] === -1 && p.axis === 1 && volumeSunUnword(p.rec[0]!).plane === 2)).toBe(true);
    expect(picks.some((p) => p.brick[0] === -1 && p.axis === 1 && volumeSunUnword(p.rec[0]!).plane === 0)).toBe(false);
    // A hit on the sill is a pick's; one on the street's ground beside it in the same brick is not.
    expect(volumeSunPicked(picks, [-1, 2, 4], 2)).toBe(true);
    expect(volumeSunPicked(picks, [-3, 0, 4], 2)).toBe(false);
    expect(volumeSunRecordIndex(1, true)).toBe(3);
  });

  it('the bench room: the spread at 8 and 64 updates falls clearly, the error against the reference does not grow', () => {
    const w = roomWorld(0.8, 3);
    const probe = new VolumeUpdateModel(w, [0, 0, 0], [8, 5, 10], { rays: 4, reach: 24, sunReach: 48, filter: true });
    const faces = surfaceFaces(probe, w);
    const ref = new Map(faces.filter((_, i) => i % 6 === 0).map(([x, y, z, f]) => [`${x},${y},${z},${f}`, grey(volumeReferenceFace(w, [x, y, z], f, { rays: 1024, bounces: 5, reach: 24, sunReach: 48 }))]));
    const before = SEEDS.map((s) => readings(w, false, s, faces, ref));
    const after = SEEDS.map((s) => readings(w, true, s, faces, ref));
    for (const [k, at] of [[0, 8], [1, 64]] as const) {
      const b = before.map((r) => r[k]);
      const a = after.map((r) => r[k]);
      console.log(`[sun aimed] bench room at ${at} updates (${SEEDS.length} seeds, ${faces.length} faces, ${ref.size} against the reference): spread ${avg(b, 'spread').toFixed(3)} → ${avg(a, 'spread').toFixed(3)}, mean error ${avg(b, 'error').toFixed(3)} → ${avg(a, 'error').toFixed(3)}, mean against the reference ${avg(b, 'bias').toFixed(3)} → ${avg(a, 'bias').toFixed(3)}`);
      expect(avg(a, 'spread')).toBeLessThan((at === 8 ? 0.8 : 0.92) * avg(b, 'spread'));
      expect(avg(a, 'error')).toBeLessThanOrEqual(avg(b, 'error') * 1.02);
      expect(Math.abs(avg(a, 'bias') - avg(b, 'bias'))).toBeLessThan(0.06);
    }
  }, 120_000);

  it("counts the sun's light once: refined without the sky, the room holds what it holds without the aimed ray", () => {
    const w = roomWorld(0, 3);
    const blendOf = (u: number): number => 1 / (u + 1);
    const sums = [0, 0];
    for (const seed of [1]) {
      const plain = new VolumeUpdateModel(w, [0, 0, 0], [8, 5, 10], { rays: 4, reach: 24, sunReach: 48, filter: false, blendOf, seed });
      const aimed = new VolumeUpdateModel(w, [0, 0, 0], [8, 5, 10], { rays: 4, reach: 24, sunReach: 48, filter: false, blendOf, seed, sun: true });
      for (let u = 0; u < 128; u++) {
        plain.step();
        aimed.step();
      }
      for (const [x, y, z, f] of surfaceFaces(plain, w)) {
        sums[0]! += grey(plain.held([x, y, z], f));
        sums[1]! += grey(aimed.held([x, y, z], f));
      }
    }
    console.log(`[sun aimed] the room's light without the sky, aimed against plain: ${(sums[1]! / sums[0]!).toFixed(3)}`);
    // Counted twice the sun's first bounce would add about half again (it is most of the room's light here).
    expect(sums[1]! / sums[0]!).toBeGreaterThan(0.95);
    expect(sums[1]! / sums[0]!).toBeLessThan(1.07);
  }, 120_000);
});
