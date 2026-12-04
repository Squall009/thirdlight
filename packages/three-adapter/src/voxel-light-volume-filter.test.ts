/**
 * The light volume update's same-face filter (voxel-light-volume-filter.ts) in the update's Node model against the
 * path-traced reference. Before: the share fell as 0.5 / (updates + 1) and any neighbour holding light counted. After:
 * the share by the rays a face holds, stopped across surfaces and cover. On the bench room (lit through a window by the
 * sky and a low sun, the sun's aimed ray on as the GPU runs it) the neighbours' spread falls at the settle and refined
 * while the error against the reference does not rise; through a door the street's cells are never set against the
 * room's (what the filter spreads in is the threshold's own light, under half of what it carried without its stops);
 * behind one cell of wall nothing at all (voxel-light-volume-reference.test.ts).
 */
import { describe, expect, it } from 'vitest';

import { volumeBlendWeight } from './voxel-light-volume-layout';
import { volumeFilterShare, volumeFilterTakes, volumeHistoryVariance, volumeRaysHeld, VOLUME_FILTER_MAX_SHARE } from './voxel-light-volume-filter';
import { VolumeUpdateModel, volumePredicateSource, type VolumeLightWorld, type VolumeModelFilter } from './voxel-light-volume-reference';
import { benchRoomReadings, benchRoomReference, benchRoomWorld, grey, mean, surfaceFaces, uniformSky, type BenchReading } from './voxel-light-volume-room-fixture';

/** The filter as it was: a share of 0.5 / (updates + 1), none at a first update, every neighbour holding light counted. */
const BEFORE: VolumeModelFilter = { share: (updates) => (updates === 0 ? 0 : 0.5 / (updates + 1)), stops: false };
/** The share by the rays held, as the update takes it, but no stop across surfaces or cover. */
const NO_STOPS: VolumeModelFilter = { share: (updates, held) => (updates === 0 ? 0 : volumeFilterShare(held)), stops: false };

const avg = (rs: readonly BenchReading[], k: keyof BenchReading): number => mean(rs.map((r) => r[k]));

/** Rays held after `n` updates of 4 rays by the blend's schedule. */
function heldAfter(n: number): number {
  let v = 1;
  for (let u = 0; u < n; u++) v = volumeHistoryVariance(v, volumeBlendWeight(u));
  return volumeRaysHeld(4, v);
}

describe("the light volume update's filter", () => {
  it('takes its share by the rays a face holds: it falls as their noise does, a replace starts it again', () => {
    expect(volumeHistoryVariance(0.1, 1)).toBe(1);
    // A plain mean of n estimates holds n of them.
    let v = 1;
    for (let u = 1; u < 10; u++) v = volumeHistoryVariance(v, 1 / (u + 1));
    expect(volumeRaysHeld(4, v)).toBeCloseTo(40, 6);
    // The blend's schedule (a mean of about the last quarter): about 19 rays at the settle, over 100 refined.
    const at8 = heldAfter(8);
    const at64 = heldAfter(64);
    console.log(`[filter] rays held at 8 updates ${at8.toFixed(1)}, at 64 ${at64.toFixed(1)}; share ${volumeFilterShare(at8).toFixed(3)} / ${volumeFilterShare(at64).toFixed(3)} (before ${(0.5 / 9).toFixed(3)} / ${(0.5 / 65).toFixed(4)})`);
    expect(at8).toBeGreaterThan(15);
    expect(at8).toBeLessThan(25);
    expect(at64).toBeGreaterThan(100);
    // The share halves as the rays held grow fourfold (the noise's spread halves), never past its cap, none at no rays.
    expect(volumeFilterShare(4 * at8) / volumeFilterShare(at8)).toBeCloseTo(0.5, 9);
    expect(volumeFilterShare(0)).toBe(0);
    expect(volumeFilterShare(0.01)).toBe(VOLUME_FILTER_MAX_SHARE);
    // Refined it still smooths several times what the update count's share did.
    expect(volumeFilterShare(at64)).toBeGreaterThan(5 * (0.5 / 65));
    // A neighbour counts on the same surface and the same side of the cover only.
    expect(volumeFilterTakes({ backed: true, covered: true }, { backed: true, covered: true })).toBe(true);
    expect(volumeFilterTakes({ backed: true, covered: true }, { backed: false, covered: true })).toBe(false);
    expect(volumeFilterTakes({ backed: true, covered: true }, { backed: true, covered: false })).toBe(false);
  });

  it('the bench room: the spread at 8 and 64 updates falls, the error against the reference does not rise', () => {
    const w = benchRoomWorld(0.8, 3);
    const faces = surfaceFaces(new VolumeUpdateModel(w, [0, 0, 0], [8, 5, 10], { rays: 4, reach: 24, sunReach: 48, filter: false }), w);
    const ref = benchRoomReference(w, faces);
    const seeds = [1, 2];
    const before = seeds.map((s) => benchRoomReadings(w, true, BEFORE, s, faces, ref));
    const after = seeds.map((s) => benchRoomReadings(w, true, true, s, faces, ref));
    for (const [k, at] of [[0, 8], [1, 64]] as const) {
      const b = before.map((r) => r[k]);
      const a = after.map((r) => r[k]);
      console.log(`[filter] bench room at ${at} updates (${seeds.length} seeds, ${faces.length} faces, ${ref.size} against the reference): spread ${avg(b, 'spread').toFixed(3)} → ${avg(a, 'spread').toFixed(3)}, mean error ${avg(b, 'error').toFixed(3)} → ${avg(a, 'error').toFixed(3)}, mean against the reference ${avg(b, 'bias').toFixed(3)} → ${avg(a, 'bias').toFixed(3)}`);
      expect(avg(a, 'spread')).toBeLessThan((at === 8 ? 0.85 : 0.7) * avg(b, 'spread'));
      expect(avg(a, 'error')).toBeLessThanOrEqual(avg(b, 'error'));
      expect(Math.abs(avg(a, 'bias') - avg(b, 'bias'))).toBeLessThan(0.03);
    }
  }, 120_000);

  it("through a door: the street's cells are never set against the room's; the filter spreads in only the threshold's light", () => {
    // The room with a door 1 m wide and 2 m high in its west wall (x −1, z 4 … 5, y 0 … 3) onto open ground; no sun.
    const solid = (x: number, y: number, z: number): boolean => {
      if (y < 0) return true;
      const inside = x >= 0 && x < 8 && y >= 0 && y < 5 && z >= 0 && z < 10;
      const shell = x >= -1 && x < 9 && y >= 0 && y < 6 && z >= -1 && z < 11;
      const door = x === -1 && y >= 0 && y < 4 && z >= 4 && z < 6;
      return shell && !inside && !door;
    };
    const w: VolumeLightWorld = { src: volumePredicateSource(solid, [-2, -2, -2], [2, 2, 2]), sky: uniformSky(1), sun: new Float32Array(7), lamps: new Float32Array(0), lampCount: 0, albedo: () => [0.6, 0.6, 0.6] };
    const room = (filter: boolean | VolumeModelFilter): { light: number; m: VolumeUpdateModel } => {
      const m = new VolumeUpdateModel(w, [-6, 0, -2], [8, 5, 12], { rays: 4, reach: 24, sunReach: 48, filter, seed: 1 });
      for (let u = 0; u < 64; u++) m.step();
      const inside = [...m.cells.values()].filter((c) => c.c[0] >= 0 && c.c[0] < 8 && c.c[2] >= 0 && c.c[2] < 10);
      return { light: mean(inside.flatMap((c) => c.faces.map(grey))), m };
    };
    const none = room(false).light;
    const stops = room(true);
    const carried = room(NO_STOPS).light;
    console.log(`[filter] the room by the door: unfiltered ${none.toFixed(4)}, filtered ${stops.light.toFixed(4)} (${(stops.light / none).toFixed(3)}), filtered without its stops ${carried.toFixed(4)} (${(carried / none).toFixed(3)})`);
    // Without its stops the filter carries the street's light in along the floor and walls: the case can tell.
    expect(carried / none).toBeGreaterThan(1.12);
    // With them the door's threshold (under its lintel) is never set against the street, so at most the threshold's own
    // light spreads in: under half of what crossed without the stops.
    expect(stops.light - none).toBeLessThan(0.5 * (carried - none));
    const threshold = stops.m.filterSide([-1, 0, 4], 2);
    const street = stops.m.filterSide([-2, 0, 4], 2);
    expect(threshold.covered).toBe(true);
    expect(street.covered).toBe(false);
    expect(volumeFilterTakes(threshold, street)).toBe(false);
  }, 120_000);
});
