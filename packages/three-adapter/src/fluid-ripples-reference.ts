/**
 * Test-only: the ripple field on the CPU in plain arithmetic, written out
 * apart from the steps the pass is built of (`fluid-ripples.ts`), so a test
 * comparing the two compares two writings of one formula: per texel
 * h' = ((2h − h₋ + C·(hₗ + hᵣ + h_d + h_u − 4h))·keep − push)·clamp(edge / 8, 0, 1),
 * the push a press's pressed amount × min(speed / full speed, 1) × the push
 * rate × dt plus each splash's ring depth × (1 − q²)² over its band. Its
 * window is a {@link CameraWindow} of the field's size, moved as the pass
 * moves it; its input an {@link InteractionFieldReference}. NOT part of the
 * public surface: imported only by tests.
 */
import { DEFAULT_LIGHTING_TIER, LIGHTING_TIER_SETTINGS } from '@thirdlight/project-model';

import { CameraWindow } from './camera-window';
import {
  RIPPLE_CELL_M,
  RIPPLE_DAMPING_PER_S,
  RIPPLE_EDGE_TEXELS,
  RIPPLE_FULL_SPEED_MS,
  RIPPLE_MAX_DT_S,
  RIPPLE_PUSH_MS,
  RIPPLE_RING_DEPTH_M,
  RIPPLE_RING_RADIUS_M,
  RIPPLE_RING_WIDTH_M,
  RIPPLE_SPEED_MS,
  type RippleRing,
} from './fluid-ripples';
import { INTERACTION_TEXELS, PRESSED_EPSILON } from './interaction-field';
import type { InteractionFieldReference } from './interaction-field-reference';

export class RippleFieldReference {
  readonly window: CameraWindow;
  /** Height now and a step ago, a texel each (row by row). */
  h: Float64Array;
  prev: Float64Array;

  constructor(readonly texels = LIGHTING_TIER_SETTINGS[DEFAULT_LIGHTING_TIER].fluid.rippleTexels) {
    this.window = new CameraWindow({ texels, cellM: RIPPLE_CELL_M });
    this.h = new Float64Array(texels * texels);
    this.prev = new Float64Array(texels * texels);
  }

  /** The height a texel (i, j) held before the window moved by `moved` (0 outside). */
  heldAt(i: number, j: number, moved: readonly [number, number]): [number, number] {
    const T = this.texels;
    const si = i + moved[0];
    const sj = j + moved[1];
    if (si < 0 || sj < 0 || si >= T || sj >= T) return [0, 0];
    return [this.h[sj * T + si]!, this.prev[sj * T + si]!];
  }

  /** What presses texel (i, j) down this step (metres): the press under its centre and the rings. */
  pushAt(i: number, j: number, press: InteractionFieldReference | null, rings: readonly RippleRing[], dt: number): number {
    const [px, pz] = this.window.texelCentre(i, j);
    let push = 0;
    if (press !== null && press.base !== null) {
      const [u, v] = press.window.uvAt(px, pz);
      const edge = Math.min(u, v, 1 - u, 1 - v) * INTERACTION_TEXELS;
      if (edge > 1) {
        const pressed = press.sample('a', 2, u, v);
        const vx = press.sample('a', 0, u, v);
        const vz = press.sample('a', 1, u, v);
        if (pressed >= PRESSED_EPSILON) push += pressed * Math.min(Math.hypot(vx, vz) / RIPPLE_FULL_SPEED_MS, 1) * RIPPLE_PUSH_MS * dt;
      }
    }
    for (const r of rings) {
      const d = Math.hypot(px - r.x, pz - r.z);
      const q = Math.min(Math.abs(d - RIPPLE_RING_RADIUS_M) / RIPPLE_RING_WIDTH_M, 1);
      push += RIPPLE_RING_DEPTH_M * r.strength * (1 - q * q) ** 2;
    }
    return push;
  }

  /** One step of `dtRaw` seconds round the eye (x, z), with the presses of `press` and the splashes `rings`. */
  step(eye: readonly [number, number], dtRaw: number, press: InteractionFieldReference | null, rings: readonly RippleRing[] = []): void {
    const T = this.texels;
    this.window.follow(eye[0], eye[1]);
    const moved: [number, number] = [this.window.moved[0], this.window.moved[1]];
    const dt = Math.min(Math.max(dtRaw, 0), RIPPLE_MAX_DT_S);
    const courant = ((RIPPLE_SPEED_MS * dt) / RIPPLE_CELL_M) ** 2;
    const keep = Math.exp(-RIPPLE_DAMPING_PER_S * dt);
    const h = new Float64Array(T * T);
    const prev = new Float64Array(T * T);
    for (let j = 0; j < T; j++)
      for (let i = 0; i < T; i++) {
        const [hc, hp] = this.heldAt(i, j, moved);
        const lap = this.heldAt(i - 1, j, moved)[0] + this.heldAt(i + 1, j, moved)[0] + this.heldAt(i, j - 1, moved)[0] + this.heldAt(i, j + 1, moved)[0] - 4 * hc;
        const edge = Math.min(i + 0.5, j + 0.5, T - i - 0.5, T - j - 0.5);
        const sponge = Math.min(Math.max(edge / RIPPLE_EDGE_TEXELS, 0), 1);
        h[j * T + i] = ((2 * hc - hp + courant * lap) * keep - this.pushAt(i, j, press, rings, dt)) * sponge;
        prev[j * T + i] = hc;
      }
    this.h = h;
    this.prev = prev;
  }

  /** The height at a world point's texel (0 outside the window). */
  heightAt(x: number, z: number): number {
    const t = this.window.texelAt(x, z);
    return t === null ? 0 : this.h[t[1] * this.texels + t[0]]!;
  }

  /** The sum of squared heights (how much rippling there is). */
  energy(): number {
    let e = 0;
    for (const v of this.h) e += v * v;
    return e;
  }
}
