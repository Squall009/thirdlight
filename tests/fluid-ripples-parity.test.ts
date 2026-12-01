/**
 * The ripple field's step against its CPU reference: the TSL a texel of the
 * pass is built of (three-adapter `rippleTexelNode`, its push from
 * `moverPushSteps` and `ringSteps`) evaluated on the CPU node by node, the
 * way the GPU runs its WGSL, against the reference's step written out in
 * plain arithmetic (`fluid-ripples-reference.ts`), on a field a walker moved
 * through, a splash rang and the eye moved over. No WebGPU device runs in
 * Node: the pass's WGSL is compiled (fluid-ripples.test.ts), not run. Then
 * what the reference does: a ring runs out and dies, a moving walker ripples
 * and a standing one does not, the ripples stay where they are on the ground
 * as the window follows the eye.
 */
import { DEFAULT_LIGHTING_TIER, LIGHTING_TIER_SETTINGS } from '@thirdlight/project-model';
import * as TSLTyped from 'three/tsl';
import { describe, expect, it } from 'vitest';

import type { N } from '../packages/three-adapter/src/effects-tsl';
import { TSL_SCALAR_OPS } from '../packages/three-adapter/src/field-ops';
import type { CameraWindow } from '../packages/three-adapter/src/camera-window';
import { moverPushSteps, RIPPLE_CELL_M, RIPPLE_RING_DEPTH_M, RIPPLE_RING_RADIUS_M, RIPPLE_SPEED_MS, rippleConstants, rippleTexelNode, ringSteps, type RippleRing } from '../packages/three-adapter/src/fluid-ripples';
import { RippleFieldReference } from '../packages/three-adapter/src/fluid-ripples-reference';
import { INTERACTION_TEXELS, STAMP_FLOATS, type InteractionStamps } from '../packages/three-adapter/src/interaction-field';
import { InteractionFieldReference } from '../packages/three-adapter/src/interaction-field-reference';
import { evaluate } from './support/tsl-cpu';

const TSL: N = TSLTyped;
const DT = 1 / 60;
/** The reference's size: the default tier's field (the step is the same at every size). */
const TEXELS = LIGHTING_TIER_SETTINGS[DEFAULT_LIGHTING_TIER].fluid.rippleTexels;

/** A walker's stamp swept from (fx, fz) to (x, z) at velocity (vx, vz): radius 0.4 m, full strength, recovery 1 s. */
function walker(x: number, z: number, fx: number, fz: number, vx: number, vz: number): InteractionStamps {
  const packed = new Float32Array(STAMP_FLOATS);
  packed.set([fx, fz, x, z, 0, 1.8, 0.4, 1, vx, vz, 1, 0]);
  return { packed, count: 1, longestRecovery: 1 };
}

/** The pass's step at texel (i, j) as TSL nodes, its inputs uniforms holding what the reference held before the step. */
function texelNodes(f: RippleFieldReference, win: CameraWindow, i: number, j: number, moved: readonly [number, number], press: InteractionFieldReference, rings: readonly RippleRing[], dtRaw: number): N {
  const u = (v: number): N => TSL.uniform(v);
  const c = rippleConstants(dtRaw);
  const at = (di: number, dj: number): N => {
    const [h, prev] = f.heldAt(i + di, j + dj, moved);
    return { x: u(h), y: u(prev) };
  };
  // The texel's centre in the window as it stands after the move (where the pass reads the press and the rings).
  const [px, pz] = win.texelCentre(i, j);
  const [pu, pv] = press.window.uvAt(px, pz);
  const pressIn = Math.min(pu, pv, 1 - pu, 1 - pv) * INTERACTION_TEXELS > 1;
  const sample = (ch: number): number => (pressIn ? press.sample('a', ch, pu, pv) : 0);
  let push: N = moverPushSteps(TSL_SCALAR_OPS, u(sample(2)), u(sample(0)), u(sample(1)), u(c.dt));
  for (const r of rings) push = push.add(ringSteps(TSL_SCALAR_OPS, u(px), u(pz), u(r.x), u(r.z), u(RIPPLE_RING_DEPTH_M * r.strength)));
  const T = TEXELS;
  const edge = u(Math.min(i + 0.5, j + 0.5, T - i - 0.5, T - j - 0.5));
  return rippleTexelNode(at, push, edge, { courant: u(c.courant), keep: u(c.keep) });
}

describe('the ripple field\'s step', () => {
  it('equals its CPU reference: the pass\'s TSL, run on the CPU in doubles and in 32 bits, against the plain formula, on a field with a walker, a splash and a moved eye', () => {
    const press = new InteractionFieldReference();
    const f = new RippleFieldReference();
    // A walker crossing east at 1.5 m/s round the eye for a second, a splash at the start, the eye following it.
    let x = -1;
    for (let k = 0; k < 60; k++) {
      const nx = x + 1.5 * DT;
      press.step(walker(nx, 0.2, x, 0.2, 1.5, 0), [nx, 1.7, 0], DT);
      f.step([nx, 0], DT, press, k === 0 ? [{ x: 0.5, z: -1, strength: 0.8 }] : []);
      x = nx;
    }
    // The step checked: the eye moves two cells on (the state scrolls), a second splash rings, the walker still moving.
    const nx = x + 2 * RIPPLE_CELL_M;
    press.step(walker(nx, 0.2, x, 0.2, 1.5, 0), [nx, 1.7, 0], DT);
    const before = new RippleFieldReference();
    before.h = f.h.slice();
    before.prev = f.prev.slice();
    const rings: RippleRing[] = [{ x: nx - 1, z: 0.6, strength: 1 }];
    f.step([nx, 0], DT, press, rings);
    const moved: [number, number] = [f.window.moved[0], f.window.moved[1]];
    expect(moved).toEqual([2, 0]);
    // Texels under the walker, on both rings, in calm water, beside the edge and at it, and where the scroll brings in nothing.
    const T = TEXELS;
    const picks: [number, number][] = [];
    const near = (wx: number, wz: number): void => {
      const t = f.window.texelAt(wx, wz)!;
      for (const [di, dj] of [[0, 0], [1, 0], [-2, 1], [3, -3]] as const) picks.push([t[0] + di, t[1] + dj]);
    };
    near(nx, 0.2);
    near(nx - 0.3, 0.2);
    near(nx - 1 + RIPPLE_RING_RADIUS_M, 0.6);
    near(0.5 + 1.2, -1);
    picks.push([3, 128], [0, 40], [T - 1, 200], [T - 2, 7], [128, 128], [200, 31]);
    let worst32 = 0;
    let moving = 0;
    for (const [i, j] of picks) {
      const node = texelNodes(before, f.window, i, j, moved, press, rings, DT);
      const ref = f.h[j * T + i]!;
      if (Math.abs(ref) > 1e-6) moving += 1;
      const f64 = evaluate(node, (v) => v) as number;
      expect(Math.abs(f64 - ref), `texel ${i},${j}`).toBeLessThanOrEqual(1e-15 + 1e-12 * Math.abs(ref));
      const f32 = evaluate(node, Math.fround) as number;
      worst32 = Math.max(worst32, Math.abs(f32 - ref));
    }
    // The checked texels hold ripples (the comparison is not of zeros), and 32 bits stay within a hundredth of a millimetre.
    expect(moving).toBeGreaterThan(8);
    expect(worst32).toBeLessThan(1e-5);
    expect(worst32).toBeGreaterThan(0);
  });
});

describe('the ripples the reference makes', () => {
  it('runs a splash out as a ring at about the ripple speed, and lets it die', () => {
    const f = new RippleFieldReference();
    const ring = { x: 0.06, z: 0.06, strength: 1 };
    f.step([0, 0], DT, null, [ring]);
    // Where the ring runs out to: 2 m off it is calm at first, rippling after a second (1.5 m/s), still calm 4 m off.
    const out = (d: number): number => Math.abs(f.heightAt(ring.x + d, ring.z));
    expect(out(2)).toBeLessThan(1e-9);
    for (let k = 0; k < 60; k++) f.step([0, 0], DT, null);
    expect(out(2)).toBeGreaterThan(1e-4);
    expect(out(4)).toBeLessThan(1e-6);
    // The same both ways along x and z (a ring, not a line).
    const d = 1.5;
    const a = f.heightAt(ring.x + d, ring.z);
    expect(Math.abs(f.heightAt(ring.x - d, ring.z) - a)).toBeLessThan(0.1 * Math.abs(a) + 1e-6);
    expect(Math.abs(f.heightAt(ring.x, ring.z + d) - a)).toBeLessThan(0.1 * Math.abs(a) + 1e-6);
    const e1 = f.energy();
    for (let k = 0; k < 240; k++) f.step([0, 0], DT, null);
    expect(f.energy()).toBeLessThan(e1 * 0.01);
  });

  it('a walker moving through ripples the surface behind it; one standing still makes none', () => {
    const still = new InteractionFieldReference();
    const fs = new RippleFieldReference();
    for (let k = 0; k < 60; k++) {
      still.step(walker(0, 0, 0, 0, 0, 0), [0, 1.7, 0], DT);
      fs.step([0, 0], DT, still);
    }
    expect(fs.energy()).toBe(0);
    const moving = new InteractionFieldReference();
    const fm = new RippleFieldReference();
    let x = -1;
    for (let k = 0; k < 60; k++) {
      const nx = x + 1.5 * DT;
      moving.step(walker(nx, 0, x, 0, 1.5, 0), [0, 1.7, 0], DT);
      fm.step([0, 0], DT, moving);
      x = nx;
    }
    expect(fm.energy()).toBeGreaterThan(0);
    // Behind it (where it walked) the surface moves; well ahead of it, not yet.
    expect(Math.abs(fm.heightAt(-0.3, 0))).toBeGreaterThan(1e-4);
    expect(Math.abs(fm.heightAt(x + 3, 0))).toBeLessThan(1e-9);
  });

  it('keeps the ripples where they are on the ground as the window follows the eye', () => {
    const a = new RippleFieldReference();
    const b = new RippleFieldReference();
    const ring = [{ x: 1, z: 0.5, strength: 1 }];
    a.step([0, 0], DT, null, ring);
    b.step([0, 0], DT, null, ring);
    for (let k = 0; k < 30; k++) {
      a.step([0, 0], DT, null);
      // The other eye walks 3 m east, whole cells and between.
      b.step([(3 * (k + 1)) / 30, 0], DT, null);
    }
    expect(b.window.originX).not.toBe(a.window.originX);
    for (const [x, z] of [[1, 0.5], [2, 0.5], [1.4, 1.3], [0.2, -0.4]] as const) expect(b.heightAt(x, z)).toBeCloseTo(a.heightAt(x, z), 12);
    expect(Math.abs(a.heightAt(2, 0.5))).toBeGreaterThan(1e-5);
  });
});
