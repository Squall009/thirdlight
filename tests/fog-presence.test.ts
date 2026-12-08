/**
 * Fog's presence field's step against its CPU reference: the TSL a texel of
 * the pass is built of (three-adapter `presenceTexelNode`: the carve and the
 * step) evaluated on the CPU node by node, the way the GPU runs its WGSL,
 * against the reference's step (`fog-presence-reference.ts`) on a field a
 * walker crossed. No WebGPU device runs in Node: the pass's WGSL is compiled
 * (fog-presence.test.ts there), not run. Then what the field does, on the
 * reference over a real interaction field reference: a moving walker leaves
 * a pocket that closes over the gas's regrow time; one standing still makes
 * none; one on another storey leaves the fog under it as it was; a gas that
 * is not interactive is never cleared, nor thinned by the march; a pocket
 * drifts downstream with the wind.
 */
import * as TSLTyped from 'three/tsl';
import { describe, expect, it } from 'vitest';

import type { N } from '../packages/three-adapter/src/effects-tsl';
import { CPU_FOG_OPS, fogMarchReference, type FogSlotLook, type FogWindowBytes } from '../packages/three-adapter/src/fog-march';
import { FOG_WAKE_DRAG, FOG_WAKE_WIND_SHARE, presenceBandReads, presenceCarveSteps, presenceDriftSteps, presenceTexelNode } from '../packages/three-adapter/src/fog-presence';
import { FogPresenceReference } from '../packages/three-adapter/src/fog-presence-reference';
import { INTERACTION_TEXELS, STAMP_FLOATS, type InteractionStamps } from '../packages/three-adapter/src/interaction-field';
import { InteractionFieldReference } from '../packages/three-adapter/src/interaction-field-reference';
import { evaluate } from './support/tsl-cpu';

const TSL: N = TSLTyped;
const DT = 1 / 30;
const EYE: [number, number, number] = [0, 1.7, 0];
/** The bench mist's regrow time here (s) and the fog's top (metres): interactive gas from the ground to 3 m. */
const REGROW_S = 2;
const FOG_TOP_M = 3;
const fogRate = (_x: number, y: number): number => (y >= 0 && y < FOG_TOP_M ? 1 / REGROW_S : 0);
const NONE: InteractionStamps = { packed: new Float32Array(STAMP_FLOATS), count: 0, longestRecovery: 0 };

/** A walker's stamp swept from (fx, 0.2) to (x, 0.2) at (vx, 0): radius 0.4 m, feet at `foot`, 1.8 m tall, recovery 1 s. */
function walker(x: number, fx: number, vx: number, foot = 0): InteractionStamps {
  const packed = new Float32Array(STAMP_FLOATS);
  packed.set([fx, 0.2, x, 0.2, foot, foot + 1.8, 0.4, 1, vx, 0, 1, 0]);
  return { packed, count: 1, longestRecovery: 1 };
}

/** A walker crossing east at 1.5 m/s from x −1 for `frames` frames; returns the press and the field. */
function walk(frames: number, rateAt = fogRate, foot = 0, speed = 1.5): { press: InteractionFieldReference; field: FogPresenceReference; x: number } {
  const press = new InteractionFieldReference();
  const field = new FogPresenceReference();
  let x = -1;
  for (let k = 0; k < frames; k++) {
    const nx = x + speed * DT;
    press.step(walker(nx, x, speed, foot), EYE, DT);
    field.step(press, EYE, DT, [0, 0], rateAt);
    x = nx;
  }
  return { press, field, x };
}

/** `seconds` more with nothing pressing, in steps of `dt`. */
function rest(press: InteractionFieldReference, field: FogPresenceReference, seconds: number, dt = 0.1, wind: [number, number] = [0, 0], rateAt = fogRate): void {
  for (let t = 0; t < seconds - 1e-9; t += dt) {
    press.step(NONE, EYE, dt);
    field.step(press, EYE, dt, wind, rateAt);
  }
}

describe("fog's presence field's step", () => {
  it("equals its CPU reference: the pass's TSL, run on the CPU in doubles and in 32 bits, on a field a walker crossed", () => {
    const { press, field, x } = walk(30);
    const before = new FogPresenceReference();
    before.s = field.s.slice();
    before.base = field.base;
    before.window.follow(EYE[0], EYE[2]);
    // One more step, the walker still moving.
    const nx = x + 1.5 * DT;
    press.step(walker(nx, x, 1.5), EYE, DT);
    field.step(press, EYE, DT, [0, 0], fogRate);
    const T = INTERACTION_TEXELS;
    const picks: [number, number][] = [];
    for (const wx of [nx, nx - 0.2, nx - 0.6, x - 0.9, 0.3, 3]) {
      const t = field.window.texelAt(wx, 0.2)!;
      for (const [di, dj] of [[0, 0], [1, 1], [-1, 2], [0, -2]] as const) picks.push([t[0] + di, t[1] + dj]);
    }
    let worst32 = 0;
    let cleared = 0;
    const u = (v: number): N => TSL.uniform(v);
    for (const [i, j] of picks) {
      // What the pass reads at the texel: the press at its centre, upstream of it, the rate up the band.
      const [px, pz] = field.window.texelCentre(i, j);
      const [pu, pv] = press.window.uvAt(px, pz);
      const a = (c: number): number => press.sample('a', c, pu, pv);
      const foot = a(3);
      const top = press.sample('b', 0, pu, pv);
      const sx = presenceDriftSteps(CPU_FOG_OPS, i + 0.5, a(0) * FOG_WAKE_DRAG, DT);
      const sz = presenceDriftSteps(CPU_FOG_OPS, j + 0.5, a(1) * FOG_WAKE_DRAG, DT);
      const held = before.sampleTexel(sx, sz);
      let rate = 0;
      if (presenceCarveSteps(CPU_FOG_OPS, a(2), a(0), a(1)) > 0) for (const at of presenceBandReads(CPU_FOG_OPS, foot, top)) rate = Math.max(rate, fogRate(px, at + field.base!));
      const node = presenceTexelNode({ c: u(held[0]!), cf: u(held[1]!), ct: u(held[2]!), cr: u(held[3]!) }, u(0), { x: u(a(0)), y: u(a(1)), z: u(a(2)), w: u(foot) }, u(top), u(rate), u(DT));
      const ref = Array.from(field.s.subarray((j * T + i) * 4, (j * T + i) * 4 + 4));
      if (ref[0]! > 0.01) cleared += 1;
      for (const [k, part] of (['c', 'cf', 'ct', 'cr'] as const).entries()) {
        const f64 = evaluate(node[part], (v) => v) as number;
        // The reference keeps its state in 32 bits.
        expect(Math.abs(f64 - ref[k]!), `texel ${i},${j} ${part}`).toBeLessThanOrEqual(1e-6 + 1e-6 * Math.abs(ref[k]!));
        worst32 = Math.max(worst32, Math.abs((evaluate(node[part], Math.fround) as number) - ref[k]!));
      }
    }
    // The checked texels hold a pocket (the comparison is not of zeros), and 32 bits agree within a millionth or so.
    expect(cleared).toBeGreaterThan(8);
    expect(worst32).toBeLessThan(1e-5);
  });
});

describe('the pocket the reference makes', () => {
  it('a walker moving through interactive fog leaves a pocket behind it that closes over the gas\'s regrow time', () => {
    const { press, field, x } = walk(40);
    // Behind the walker its path is cleared from its feet to its top (filling back since it passed; a read between
    // texel rows a little under the path's line), nothing beside its path or ahead.
    const behind = x - 0.4;
    const c0 = field.clearedAt(behind, 0.2);
    expect(c0).toBeGreaterThan(0.6);
    expect(field.thinAt(behind, 1, 0.2)).toBeCloseTo(c0, 3);
    expect(field.clearedAt(behind, 2)).toBe(0);
    expect(field.clearedAt(x + 1.5, 0.2)).toBe(0);
    // Above its top the thinning fades out within half a metre.
    expect(field.thinAt(behind, 1.8 + 0.6, 0.2)).toBe(0);
    // It fills back linearly over the regrow time: half of it gone after half the time (within a tenth: the walker's
    // drag carries the pocket on a little while its press stands up), nothing left just past it.
    rest(press, field, REGROW_S / 2);
    expect(Math.abs(field.clearedAt(behind, 0.2) - (c0 - 0.5))).toBeLessThan(0.1);
    rest(press, field, REGROW_S / 2 + 0.2);
    expect(field.total()).toBe(0);
  });

  it('a walker standing still makes none', () => {
    const press = new InteractionFieldReference();
    const field = new FogPresenceReference();
    for (let k = 0; k < 40; k++) {
      press.step(walker(0, 0, 0), EYE, DT);
      field.step(press, EYE, DT, [0, 0], fogRate);
    }
    expect(field.total()).toBe(0);
  });

  it('a walker on another storey leaves the fog under it as it was: a bank under a bridge is not cleared, nor thinned where both storeys hold fog', () => {
    // Fog on the ground only, the walker on a bridge 5 m up: nothing is cleared.
    expect(walk(40, fogRate, 5).field.total()).toBe(0);
    // Fog on both storeys: the bridge's band is cleared; the bank 4 m under it is not thinned.
    const both = walk(40, () => 1 / REGROW_S, 5);
    const behind = both.x - 0.6;
    expect(both.field.clearedAt(behind, 0.2)).toBeGreaterThan(0.5);
    expect(both.field.thinAt(behind, 6, 0.2)).toBeCloseTo(both.field.clearedAt(behind, 0.2), 3);
    expect(both.field.thinAt(behind, 1, 0.2)).toBe(0);
    expect(both.field.thinAt(behind, 4.4, 0.2)).toBe(0);
  });

  it('a gas that is not interactive is never cleared, and the march thins only an interactive gas', () => {
    expect(walk(40, () => 0).field.total()).toBe(0);
    // The march over a slab of mist 2 m deep, with the field cleared everywhere: an interactive look let through, the plain one as without it.
    const size = [8, 8, 8] as const;
    const data = new Uint8Array(8 * 8 * 8 * 2);
    for (let z = 0; z < 8; z++) for (let y = 0; y < 4; y++) for (let xx = 0; xx < 8; xx++) data.set([255, 1], 2 * (xx + 8 * (y + 8 * z)));
    const win: FogWindowBytes = { size, texelM: 0.5, boxMin: [0, 0, 0], phase: [0, 0, 0], data };
    const look: FogSlotLook = { colour: [0.8, 0.85, 0.9], perMetre: 1, lit: 1, glow: 0, noiseMetres: 0, regrowSeconds: 0 };
    const down = (l: FogSlotLook, thin?: (p: readonly number[]) => number): number =>
      fogMarchReference(win, new Map([[1, l]]), { eye: [2, 3.8, 2], dir: [0, -1, 0], sceneM: 3.6, steps: 64, jitter: 0.5, sunSamples: 0, sun: [1, 1, 1], ambient: [0.3, 0.3, 0.3], ...(thin !== undefined ? { thin } : {}) }).through;
    expect(down(look, () => 1)).toBe(down(look));
    expect(down(look)).toBeLessThan(0.3);
    expect(down({ ...look, regrowSeconds: 4 }, () => 1)).toBe(1);
    expect(down({ ...look, regrowSeconds: 4 }, () => 0.5)).toBeCloseTo(Math.sqrt(down(look)), 2);
  });

  it('a pocket drifts downstream with the wind, and stays where it is across the wind without', () => {
    // A slow regrow (8 s) so the pocket outlasts the walker's press, which stands up again in 1 s: then only the wind moves it.
    const slow = (_x: number, y: number): number => (y >= 0 && y < FOG_TOP_M ? 1 / 8 : 0);
    const calm = walk(30, slow);
    rest(calm.press, calm.field, 1.1, 0.1, [0, 0], slow);
    const at = calm.field.centroid()!;
    rest(calm.press, calm.field, 0.6, 0.1, [0, 0], slow);
    expect(Math.abs(calm.field.centroid()![1] - at[1])).toBeLessThan(0.03);
    // 10 m/s along +z for 0.6 s: the pocket drifts 10 × the wind's share × 0.6 m downstream.
    const windy = walk(30, slow);
    rest(windy.press, windy.field, 1.1, 0.1, [0, 0], slow);
    const from = windy.field.centroid()!;
    rest(windy.press, windy.field, 0.6, 0.1, [0, 10], slow);
    const shift = windy.field.centroid()![1] - from[1];
    expect(shift).toBeGreaterThan(10 * FOG_WAKE_WIND_SHARE * 0.6 * 0.8);
    expect(shift).toBeLessThan(10 * FOG_WAKE_WIND_SHARE * 0.6 * 1.2);
  });
});
