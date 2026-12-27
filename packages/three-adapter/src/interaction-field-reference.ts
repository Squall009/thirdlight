/**
 * Test-only: the interaction field on the CPU — the pass and the foliage
 * read of `interaction-field.ts` run with numbers over the same steps
 * (`stampSteps`, `leanSteps`, `decaySteps`, `plantPressSteps`,
 * `plantBendSteps`) and the same window (`CameraWindow`), with float32 state and the sampler's
 * bilinear filter (clamped to the edge). NOT part of the public surface —
 * imported only by .test.ts files.
 */
import { CameraWindow, scrolledSourceAt } from './camera-window';
import { CPU_SCALAR_OPS } from '@thirdlight/shared';
import { decaySteps, INTERACTION_CELL_M, INTERACTION_TEXELS, leanSteps, plantBendSteps, plantPressSteps, PRESSED_EPSILON, stampSteps, STAMP_FLOATS, type InteractionStamps, type PlantVertex } from './interaction-field';

export class InteractionFieldReference {
  readonly window: CameraWindow;
  /** A: velocity x, z, pressed, foot; B: top, rate, lean x, lean z (heights relative to `base`). */
  a: Float32Array;
  b: Float32Array;
  base: number | null = null;

  constructor(readonly texels = INTERACTION_TEXELS, readonly cellM = INTERACTION_CELL_M) {
    this.window = new CameraWindow({ texels, cellM });
    this.a = new Float32Array(texels * texels * 4);
    this.b = new Float32Array(texels * texels * 4);
  }

  /** One pass: scroll and decay, then the stamps (heights absolute). */
  step(stamps: InteractionStamps, eye: readonly [number, number, number], dt: number): void {
    const T = this.texels;
    this.window.follow(eye[0], eye[2]);
    const base = Math.round(eye[1]);
    const shift = this.base === null ? 0 : this.base - base;
    this.base = base;
    const a = new Float32Array(T * T * 4);
    const b = new Float32Array(T * T * 4);
    for (let j = 0; j < T; j++) {
      for (let i = 0; i < T; i++) {
        const o = (j * T + i) * 4;
        const src = scrolledSourceAt(i, j, this.window.moved, T);
        if (src !== null) {
          const s = (src[1] * T + src[0]) * 4;
          const pressed = this.a[s + 2]!;
          const left = decaySteps(CPU_SCALAR_OPS, pressed, this.b[s + 1]!, dt);
          const keep = pressed > PRESSED_EPSILON ? left / Math.max(pressed, PRESSED_EPSILON) : 0;
          a.set([this.a[s]! * keep, this.a[s + 1]! * keep, left, this.a[s + 3]! + shift], o);
          b.set([this.b[s]! + shift, this.b[s + 1]!, this.b[s + 2]! * keep, this.b[s + 3]! * keep], o);
        }
        const [px, pz] = this.window.texelCentre(i, j);
        for (let k = 0; k < stamps.count; k++) {
          const q = stamps.packed.subarray(k * STAMP_FLOATS, (k + 1) * STAMP_FLOATS);
          const foot = q[4]! - base;
          const top = q[5]! - base;
          const st = stampSteps(CPU_SCALAR_OPS, px, pz, { ax: q[0]!, az: q[1]!, bx: q[2]!, bz: q[3]!, radius: q[6]!, strength: q[7]!, before: q[11]! });
          if (st.value > a[o + 2]!) {
            const lain = leanSteps(CPU_SCALAR_OPS, b[o + 2]!, b[o + 3]!, a[o + 2]!, st);
            a.set([q[8]!, q[9]!, st.value, foot], o);
            b.set([top, st.value * q[10]!, lain.x, lain.z], o);
          } else if (a[o + 2]! < PRESSED_EPSILON && st.d < q[6]! + this.cellM * 2) {
            a[o + 3] = foot;
            b[o] = top;
          }
        }
      }
    }
    this.a = a;
    this.b = b;
  }

  /** Channel `c` of state `which` sampled bilinearly at (u, v), as the GPU's linear sampler clamped to the edge. */
  sample(which: 'a' | 'b', c: number, u: number, v: number): number {
    const T = this.texels;
    const data = which === 'a' ? this.a : this.b;
    const x = u * T - 0.5;
    const y = v * T - 0.5;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const at = (i: number, j: number): number => data[(Math.min(T - 1, Math.max(0, j)) * T + Math.min(T - 1, Math.max(0, i))) * 4 + c]!;
    const top = at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx;
    const bottom = at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx;
    return top * (1 - fy) + bottom * fy;
  }

  /** The bend offset (world) of a plant's vertex `v` whose stem's foot stands at `foot`, rule factor `ease`. */
  bendAt(foot: readonly [number, number, number], v: PlantVertex<number>, ease = 1): [number, number, number] {
    const [u, w] = this.window.uvAt(foot[0], foot[2]);
    const edge = Math.min(Math.min(u, w), Math.min(1 - u, 1 - w)) * this.texels;
    const pressed = this.sample('a', 2, u, w);
    if (edge <= 1 || pressed <= PRESSED_EPSILON || this.base === null) return [0, 0, 0];
    const read = { pressed, lx: this.sample('b', 2, u, w), lz: this.sample('b', 3, u, w), foot: this.sample('a', 3, u, w), top: this.sample('b', 0, u, w) };
    const p = plantPressSteps(CPU_SCALAR_OPS, read, foot[1] - this.base, v);
    const o = plantBendSteps(CPU_SCALAR_OPS, { ...p, amount: p.amount * ease }, v);
    return [o.x, o.y, o.z];
  }
}
