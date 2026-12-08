/**
 * Test-only: fog's presence field on the CPU — the pass of `fog-presence.ts`
 * run with numbers over the same steps (`presenceCarveSteps`,
 * `presenceDriftSteps`, `presenceStepSteps`, `presenceBandReads`,
 * `presenceThinSteps`) and the same window (`CameraWindow`), with float32
 * state and the sampler's bilinear filter. Its press an
 * {@link InteractionFieldReference}; the regrow rate of the gas at a point a
 * function (the density window's slot and its material's time on the GPU).
 * NOT part of the public surface — imported only by tests.
 */
import { CPU_SCALAR_OPS } from '@thirdlight/shared';

import { CameraWindow } from './camera-window';
import { FOG_WAKE_DRAG, FOG_WAKE_WIND_SHARE, presenceBandReads, presenceCarveSteps, presenceDriftSteps, presenceStepSteps, presenceThinSteps } from './fog-presence';
import { INTERACTION_CELL_M, INTERACTION_TEXELS } from './interaction-field';
import type { InteractionFieldReference } from './interaction-field-reference';

const O = CPU_SCALAR_OPS;

export class FogPresenceReference {
  readonly window = new CameraWindow({ texels: INTERACTION_TEXELS, cellM: INTERACTION_CELL_M });
  /** Cleared, ×feet, ×top, ×rate, a texel each (row by row; heights relative to `base`). */
  s = new Float32Array(INTERACTION_TEXELS * INTERACTION_TEXELS * 4);
  base: number | null = null;

  /**
   * One pass round the eye (`dt` seconds): the press of `press` (stepped already this frame), the global wind (m/s,
   * x and z), and `rateAt(x, y, z)` the regrow rate (1/s; 0 none) of the gas at a world point.
   */
  step(press: InteractionFieldReference, eye: readonly [number, number, number], dt: number, wind: readonly [number, number], rateAt: (x: number, y: number, z: number) => number): void {
    const T = INTERACTION_TEXELS;
    this.window.follow(eye[0], eye[2]);
    const moved = this.window.moved;
    const base = Math.round(eye[1]);
    const shift = this.base === null ? 0 : this.base - base;
    this.base = base;
    const shiftIn = (press.base ?? base) - base;
    const next = new Float32Array(T * T * 4);
    for (let j = 0; j < T; j++) {
      for (let i = 0; i < T; i++) {
        const [px, pz] = this.window.texelCentre(i, j);
        const [pu, pv] = press.window.uvAt(px, pz);
        const pressIn = press.base !== null && Math.min(pu, pv, 1 - pu, 1 - pv) * INTERACTION_TEXELS > 1;
        const a = (c: number): number => (pressIn ? press.sample('a', c, pu, pv) : 0);
        const [vxM, vzM, pressed] = [a(0), a(1), a(2)];
        const foot = a(3) + shiftIn;
        const top = (pressIn ? press.sample('b', 0, pu, pv) : 0) + shiftIn;
        const sx = presenceDriftSteps(O, i + moved[0] + 0.5, vxM * FOG_WAKE_DRAG + wind[0] * FOG_WAKE_WIND_SHARE, dt);
        const sz = presenceDriftSteps(O, j + moved[1] + 0.5, vzM * FOG_WAKE_DRAG + wind[1] * FOG_WAKE_WIND_SHARE, dt);
        const inside = sx >= 0 && sz >= 0 && sx <= T && sz <= T;
        const held = inside ? this.sampleTexel(sx, sz) : [0, 0, 0, 0];
        let rate = 0;
        if (presenceCarveSteps(O, pressed, vxM, vzM) > 0) for (const at of presenceBandReads(O, foot, top)) rate = Math.max(rate, rateAt(px, at + base, pz));
        const amount = presenceCarveSteps(O, pressed, vxM, vzM);
        const n = presenceStepSteps(O, { c: held[0]!, cf: held[1]!, ct: held[2]!, cr: held[3]! }, shift, { amount, foot, top, rate }, dt);
        next.set([n.c, n.cf, n.ct, n.cr], (j * T + i) * 4);
      }
    }
    this.s = next;
  }

  /** The state at texel coordinates (sx, sz) (texels, centres at .5) filtered as the GPU's linear sampler reads it, clamped to the edge. */
  sampleTexel(sx: number, sz: number): number[] {
    const T = INTERACTION_TEXELS;
    const x = sx - 0.5;
    const y = sz - 0.5;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const at = (i: number, j: number, c: number): number => this.s[(Math.min(T - 1, Math.max(0, j)) * T + Math.min(T - 1, Math.max(0, i))) * 4 + c]!;
    return [0, 1, 2, 3].map((c) => (at(x0, y0, c) * (1 - fx) + at(x0 + 1, y0, c) * fx) * (1 - fy) + (at(x0, y0 + 1, c) * (1 - fx) + at(x0 + 1, y0 + 1, c) * fx) * fy);
  }

  /** The share cleared (filtered) at a world ground point (0 off the field). */
  clearedAt(x: number, z: number): number {
    return this.readAt(x, z)?.[0] ?? 0;
  }

  /** How much the field thins interactive fog at a world point, as the march reads it (0 off the field). */
  thinAt(x: number, y: number, z: number): number {
    const s = this.readAt(x, z);
    if (s === null || this.base === null) return 0;
    return presenceThinSteps(O, { c: s[0]!, cf: s[1]!, ct: s[2]! }, y - this.base);
  }

  /** The sum of the share cleared over every texel (how much is cleared). */
  total(): number {
    let t = 0;
    for (let k = 0; k < this.s.length; k += 4) t += this.s[k]!;
    return t;
  }

  /** The cleared share's centre (world x, z), weighed by it (null: nothing cleared). */
  centroid(): [number, number] | null {
    const T = INTERACTION_TEXELS;
    let w = 0;
    let x = 0;
    let z = 0;
    for (let j = 0; j < T; j++)
      for (let i = 0; i < T; i++) {
        const c = this.s[(j * T + i) * 4]!;
        if (c <= 0) continue;
        const [px, pz] = this.window.texelCentre(i, j);
        w += c;
        x += c * px;
        z += c * pz;
      }
    return w > 0 ? [x / w, z / w] : null;
  }

  private readAt(x: number, z: number): number[] | null {
    if (Number.isNaN(this.window.originX)) return null;
    const [u, v] = this.window.uvAt(x, z);
    if (Math.min(u, v, 1 - u, 1 - v) * INTERACTION_TEXELS <= 1) return null;
    return this.sampleTexel(u * INTERACTION_TEXELS, v * INTERACTION_TEXELS);
  }
}
