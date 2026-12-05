/**
 * The light volume read's flat stand-in under a roof whatever the bricks' state (the read's twin: the sun field's cover
 * `SunField.coveredAt`, the same rule as the shader's, and `volumeStandInShare`), on a real sun field (no GPU): a house
 * 8 × 8 m with a 3 m roof in a street. A jump into the house holds the near window (the camera moved past the
 * streamer's level-0 speed) and the house's chunk column has not arrived; before the room's bricks are lit (the read's
 * weight 0) its floor takes the indoor share, not the street's ambient, through the hold, the let-go and until the
 * column arrives, and then by the near window's own columns. Outdoors nothing changes: with the eye in the street a
 * point the near window does not know reads as open sky.
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { CPU_SCALAR_OPS } from '@thirdlight/shared';
import { SkyColumns, sunCovered } from '@thirdlight/voxel';

import { volumeStandInShare } from './voxel-light-volume-layout';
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
