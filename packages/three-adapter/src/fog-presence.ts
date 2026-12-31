/**
 * Fog's presence field: where something moving has passed through
 * interactive fog round the camera, so the march (fog-march.ts) thins the
 * fog there and lets it fill back. Visual only: the voxels' gas never
 * changes, and scripts and the simulation never read it.
 *
 * - **Aligned to the interaction field** (`interaction-field.ts`): a
 *   {@link CameraWindow} of the same texels and cell, so a texel of the one
 *   lies on a texel of the other; its state in one pair of
 *   {@link WindowTargets} (rgba16float): the share of the fog cleared
 *   (0 … 1), and the height band it was cleared in (the mover's feet and
 *   top) and its regrow rate, those three kept multiplied by the share so a
 *   filtered read blends them by how much was cleared. Heights
 *   are kept relative to a base that follows the eye in whole metres, as
 *   the interaction field's are.
 * - **Each frame one compute pass** over every texel: what the texel held,
 *   moved with the window by whole cells and drifted downstream with the
 *   scene's global wind (a share of its speed), also by whole cells
 *   ({@link PresenceDrift}: the drift is carried over frames until it makes a
 *   cell). Never by a fraction: a filtered read each frame smears a lane a
 *   few texels wide into nothing long before it fills back. Then filling
 *   back at its rate; then cleared again
 *   where a mover presses ({@link presenceCarveSteps}: the pressed amount by
 *   the mover's share of walking pace, so one standing still clears
 *   nothing), the band the mover's and the rate the fog's: the regrow time
 *   of the gas the band crosses there, read from fog's density window
 *   (the highest-rate slot of three reads up the band). Where the band
 *   crosses no interactive gas the rate is 0 and nothing is cleared. No
 *   pressure solve: the fog does not flow round the mover, it is thinned.
 * - **The march** thins a density by the field
 *   ({@link presenceThinSteps}) only for a gas whose material is
 *   `interactive`, and only within the band (fading out over
 *   {@link FOG_WAKE_FADE_M} above the top and under the feet): one simulated
 *   layer, so fog on another storey (a bank under a bridge the mover
 *   crosses) is untouched.
 * - **Cost**: no pass is made or run until a window holding an interactive
 *   gas meets something that presses (the interaction field's own rule); its
 *   program is then built beside the frames, the fog whole until it is
 *   there. The pass stops once everything cleared has had the longest regrow
 *   time of the window's interactive gases to fill back. The march's program
 *   reads the field in every world whose records hold such a gas, switched
 *   by {@link FogPresence.live}'s uniform, so the first step into the fog
 *   builds no program.
 *
 * The arithmetic of a texel's step and the march's thinning is written once
 * over {@link ScalarOps}: the pass and the march run it on nodes, the
 * reference (`fog-presence-reference.ts`) and the tests on numbers.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { residentBytes, type ScalarOps } from '@thirdlight/shared';

import { CameraWindow, scrolledSource, windowEdgeSteps, windowUvSteps, WindowTargets } from './camera-window';
import { dropPass, passReady } from './compute-passes';
import type { N } from './effects-tsl';
import { TSL_SCALAR_OPS } from './field-ops';
import { fallSteps, INTERACTION_CELL_M, INTERACTION_TEXELS, PRESSED_EPSILON, type InteractionField } from './interaction-field';
import { untransformedTexture } from './texel-texture-node';

const TSL: N = TSLTyped;

/** A mover at this speed (m/s) and faster clears the fog it presses fully; slower, less; standing still, none. */
export const FOG_WAKE_FULL_SPEED_MS = 1;
/**
 * The share of the global wind's speed (its gust pattern's travel, 6 m/s at the default wind) a cleared pocket drifts
 * at: ground fog moves far slower than the wind aloft, so a lane drifts about 0.3 m a second in the default breeze.
 */
export const FOG_WAKE_WIND_SHARE = 0.05;
/** Metres above a band's top and under its feet over which its thinning fades out. */
export const FOG_WAKE_FADE_M = 0.5;
/** Metres in from a band's feet and top the slot of the gas it crosses is read at (and its middle). */
const BAND_READ_INSET_M = 0.25;
/** The pass keeps running this long past the slowest regrow after the last press (s). */
const QUIET_MARGIN_S = 0.25;
/** The longest step a frame takes (s): a stalled frame does not throw a pocket across the window. */
const MAX_DT_S = 0.1;
const WORKGROUP = 64;

/**
 * The page flag that sets interactive fog on (`?fogInteractive=on`) or off (`off`) at any tier (absent: the tier's
 * row): a comparison of its cost, and the way to see what a tier that leaves it off would draw with it.
 */
export const FOG_INTERACTIVE_URL_PARAM = 'fogInteractive';

/** What a page's query string sets interactive fog to (null: the tier's row). */
export function fogInteractiveFromUrl(search: string): boolean | null {
  const v = new URLSearchParams(search).get(FOG_INTERACTIVE_URL_PARAM);
  return v === 'on' ? true : v === 'off' ? false : null;
}

/** A texel's state as the step reads it: the share cleared and, multiplied by it, the band's feet and top and its rate. */
export interface PresenceTexel<F> {
  c: F;
  cf: F;
  ct: F;
  cr: F;
}

/** What presses a texel this step: the share it clears, the mover's feet and top, and the regrow rate of the fog there (0: none to clear). */
export interface PresenceCarve<F> {
  amount: F;
  foot: F;
  top: F;
  rate: F;
}

/** The share a mover clears where it presses `pressed` at velocity (vx, vz) (m/s): none under {@link PRESSED_EPSILON}, at most 1. */
export function presenceCarveSteps<F, B>(o: ScalarOps<F, B>, pressed: F, vx: F, vz: F): F {
  const speed = o.sqrt(o.add(o.mul(vx, vx), o.mul(vz, vz)));
  const share = o.min(o.div(speed, o.n(FOG_WAKE_FULL_SPEED_MS)), o.n(1));
  const on = o.select(o.lt(pressed, o.n(PRESSED_EPSILON)), o.n(0), o.n(1));
  return o.mul(o.min(o.mul(pressed, share), o.n(1)), on);
}

/**
 * The wind's drift of the field in whole cells: each frame's share of the wind's travel is carried until it makes a
 * cell, and the field moves by that cell as it moves with the window (the pass reads upstream by whole texels, never
 * filtered).
 */
export class PresenceDrift {
  private readonly carry: [number, number] = [0, 0];

  /** The whole cells (x, z) the field drifts downstream this step under global wind `wind` (m/s) over `dt` seconds. */
  step(wind: readonly [number, number], dt: number): [number, number] {
    const cells: [number, number] = [0, 0];
    for (const k of [0, 1] as const) {
      this.carry[k] += (wind[k] * FOG_WAKE_WIND_SHARE * dt) / INTERACTION_CELL_M;
      cells[k] = Math.trunc(this.carry[k]);
      this.carry[k] -= cells[k];
    }
    return cells;
  }

  /** Go on from where `drift` is. */
  startFrom(drift: PresenceDrift): void {
    this.carry[0] = drift.carry[0];
    this.carry[1] = drift.carry[1];
  }

  reset(): void {
    this.carry[0] = 0;
    this.carry[1] = 0;
  }
}

/**
 * One step of a texel: `held` (what it read from upstream; its heights relative to the base before `shift` metres of
 * the base's move are added) fills back at its rate over `dt`, then takes `carve` where that clears more than is left
 * cleared and the fog there regrows (rate above 0). Under {@link PRESSED_EPSILON} cleared it holds nothing.
 */
export function presenceStepSteps<F, B>(o: ScalarOps<F, B>, held: PresenceTexel<F>, shift: F, carve: PresenceCarve<F>, dt: F): PresenceTexel<F> {
  const zero = o.n(0);
  const k = o.div(o.n(1), o.max(held.c, o.n(PRESSED_EPSILON)));
  const foot = o.add(o.mul(held.cf, k), shift);
  const top = o.add(o.mul(held.ct, k), shift);
  const rate = o.mul(held.cr, k);
  const left = o.max(o.sub(held.c, o.mul(rate, dt)), zero);
  const fresh = o.select(o.lt(zero, carve.rate), o.select(o.lt(left, carve.amount), o.n(1), zero), zero);
  const take = o.lt(o.n(0.5), fresh);
  const c0 = o.select(take, carve.amount, left);
  const c = o.select(o.lt(c0, o.n(PRESSED_EPSILON)), zero, c0);
  return { c, cf: o.mul(c, o.select(take, carve.foot, foot)), ct: o.mul(c, o.select(take, carve.top, top)), cr: o.mul(c, o.select(take, carve.rate, rate)) };
}

/** How much the field thins fog at height `y` (relative to its base) where it holds `s` (a filtered read): the share cleared within the band, fading out past it. */
export function presenceThinSteps<F, B>(o: ScalarOps<F, B>, s: Pick<PresenceTexel<F>, 'c' | 'cf' | 'ct'>, y: F): F {
  const zero = o.n(0);
  const k = o.div(o.n(1), o.max(s.c, o.n(PRESSED_EPSILON)));
  const gap = o.max(o.max(o.sub(y, o.mul(s.ct, k)), o.sub(o.mul(s.cf, k), y)), zero);
  const thin = o.mul(o.min(s.c, o.n(1)), fallSteps(o, o.div(gap, o.n(FOG_WAKE_FADE_M))));
  return o.select(o.lt(s.c, o.n(PRESSED_EPSILON)), zero, thin);
}

/** The heights up a band (feet, top) where the gas it crosses is read: near its feet, its middle, near its top. */
export function presenceBandReads<F, B>(o: ScalarOps<F, B>, foot: F, top: F): [F, F, F] {
  const inset = o.min(o.n(BAND_READ_INSET_M), o.mul(o.max(o.sub(top, foot), o.n(0)), o.n(0.5)));
  return [o.add(foot, inset), o.mul(o.add(foot, top), o.n(0.5)), o.sub(top, inset)];
}

/**
 * One texel's step as nodes, from what it reads: `held` (the state read upstream), the base's move, the interaction
 * field's press there (`m`: velocity x, z, pressed, feet; `top`), the regrow rate the band crosses (`rateAt(heights)`,
 * called only where the mover clears), the frame's time. The pass's arithmetic, and what the tests run on the CPU.
 */
export function presenceTexelNode(held: PresenceTexel<N>, shift: N, m: { x: N; y: N; z: N; w: N }, top: N, rate: N, dt: N): PresenceTexel<N> {
  const amount = presenceCarveSteps(TSL_SCALAR_OPS, m.z, m.x, m.y);
  return presenceStepSteps(TSL_SCALAR_OPS, held, shift, { amount, foot: m.w, top, rate }, dt);
}

/** What of a renderer the field uses. */
interface FieldRenderer {
  readonly backend?: { readonly isWebGLBackend?: boolean };
  compute(nodes: N): unknown;
  copyTextureToTexture(src: THREE.Texture, dst: THREE.Texture): void;
}

/** The regrow rate (1/s; 0: no interactive gas) of the gas at a world point (vec3), as the density window holds it: fog-march.ts gives it. */
export type PresenceRateNode = (world: N) => N;

export class FogPresence {
  readonly window = new CameraWindow({ texels: INTERACTION_TEXELS, cellM: INTERACTION_CELL_M });
  private readonly targets = new WindowTargets(INTERACTION_TEXELS, 1);
  /** What the march samples: cleared, ×feet, ×top, ×rate, of the field shown now ({@link show}). */
  private readonly held: N = untransformedTexture(this.targets.read[0]!);
  /** 1 while the field shown holds something (the march reads it); its base height (metres). */
  readonly live: N = TSL.uniform(0).setGroup(TSL.renderGroup);
  readonly base: N = TSL.uniform(0).setGroup(TSL.renderGroup);
  /** This field holds something. */
  private holds = false;
  /** What presses, as the pass reads it: the interaction field round the same place. */
  private readonly motion: N;
  private readonly span: N;
  private readonly u = {
    moved: TSL.uniform(new THREE.Vector2()),
    dt: TSL.uniform(0),
    shift: TSL.uniform(0),
    /** The interaction field's base less this one's (its heights into this field's). */
    shiftIn: TSL.uniform(0),
    /** The interaction field's window (x, z of its corner, 1 / side) and whether it holds presses (1). */
    press: TSL.uniform(new THREE.Vector4()),
    /** The window's corner (world x, z) and the base height, as the pass's own uniforms (the readers' are render-group ones). */
    origin: TSL.uniform(new THREE.Vector2()),
    base: TSL.uniform(0),
  };
  private pass: N = null;
  private baseHeight: number | null = null;
  private quietUntil = -Infinity;
  private lastNow: number | null = null;
  private readonly drift = new PresenceDrift();
  private renderer: FieldRenderer | null = null;
  private readonly offBytes: () => void;
  /** Passes run so far (diagnostics, tests). */
  passes = 0;
  /** Held still for a GPU measurement (the `fog` category's hide): no pass runs, what it holds stays. */
  hidden = false;

  constructor(
    private readonly interaction: InteractionField,
    private readonly rateAt: PresenceRateNode,
  ) {
    this.motion = untransformedTexture(interaction.motionTexture());
    this.span = untransformedTexture(interaction.spanTexture());
    this.offBytes = residentBytes.register('fogPresence', () => this.bytes());
  }

  /** Whether the field holds something this frame (the march reads it). */
  isLive(): boolean {
    return this.holds;
  }

  /** The march reads `field` from here on: this one, or one beside it round another picture's eye. */
  show(field: FogPresence): void {
    this.window.show(field.window);
    this.live.value = field.holds ? 1 : 0;
    this.base.value = field.baseHeight ?? 0;
    this.held.value = field.targets.read[0]!;
  }

  /** Hold what `field` holds, where it lies: pictures that went off from the rest have this one from now on. */
  startFrom(renderer: FieldRenderer, field: FogPresence): void {
    if (renderer.backend?.isWebGLBackend === true) return;
    this.window.startFrom(field.window);
    this.targets.startFrom(renderer, field.targets);
    this.baseHeight = field.baseHeight;
    this.holds = field.holds;
    this.quietUntil = field.quietUntil;
    this.lastNow = field.lastNow;
    this.drift.startFrom(field.drift);
    this.hidden = field.hidden;
  }

  /** It holds something from here on, or nothing. */
  private hold(on: boolean): void {
    this.holds = on;
    this.window.setOn(on);
    this.show(this);
  }

  /**
   * The frame's step, after the interaction field's pass: runs while something presses into it and for the
   * `longestRegrow` seconds (the window's interactive gases' slowest) after. `wind` the global wind's velocity (m/s,
   * x and z); `interaction` the field round that eye. Returns whether it still changes.
   */
  update(renderer: FieldRenderer, eye: readonly [number, number, number], now: number, wind: readonly [number, number], longestRegrow: number, interaction = this.interaction): boolean {
    const dt = this.lastNow === null ? 0 : Math.min(Math.max(now - this.lastNow, 0), MAX_DT_S);
    this.lastNow = now;
    if (renderer.backend?.isWebGLBackend === true || this.hidden) return false;
    if (interaction.isLive() && interaction.changing(now)) this.quietUntil = now + longestRegrow + QUIET_MARGIN_S;
    if (now > this.quietUntil) {
      this.rest();
      return false;
    }
    this.pass ??= this.makePass();
    // Its program is on the way: the field stays as it is.
    if (!passReady(renderer, this.pass)) return true;
    this.window.follow(eye[0], eye[2]);
    const moved = this.window.moved;
    const drift = this.drift.step(wind, dt);
    (this.u.moved.value as THREE.Vector2).set(clampMove(moved[0] - drift[0]), clampMove(moved[1] - drift[1]));
    const base = Math.round(eye[1]);
    this.u.shift.value = this.baseHeight === null ? 0 : this.baseHeight - base;
    this.baseHeight = base;
    this.u.base.value = base;
    (this.u.origin.value as THREE.Vector2).set(this.window.originX, this.window.originZ);
    this.u.shiftIn.value = (interaction.baseHeightM ?? base) - base;
    const iw = interaction.window;
    (this.u.press.value as THREE.Vector4).set(iw.originX, iw.originZ, 1 / iw.side, interaction.isLive() ? 1 : 0);
    this.motion.value = interaction.motionTexture();
    this.span.value = interaction.spanTexture();
    this.u.dt.value = dt;
    this.renderer = renderer;
    void renderer.compute(this.pass);
    this.targets.commit(renderer);
    this.passes += 1;
    this.hold(true);
    return true;
  }

  /** No interactive fog to clear (or nothing pressed for long enough): the march skips the field. */
  rest(): void {
    this.lastNow = null;
    this.drift.reset();
    if (this.isLive()) this.hold(false);
  }

  /** How much the field thins interactive fog at world point `p` (vec3), in a shader: 0 off the field or while it rests. */
  thinNode(p: N): N {
    const uv = this.window.uvNode(TSL.vec2(p.x, p.z));
    const inside = this.live.greaterThan(0).and(this.window.edgeNode(uv).greaterThan(1));
    const s = this.held.sample(uv).level(0);
    return TSL.select(inside, presenceThinSteps(TSL_SCALAR_OPS, { c: s.x, cf: s.y, ct: s.z }, p.y.sub(this.base)), TSL.float(0));
  }

  /** GPU bytes the field holds (0 until its first pass). */
  bytes(): number {
    return this.targets.bytes();
  }

  /** What the field holds now (diagnostics). */
  state(): { live: boolean; passes: number; centre: [number, number] | null; bytes: number } {
    return { live: this.isLive(), passes: this.passes, centre: Number.isNaN(this.window.originX) ? null : this.window.centre(), bytes: this.bytes() };
  }

  dispose(): void {
    this.offBytes();
    dropPass(this.pass);
    this.pass = null;
    this.renderer = null;
    this.targets.dispose();
  }

  private makePass(): N {
    const T = INTERACTION_TEXELS;
    const read = untransformedTexture(this.targets.read[0]!);
    const write = this.targets.write[0]!;
    const { motion, span } = this;
    const { moved, dt, shift, shiftIn, press, origin, base } = this.u;
    return TSL.Fn(() => {
      const index = TSL.instanceIndex;
      const x = index.mod(T);
      const y = index.div(T);
      const texel = TSL.ivec2(x, y);
      const p = TSL.vec2(origin.x, origin.y).add(TSL.vec2(texel).add(0.5).mul(INTERACTION_CELL_M)).toVar();
      // The interaction field's press at the texel's centre (none outside its window or while it holds nothing).
      const pu = windowUvSteps(TSL_SCALAR_OPS, p.x, p.y, press.x, press.y, press.z);
      const puv = TSL.vec2(pu.u, pu.v).toVar();
      const pressIn = press.w.greaterThan(0).and(windowEdgeSteps(TSL_SCALAR_OPS, puv.x, puv.y, INTERACTION_TEXELS).greaterThan(1));
      const m = TSL.select(pressIn, motion.sample(puv).level(0), TSL.vec4(0)).toVar();
      const top = TSL.select(pressIn, span.sample(puv).level(0).x, TSL.float(0)).add(shiftIn).toVar();
      const foot = m.w.add(shiftIn).toVar();
      // Upstream by whole cells, in the window as it stood before it moved and the wind's drift: none outside it.
      const { source, inside } = scrolledSource(texel, TSL.ivec2(moved), T);
      const h = TSL.select(inside, read.load(TSL.ivec2(TSL.clamp(source.x, 0, T - 1), TSL.clamp(source.y, 0, T - 1))), TSL.vec4(0)).toVar();
      // The regrow rate of the gas the band crosses, read only where the mover clears.
      const rate = TSL.float(0).toVar();
      TSL.If(presenceCarveSteps(TSL_SCALAR_OPS, m.z, m.x, m.y).greaterThan(0), () => {
        for (const at of presenceBandReads(TSL_SCALAR_OPS, foot, top)) rate.assign(TSL.max(rate, this.rateAt(TSL.vec3(p.x, at.add(base), p.y))));
      });
      const next = presenceTexelNode({ c: h.x, cf: h.y, ct: h.z, cr: h.w }, shift, { x: m.x, y: m.y, z: m.z, w: foot }, top, rate, dt);
      TSL.textureStore(write, TSL.uvec2(x, y), TSL.vec4(next.c, next.cf, next.ct, next.cr));
    })().compute(T * T, [WORKGROUP]).setName('tl-fog-presence');
  }
}

const clampMove = (cells: number): number => Math.max(-INTERACTION_TEXELS - 1, Math.min(INTERACTION_TEXELS + 1, cells));
