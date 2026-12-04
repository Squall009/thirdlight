/**
 * The sun's first bounce aimed at (voxel-light-volume-sun.ts) in the update's Node model against the path-traced
 * reference, on the bench room (lit through a window by the sky and a low sun: a sun patch on its floor, a lit sill):
 * the neighbours' spread falls at the first settle and refined, the error against the reference does not grow, and
 * the sun's light is counted once (the room's light the same with and without the aimed ray).
 */
import { describe, expect, it } from 'vitest';

import { VolumeUpdateModel, volumeSunWorldOf } from './voxel-light-volume-reference';
import { benchRoomReadings, benchRoomReference, benchRoomWorld as roomWorld, grey, mean, surfaceFaces, type BenchReading } from './voxel-light-volume-room-fixture';
import { volumeSunPicked, volumeSunPicks, volumeSunRecord, volumeSunUnword } from './voxel-light-volume-sun';

const SEEDS = [1, 2];
const avg = (rs: readonly BenchReading[], k: keyof BenchReading): number => mean(rs.map((r) => r[k]));

describe("the sun's first bounce aimed at its source", () => {
  it("keeps per brick a record of its sun-lit faces under cover: the window's sill, not the street's ground beside it", () => {
    const w = roomWorld(0.8, 3);
    const sw = volumeSunWorldOf(w);
    // The brick holding the window's sill (open cells x −1, y 2, z 4 … 5) and the street's ground outside the house
    // (x −4 … −2, open to the sky): the record is the sill's two faces (plane 2), the ground left to the rays.
    const rec = volumeSunRecord(sw, [-1, 0, 1], 2, w.sun, 48, 24);
    const { mask, plane } = volumeSunUnword(rec[0]!);
    expect(plane).toBe(2);
    expect(mask).toBe((1 << (0 + 4 * 3)) | (1 << (1 + 4 * 3)));
    // Two faces lit whole: 2 × the colour × the sun × cos / π × a quarter of a square metre.
    expect(rec[1]!).toBeCloseTo((2 * 0.6 * 3 * w.sun[1]! * 0.25) / Math.PI, 5);
    // A face turned from the sun has none.
    expect(Array.from(volumeSunRecord(sw, [-1, 0, 1], 3, w.sun, 48, 24))).toEqual([0, 0, 0, 0]);
    // The room's ceiling cells pick the sill and the floor's sun patch.
    const recordOf = (b: readonly number[], axis: number): Float32Array => volumeSunRecord(sw, b, axis * 2 + (w.sun[axis]! < 0 ? 1 : 0), w.sun, 48, 24);
    const picks = volumeSunPicks([0, 1, 1], 3, w.sun, recordOf);
    expect(picks.some((p) => p.brick[0] === -1 && p.axis === 1 && volumeSunUnword(p.rec[0]!).plane === 2)).toBe(true);
    expect(picks.some((p) => p.brick[0] >= 0 && p.axis === 1 && volumeSunUnword(p.rec[0]!).plane === 0)).toBe(true);
    // A hit on the sill is a pick's; one on the street's ground beside it in the same brick is not.
    expect(volumeSunPicked(picks, [-1, 2, 4], 2)).toBe(true);
    expect(volumeSunPicked(picks, [-3, 0, 4], 2)).toBe(false);
  });

  it('the bench room: the spread at 8 and 64 updates falls clearly, the error against the reference does not grow', () => {
    const w = roomWorld(0.8, 3);
    const probe = new VolumeUpdateModel(w, [0, 0, 0], [8, 5, 10], { rays: 4, reach: 24, sunReach: 48, filter: true });
    const faces = surfaceFaces(probe, w);
    const ref = benchRoomReference(w, faces);
    const before = SEEDS.map((s) => benchRoomReadings(w, false, true, s, faces, ref));
    const after = SEEDS.map((s) => benchRoomReadings(w, true, true, s, faces, ref));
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
