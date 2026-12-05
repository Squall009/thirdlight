/**
 * The light volume read's flat stand-in under a roof whatever the bricks' state (the read's twin: the sun field's cover
 * `SunField.coveredAt`, the same rule as the shader's, and `volumeStandInShare`), on a real sun field (no GPU): a house
 * 8 × 8 m with a 3 m roof in a street. A jump into the house holds the near window (the camera moved past the
 * streamer's level-0 speed) and the house's chunk column has not arrived; before the room's bricks are lit (the read's
 * weight 0) its floor takes the indoor share, not the street's ambient, through the hold, the let-go and until the
 * column arrives, and then by the near window's own columns. Outdoors nothing changes: with the eye in the street a
 * point the near window does not know reads as open sky.
 *
 * And the read's coarse levels in a room whose level-0 bricks are not lit yet (the bench room, its coarse cells lit as
 * the street: their rays crossed a world whose walls had not arrived): a surface under the roof inside the level-0
 * window reads no more than the stand-in, never the street's light.
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { CPU_SCALAR_OPS } from '@thirdlight/shared';
import { SkyColumns, sunCovered } from '@thirdlight/voxel';

import { VOLUME_LEVELS, volumeCellM, volumeReadLevels, volumeSurfaceAmbient, volumeStandInShare } from './voxel-light-volume-layout';
import { benchRoomSolid } from './voxel-light-volume-room-fixture';
import { SunField, type SunFieldRenderer } from './voxel-sun-field';

const EDGE = 32;
const VOXEL_M = 0.5;
const DIR = new THREE.Vector3(0.3, -1, 0.2).normalize();
const INDOOR = 0.2;
const REACH = 48;

/** The house: x, z 0 … 8 m (cells 0 … 15), its roof's top 3 m (cell 6); the street's ground top 0. */
const inHouse = (i: number, j: number): boolean => i >= 0 && i < 16 && j >= 0 && j < 16;

/** Sky heights of chunk columns −8 … 8, the house's column (0, 0) only when `house`. */
function skies(house: boolean): SkyColumns {
  const s = new SkyColumns(EDGE);
  const wires = [];
  for (let cx = -8; cx <= 8; cx++) for (let cz = -8; cz <= 8; cz++) {
    if (cx === 0 && cz === 0 && !house) continue;
    const h = new Int16Array(EDGE * EDGE);
    for (let x = 0; x < EDGE; x++) for (let z = 0; z < EDGE; z++) h[x * EDGE + z] = inHouse(cx * EDGE + x, cz * EDGE + z) ? 6 : 0;
    wires.push({ cx, cz, heights: h });
  }
  s.apply(wires);
  return s;
}

const renderer: SunFieldRenderer = { compute: () => undefined, copyTextureToTexture: () => undefined } as unknown as SunFieldRenderer;

function settle(f: SunField): void {
  for (let n = 0; (f.near.waiting > 0 || f.far.window.waiting > 0) && n < 10_000; n++) f.frame(() => true, renderer);
}

/** The far window's 4 m columns as the far field's nodes give them: the house's roof, the street's ground. */
function farTops(f: SunField): void {
  for (let i = -20; i < 20; i++) for (let j = -20; j < 20; j++) f.far.window.raise(i, j, i >= 0 && i < 2 && j >= 0 && j < 2 ? 3 : 0);
}

describe('the read\'s flat stand-in under a roof', () => {
  it('a jump into a room reads the indoor share before its bricks are lit, held, let go and until its column arrives', () => {
    let sky = skies(false);
    const f = new SunField(EDGE, VOXEL_M, () => [sky]);
    f.setSteps(12);
    let t = 0;
    // In the street, far from the house, everything composed.
    f.follow(120, 120, DIR, 100, t);
    settle(f);
    farTops(f);
    const floor = [3, 0, 3];
    const up = [0, 1, 0];
    const eyeIn = [4, 1.6, 4];
    const eyeOut = [20, 1.6, 20];
    // The read with no brick lit (weight 0) keeps the flat term at this share.
    const share = (p: readonly number[], n: readonly number[], eye: readonly number[], reach = REACH): number => volumeStandInShare(CPU_SCALAR_OPS, f.coveredAt(p, n, eye, reach), INDOOR);
    // The jump: one frame 160 m on, past the level-0 speed: the near window is held and reads as none.
    t += 1000 / 30;
    f.follow(4, 4, DIR, 100, t);
    settle(f);
    farTops(f);
    expect(f.held).toBe(true);
    expect((f.nearRect.value as THREE.Vector4).w).toBe(0);
    expect(share(floor, up, eyeIn)).toBeCloseTo(INDOOR, 12);
    // By the near window alone (as before) the floor read as open sky: the street's ambient.
    expect(sunCovered(CPU_SCALAR_OPS, 1, f.near.topAt(3, 3))).toBe(0);
    // Let go after the stop time; the tiles composed, the house's column not arrived: still the indoor share.
    for (let k = 0; k < 10; k++) {
      t += 1000 / 30;
      f.follow(4, 4, DIR, 100, t);
    }
    expect(f.held).toBe(false);
    settle(f);
    expect((f.nearRect.value as THREE.Vector4).w).toBe(1);
    expect(share(floor, up, eyeIn)).toBeCloseTo(INDOOR, 12);
    // Outdoors the far window is not read: with the eye in the street, the house's unknown floor is open sky, a street
    // point too; and with the eye inside, a point past the reach is not read from it.
    expect(share(floor, up, eyeOut)).toBe(1);
    expect(share([30, 0, 30], up, eyeIn)).toBe(1);
    expect(share(floor, up, eyeIn, 0.5)).toBe(1);
    // The column arrives: the near window's own columns decide (the floor covered, the outer wall's face not).
    sky = skies(true);
    f.skyChanged([{ cx: 0, cz: 0 }]);
    settle(f);
    expect(f.near.topAt(3, 3)).toBe(3);
    expect(share(floor, up, eyeOut)).toBeCloseTo(INDOOR, 12);
    expect(share([8, 1, 4], [1, 0, 0], eyeIn)).toBe(1);
    expect(share([7.9, 1, 4], [-1, 0, 0], eyeIn)).toBeCloseTo(INDOOR, 12);
  });
});

describe('the coarse levels standing in for level 0 under a roof', () => {
  const street = [0.9, 1, 1.1];
  const sum = street[0]! + street[1]! + street[2]!;
  /** A coarse cell holds light where none of its level-0 cells is solid (the bench room's coarse cells inside it). */
  const coarseOpen = (l: number, c: readonly number[]): boolean => {
    const n = 1 << l;
    for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) for (let z = 0; z < n; z++) if (benchRoomSolid(c[0]! * n + x, c[1]! * n + y, c[2]! * n + z)) return false;
    return true;
  };
  /** Level 0 as `level0` gives it; every coarse level's open cells holding the street's light on all six faces. */
  const faces = (level0: (x: number, y: number, z: number) => readonly (readonly number[])[] | null | undefined) => (level: number, x: number, y: number, z: number): readonly (readonly number[])[] | null | undefined => {
    if (level === 0) return level0(x, y, z);
    return coarseOpen(level, [x, y, z]) ? Array.from({ length: 6 }, () => street) : null;
  };
  // The room's surfaces: its floor, its back wall's inner face, its ceiling (metres; the room is x 0 … 4, y 0 … 2.5, z 0 … 5).
  const points: Array<[number[], number[]]> = [[[1.3, 0, 2.2], [0, 1, 0]], [[3.1, 0, 4.4], [0, 1, 0]], [[2.2, 1.2, 5], [0, 0, -1]], [[2.6, 2.5, 1.7], [0, -1, 0]], [[4, 1.1, 3.3], [-1, 0, 0]]];
  const ambient = (p: number[], n: number[], level0: Parameters<typeof faces>[0], covered: number, on: number, capped = true): [number, number, number] => {
    const k = volumeStandInShare(CPU_SCALAR_OPS, covered, INDOOR);
    const read = volumeReadLevels(p, n, faces(level0), CPU_SCALAR_OPS, false, n, capped ? { limit: sum * k, on: covered * on } : null);
    return volumeSurfaceAmbient(read, street, covered, INDOOR, CPU_SCALAR_OPS);
  };
  const total = (c: readonly number[]): number => c[0]! + c[1]! + c[2]!;

  it('a room whose level-0 bricks are not lit reads at most the stand-in, never the street; outdoors, past the window and once lit nothing changes', () => {
    expect(VOLUME_LEVELS).toBeGreaterThan(1);
    expect(volumeCellM(2)).toBe(2);
    for (const [p, n] of points) {
      // Level 0 not in the index yet (its bricks waiting) or kept and not lit: the coarse levels are what is read.
      for (const level0 of [() => undefined, () => null]) {
        const before = ambient(p, n, level0, 1, 1, false);
        // Without the cap the room read the street's light (as bright as outdoors).
        expect(total(before)).toBeGreaterThan(0.9 * sum);
        const after = ambient(p, n, level0, 1, 1);
        expect(total(after)).toBeLessThanOrEqual(INDOOR * sum * (1 + 1e-9));
        // The colour is kept (scaled, not clipped per channel).
        expect(after[2]! / after[0]!).toBeCloseTo(street[2]! / street[0]!, 6);
        // Outdoors (no cover) and past the level-0 window the coarse light stays.
        expect(ambient(p, n, level0, 0, 1)).toEqual(ambient(p, n, level0, 0, 1, false));
        expect(ambient(p, n, level0, 1, 0)).toEqual(before);
      }
      // Level 0 lit (dark, as the settled room): its light alone, capped or not.
      const dark = (): number[][] => Array.from({ length: 6 }, () => [0.01, 0.01, 0.01]);
      expect(ambient(p, n, dark, 1, 1)).toEqual(ambient(p, n, dark, 1, 1, false));
      expect(total(ambient(p, n, dark, 1, 1))).toBeCloseTo(0.03, 9);
    }
    // A coarse level darker than the stand-in is kept as it is (only ever darker).
    const dim = volumeReadLevels([1.3, 0, 2.2], [0, 1, 0], (l, x, y, z) => (l === 0 ? undefined : coarseOpen(l, [x, y, z]) ? Array.from({ length: 6 }, () => [0.01, 0.02, 0.03]) : null), CPU_SCALAR_OPS, false, [0, 1, 0], { limit: INDOOR * sum, on: 1 });
    expect(dim.light[2]).toBeCloseTo(0.03, 9);
  });
});
