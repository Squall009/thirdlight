/**
 * How a start shows (voxel-light-volume-start.ts), on the update's Node model of the bench room and the CPU twins the
 * update's WGSL carries:
 *
 * - a look switched from noon to night scales what the bricks hold at once (every face still holding light: the read
 *   never falls to the flat term), and each brick's first update after the start moves half the way from that toward
 *   its estimate, where replacing it moved all the way at once;
 * - a new brick reads its coarser levels' light before its first update and its first update blends from it (a cell
 *   beside a wall from the open side's coarse cell);
 * - the scale pass's twin keeps a held cell holding light and the jump's scale is only ever darker;
 * - an edit far from a brick leaves its light as even as it was (it keeps history), where a start showed the noise of
 *   single estimates.
 */
import { describe, expect, it } from 'vitest';
import { CPU_SCALAR_OPS } from '@thirdlight/shared';

import { benchRoomWorld, BENCH_ROOM_BOX, grey, mean, surfaceFaces, uniformSky } from './voxel-light-volume-room-fixture';
import { VolumeUpdateModel, volumePredicateSource, volumeWriteFace, type VolumeLightWorld } from './voxel-light-volume-reference';
import { volumeBoxSeen, volumeCellHolds, volumeDecode, volumeEditKeeps, volumeEncode, volumeReadLevels } from './voxel-light-volume-layout';
import { VOLUME_LIST_SEEDED, VOLUME_START_BLEND, volumeJumpScale, volumeScaleWgsl, volumeScaleWord, volumeStartSeed, volumeStartSeedCell } from './voxel-light-volume-start';
import { volumeUpdateWgsl } from './voxel-light-volume-wgsl';
import { VolumeSunSkyWatch } from './voxel-light-volume-follow';

const RAYS = 4;

describe('a start of the light volume', () => {
  it('a look switched from noon to night: the light scaled at once, every face still lit, the first update half the way to its estimate', () => {
    const world = benchRoomWorld(0.8, 3);
    const noon = { sky: Float32Array.from(world.sky), sun: Float32Array.from(world.sun) };
    const model = (): VolumeUpdateModel => new VolumeUpdateModel(world, BENCH_ROOM_BOX[0], BENCH_ROOM_BOX[1], { rays: RAYS, reach: 24, sunReach: 48, filter: true, seed: 3 });
    const a = model();
    const b = model();
    for (let i = 0; i < 12; i++) {
      a.step();
      b.step();
    }
    const faces = surfaceFaces(a, world);
    const at = (m: VolumeUpdateModel): number[] => faces.map(([x, y, z, f]) => grey(m.held([x, y, z], f)));
    const noonLight = mean(at(a));
    // Night: a dim blue sky, the sun off (the arrays the model reads are changed in place).
    const nightSky = uniformSky(0.05);
    for (let c = 0; c < 3; c++) nightSky[c] = nightSky[c]! * [0.6, 0.8, 1.2][c]!;
    (world.sky as Float32Array).set(nightSky);
    (world.sun as Float32Array)[3] = 0;
    const scale = volumeJumpScale(noon, { sky: world.sky, sun: world.sun });
    expect(scale.every((v) => v > 0 && v < 1)).toBe(true);
    expect(scale[2]).toBeGreaterThan(scale[0]!);
    // The night's own settled light, for how far the start is from it.
    const night = model();
    for (let i = 0; i < 12; i++) night.step();
    const nightLight = mean(at(night));
    expect(noonLight / nightLight).toBeGreaterThan(5);
    a.restart({ scale });
    // `b` as the update was before: its first update after a start replaced what the face held.
    b.restart({ scale, blend: 1 });
    const started = at(a);
    console.log(`[start] noon ${noonLight.toFixed(4)} night ${nightLight.toFixed(4)} scaled ${mean(started).toFixed(4)} scale ${scale.map((v) => v.toFixed(4)).join(' ')}`);
    // Every face the read takes still holds light (never the flat term), and the scale took the most of the way from the
    // noon light to the night's at once (in this room, lit by the sun's patch through its window, the known terms'
    // ratio leaves it about 3 times the night's, from 74 times; with the scale off it stays at the noon light).
    expect(faces.every(([x, y, z, f]) => a.held([x, y, z], f) !== null)).toBe(true);
    expect(Math.abs(Math.log(mean(started) / nightLight))).toBeLessThan(Math.abs(Math.log(noonLight / nightLight)) / 3);
    a.step();
    b.step();
    const moved = at(a).map((v, k) => Math.abs(v - started[k]!));
    const jumped = at(b).map((v, k) => Math.abs(v - started[k]!));
    expect(mean(moved) / mean(jumped)).toBeCloseTo(VOLUME_START_BLEND, 6);
    // From there it goes on to the night's light (its later updates as any brick's; the night started from nothing has
    // its bounces still building at 12 updates, so it is held against the same at 48).
    for (let i = 0; i < 11; i++) a.step();
    for (let i = 0; i < 36; i++) night.step();
    const nightRefined = mean(at(night));
    console.log(`[start] after 12 ${mean(at(a)).toFixed(5)} night at 12 ${nightLight.toFixed(5)}, at 48 ${nightRefined.toFixed(5)}`);
    expect(Math.abs(Math.log(mean(at(a)) / nightRefined))).toBeLessThan(Math.abs(Math.log(mean(started) / nightRefined)) / 2);
  });

  it('a new brick reads its coarser levels before its first update and starts from them; beside a wall from the open side', () => {
    // A floor (y < 0) and a wall (x < 1, level-0 cells): the coarse level 1 holds one light in every open cell.
    const solid = (x: number, y: number, z: number): boolean => y < 0 || x < 1;
    const src = volumePredicateSource(solid, [-2, -2, -2], [2, 2, 2]);
    const coarse: [number, number, number] = [0.3, 0.32, 0.4];
    const coarseSolid = (l: number, c: readonly number[]): boolean => {
      const n = 1 << l;
      for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) for (let z = 0; z < n; z++) if (solid(c[0]! * n + x, c[1]! * n + y, c[2]! * n + z)) return true;
      return false;
    };
    const word = (l: number, c: readonly number[]): number => (l === 1 && !coarseSolid(l, c) ? volumeEncode(...coarse) : 0);
    // Before its first update the level-0 brick is not in the index (unknown): the read takes the coarse light.
    const faces = (level: number, x: number, y: number, z: number): (readonly number[])[] | null | undefined => {
      if (level === 0) return undefined;
      const w = word(level, [x, y, z]);
      return w === 0 ? null : Array.from({ length: 6 }, () => volumeDecode(w));
    };
    const read = volumeReadLevels([3.1, 0, 2.3], [0, 1, 0], faces, CPU_SCALAR_OPS);
    expect(read.weight).toBeGreaterThan(0.5);
    for (let k = 0; k < 3; k++) expect(read.light[k]).toBeCloseTo(volumeDecode(volumeEncode(...coarse))[k]!, 6);
    // A cell beside the wall (x 1): its own 1 m cell holds the wall; its face away from the wall starts from the open
    // side's coarse cell, its face toward the wall from none (that face's estimate replaces).
    const cell = [1, 0, 3];
    expect(volumeCellHolds(src, cell[0]!, cell[1]!, cell[2]!)).toBe(true);
    expect(word(1, [0, 0, 1])).toBe(0);
    expect(volumeStartSeedCell(0, cell, 0, 1)).toEqual([1, 0, 1]);
    expect(volumeStartSeed(0, cell, 0, word)).not.toBeNull();
    expect(volumeStartSeed(0, cell, 1, word)).toBeNull();
    // Its first write: half the way from the coarse light to its estimate, where it was the estimate alone.
    const est = [0.9, 0.7, 0.5];
    const seed = volumeStartSeed(0, [3, 0, 3], 2, word)!;
    expect(seed).not.toBeNull();
    const first = volumeWriteFace(est, seed, [], VOLUME_START_BLEND, 0);
    for (let k = 0; k < 3; k++) expect(first[k]).toBeCloseTo((seed[k]! + est[k]!) / 2, 9);
  });

  it('the update carries the start (the seeded bit, the coarse seed) and the scale pass its twin', () => {
    const code = volumeUpdateWgsl(false, false);
    expect(code).toContain('fn volume_start_seed(level: u32, c: vec3<i32>, f: u32) -> vec4<f32>');
    expect(code).toContain(`let level = u32(info.z) & ${VOLUME_LIST_SEEDED - 1}u;`);
    expect(code).toContain(`if ((u32(info.z) & ${VOLUME_LIST_SEEDED}u) != 0u) {`);
    expect(code).toContain('let w = volume_level_word(l, vec3<i32>(floor((p + n * (0.5 * m)) / m)), f);');
    expect(volumeScaleWgsl()).toContain('volume_encode(volume_decode(w) * sp.scale.xyz)');
    // The scale's twin: a held word stays held (the encoder never writes 0), within the word's precision of the product.
    for (const v of [[1e-4, 2e-4, 5e-5], [0.02, 0.5, 0.3], [3, 1, 0], [120, 80, 60]]) {
      const w = volumeEncode(v[0]!, v[1]!, v[2]!);
      for (const s of [[0.01, 0.02, 0.05], [0.5, 0.5, 0.5], [1e-6, 1e-6, 1e-6]]) {
        const out = volumeScaleWord(w, s);
        expect(out).not.toBe(0);
        const d = volumeDecode(w);
        const got = volumeDecode(out);
        const top = Math.max(...d.map((x, k) => x * s[k]!));
        for (let k = 0; k < 3; k++) expect(Math.abs(got[k]! - d[k]! * s[k]!)).toBeLessThanOrEqual(Math.max(top / 256, 1e-7));
      }
    }
    expect(volumeScaleWord(0, [0.5, 0.5, 0.5])).toBe(0);
    // Only ever darker; nothing for a first sky.
    const noon = { sky: uniformSky(0.8), sun: Float32Array.from([0, 1, 0, 1, 3, 3, 3]) };
    const night = { sky: uniformSky(0.05), sun: Float32Array.from([0, 1, 0, 0, 0, 0, 0]) };
    expect(volumeJumpScale(night, noon)).toEqual([1, 1, 1]);
    expect(volumeJumpScale({ sky: new Float32Array(12), sun: new Float32Array(7) }, noon)).toEqual([1, 1, 1]);
  });

  it('a sky darkening in followed steps is scaled in once it reaches a tenth; a jump at once; a brightening never', () => {
    const w = new VolumeSunSkyWatch();
    const sun = Float32Array.from([0, 1, 0, 0, 0, 0, 0]);
    const at = (l: number): { sky: Float32Array; sun: Float32Array } => ({ sky: uniformSky(l), sun });
    expect(w.scale(false, false, at(1))).toBeNull();
    // 3 % a step: the fourth step's 0.885 is scaled in, as one pass of the darkening since.
    const got: (number | null)[] = [];
    for (let k = 1; k <= 6; k++) got.push(w.scale(false, true, at(0.97 ** k))?.[0] ?? null);
    expect(got.slice(0, 3)).toEqual([null, null, null]);
    expect(got[3]).toBeCloseTo(0.97 ** 4, 6);
    expect(got[4]).toBeNull();
    expect(w.scale(true, false, at(0.5))![0]).toBeCloseTo(0.5 / 0.97 ** 4, 6);
    expect(w.scale(true, false, at(2))).toBeNull();
    expect(w.scale(false, true, at(1.9))).toBeNull();
  });

  it('a hole broken at the far end of a hall hardly moves the light at the near end, where starting it again did by a third', () => {
    // A hall 12 m long, open to the sky at its near end; the hole is a metre square in its far wall.
    const LENGTH = 24;
    const hall = (hole: boolean) => (x: number, y: number, z: number): boolean => {
      if (y < 0) return true;
      const inside = x < LENGTH && y < 5 && z >= 0 && z < 5;
      const broken = hole && x === LENGTH && y >= 1 && y < 3 && z >= 1 && z < 3;
      return x >= 0 && x <= LENGTH && y < 6 && z >= -1 && z <= 5 && !inside && !broken;
    };
    const world = (hole: boolean): VolumeLightWorld => ({ ...benchRoomWorld(1, 0), src: volumePredicateSource(hall(hole), [-2, -2, -2], [2, 2, 2]) });
    const model = (w: VolumeLightWorld): VolumeUpdateModel => new VolumeUpdateModel(w, [0, 0, 0], [LENGTH, 5, 5], { rays: RAYS, reach: 24, sunReach: 48, filter: true, seed: 3 });
    const whole = model(world(false));
    for (let i = 0; i < 48; i++) whole.step();
    // The bricks five from the hole's.
    const faces = surfaceFaces(whole, world(false)).filter(([x]) => x >= 4 && x < 8);
    const at = (m: VolumeUpdateModel): number[] => faces.map(([x, y, z, f]) => grey(m.held([x, y, z], f)));
    const was = at(whole);
    /** How far the light is from what it was, at most, over the first updates after the hole (of its mean). */
    const moved = (edit: (m: VolumeUpdateModel) => void): number => {
      const m = model(world(true));
      for (const [k, cell] of whole.cells) m.cells.get(k)!.faces = [...cell.faces];
      m.updates = whole.updates;
      m.variance = whole.variance;
      edit(m);
      return Math.max(
        ...[1, 2, 3, 4].map(() => {
          m.step();
          return mean(at(m).map((v, k) => Math.abs(v - was[k]!))) / mean(was);
        }),
      );
    };
    const kept = moved((m) => void (m.updates = Math.min(m.updates, volumeEditKeeps(volumeBoxSeen([1, 1, 1], 5), 128))));
    const started = moved((m) => m.restart());
    console.log(`[edit] moved ${kept.toFixed(3)} kept, ${started.toFixed(3)} started again`);
    expect(kept).toBeLessThan(0.15);
    expect(started).toBeGreaterThan(2 * kept);
  });
});
