/**
 * The ripple field: small waves on the fluids round the camera, made by what
 * moves through them and by splashes, for the fluid shader to read (its
 * height and normal: the `fluid` graph node's ripple outputs). Visual only:
 * the simulation's waves (`ctx.water`) never see it.
 *
 * - A {@link CameraWindow} of the tier's texels a side (the lighting tier
 *   table's `fluid.rippleTexels`, squared) of {@link RIPPLE_CELL_M} round the
 *   camera; its state in one pair of
 *   {@link WindowTargets} (x: the height now, y: the height a step ago).
 * - Each frame one compute pass, one step of a damped wave equation over
 *   every texel ({@link rippleStepSteps}): the leapfrog step
 *   h' = (2h − h₋ + C·∇²h)·keep, C = (speed·dt / cell)², keep = e^(−damping·dt),
 *   less what presses this step; the state moved with the window by whole
 *   cells first (texels entering start flat), and the last
 *   {@link RIPPLE_EDGE_TEXELS} texels toward the window's edge damped to
 *   nothing, so a wave leaving the window is not thrown back. The step's dt
 *   is the frame's, at most {@link RIPPLE_MAX_DT_S} (C stays far under the
 *   scheme's 0.5 bound).
 * - **Its input is the interaction field** (`interaction-field.ts`), read at
 *   each texel's centre: a texel where something presses is pushed down by
 *   {@link RIPPLE_PUSH_MS} × the pressed amount × the mover's share of
 *   {@link RIPPLE_FULL_SPEED_MS} ({@link moverPushSteps}) a second, so a
 *   walker or a swimmer moving through the water leaves rings and a wake
 *   behind it and one standing still makes none. The field covers every
 *   moving object it stamps, in water or not: a walker on a bank a metre
 *   from the water starts ripples that fade within a metre or two (the field
 *   has no water mask; the fluid draws read the ripples only on their
 *   surfaces).
 * - **Splashes** (the runtime's fluid effect requests of kind `splash`) are
 *   stamped once each, as a ring of {@link RIPPLE_RING_RADIUS_M} pressed down
 *   by {@link RIPPLE_RING_DEPTH_M} × the splash's strength
 *   ({@link ringSteps}); the wave equation runs it out over the surface.
 * - It costs nothing until something presses or splashes (no texture reaches
 *   the GPU, no pass runs), and stops {@link RIPPLE_QUIET_S} after the last
 *   input (the ripples have damped away; readers skip it). WebGL 2 has no
 *   compute: there it stays off and the fluids read flat ripples.
 *
 * The arithmetic of a step, a push and a ring is written once over
 * {@link ScalarOps}: the pass runs it on nodes, the reference
 * (`fluid-ripples-reference.ts`) and the tests on numbers.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';

import { CameraWindow, windowEdgeSteps, windowUvSteps, WindowTargets } from './camera-window';
import { GrowingPass } from './compute-passes';
import type { N } from './effects-tsl';
import { DEFAULT_LIGHTING_TIER, LIGHTING_TIER_SETTINGS } from '@thirdlight/project-model';
import type { ScalarOps } from '@thirdlight/shared';
import { TSL_SCALAR_OPS } from './field-ops';
import { fallSteps, INTERACTION_TEXELS, PRESSED_EPSILON, type InteractionField } from './interaction-field';
import { untransformedTexture } from './texel-texture-node';

const TSL: N = TSLTyped;

/*
 * The field's texels a side are the tier's (the lighting tier table's `fluid.rippleTexels`: how far round the camera
 * ripples are drawn); a texel's size and the wave's numbers are the look's, the same at every tier.
 */
/** Metres a texel spans: an eighth of a metre, so a walker's ripples (a few tenths of a metre long) are drawn. */
export const RIPPLE_CELL_M = 0.125;
/** How fast a ripple runs out (m/s): small water ripples, a walking pace or so. */
export const RIPPLE_SPEED_MS = 1.5;
/** How fast ripples die (per second): a ring is gone within about three seconds. */
export const RIPPLE_DAMPING_PER_S = 1.5;
/** The longest step (s): C = (1.5 × ⅓₀ / 0.125)² = 0.16, under the scheme's 0.5 bound. */
export const RIPPLE_MAX_DT_S = 1 / 30;
/** Metres a second a full press under a mover at full speed pushes the surface down. */
export const RIPPLE_PUSH_MS = 0.15;
/** The mover's speed (m/s) its press is pushed at fully from (slower, less; still, none). */
export const RIPPLE_FULL_SPEED_MS = 1.5;
/** A splash's ring: its radius, the half width of its band, and how deep a full-strength splash presses it (metres). */
export const RIPPLE_RING_RADIUS_M = 0.5;
export const RIPPLE_RING_WIDTH_M = 0.3;
export const RIPPLE_RING_DEPTH_M = 0.1;
/** Texels toward the window's edge over which the ripples are damped to nothing. */
export const RIPPLE_EDGE_TEXELS = 8;
/** Seconds the pass keeps running after the last press or splash (e^(−1.5 × 5): under a thousandth left). */
export const RIPPLE_QUIET_S = 5;
/** Floats a ring takes in the pass's buffer: x, z, depth, 0. */
const RING_FLOATS = 4;
const RING_CAPACITY_START = 8;
const WORKGROUP = 64;

/** What one step of one texel reads: its height now and a step ago, its four neighbours' now, the press, the edge. */
export interface RippleTexel<F> {
  h: F;
  prev: F;
  left: F;
  right: F;
  down: F;
  up: F;
  /** Metres pushed down this step (the movers' and the rings'). */
  push: F;
  /** Texels inside the window's nearest edge. */
  edge: F;
}

/** The step's constants: C = (speed × dt / cell)² and keep = e^(−damping × dt). */
export interface RippleStepConstants<F> {
  courant: F;
  keep: F;
}

/** One step of the damped wave equation at a texel: its height next (what a step ago becomes its height now). */
export function rippleStepSteps<F, B>(o: ScalarOps<F, B>, t: RippleTexel<F>, c: RippleStepConstants<F>): F {
  const lap = o.sub(o.add(o.add(t.left, t.right), o.add(t.down, t.up)), o.mul(o.n(4), t.h));
  const wave = o.mul(o.add(o.sub(o.mul(o.n(2), t.h), t.prev), o.mul(c.courant, lap)), c.keep);
  const sponge = o.min(o.max(o.div(t.edge, o.n(RIPPLE_EDGE_TEXELS)), o.n(0)), o.n(1));
  return o.mul(o.sub(wave, t.push), sponge);
}

/** What a mover's press pushes the surface down by over `dt` (metres): its pressed amount times its share of full speed. */
export function moverPushSteps<F, B>(o: ScalarOps<F, B>, pressed: F, vx: F, vz: F, dt: F): F {
  const speed = o.sqrt(o.add(o.mul(vx, vx), o.mul(vz, vz)));
  const share = o.min(o.div(speed, o.n(RIPPLE_FULL_SPEED_MS)), o.n(1));
  const on = o.select(o.lt(pressed, o.n(PRESSED_EPSILON)), o.n(0), o.n(1));
  return o.mul(o.mul(o.mul(pressed, share), o.mul(o.n(RIPPLE_PUSH_MS), dt)), on);
}

/** A splash's ring at a ground point (px, pz): pressed by `depth` on its radius, falling off over its band's half width. */
export function ringSteps<F, B>(o: ScalarOps<F, B>, px: F, pz: F, cx: F, cz: F, depth: F): F {
  const dx = o.sub(px, cx);
  const dz = o.sub(pz, cz);
  const d = o.sqrt(o.add(o.mul(dx, dx), o.mul(dz, dz)));
  const off = o.max(o.sub(d, o.n(RIPPLE_RING_RADIUS_M)), o.sub(o.n(RIPPLE_RING_RADIUS_M), d));
  return o.mul(depth, fallSteps(o, o.div(off, o.n(RIPPLE_RING_WIDTH_M))));
}

/** The step's constants for a frame of `dt` seconds (clamped to the longest step). */
export function rippleConstants(dt: number): { dt: number; courant: number; keep: number } {
  const t = Math.min(Math.max(dt, 0), RIPPLE_MAX_DT_S);
  const k = (RIPPLE_SPEED_MS * t) / RIPPLE_CELL_M;
  return { dt: t, courant: k * k, keep: Math.exp(-RIPPLE_DAMPING_PER_S * t) };
}

/** A splash to stamp: where (world x, z) and its strength (0–1). */
export interface RippleRing {
  readonly x: number;
  readonly z: number;
  readonly strength: number;
}

/** What of a renderer the field uses. */
interface FieldRenderer {
  readonly backend?: { readonly isWebGLBackend?: boolean };
  compute(nodes: N): unknown;
  copyTextureToTexture(src: THREE.Texture, dst: THREE.Texture): void;
}

/**
 * One texel's step as nodes, from what it reads (`at(di, dj)`: the height now (x) and a step ago (y) of the texel
 * that held the ground (di, dj) cells over, zero outside), the push and the edge: the pass's arithmetic, and what the
 * tests run on the CPU node by node.
 */
export function rippleTexelNode(at: (di: number, dj: number) => N, push: N, edge: N, c: RippleStepConstants<N>): N {
  const here = at(0, 0);
  return rippleStepSteps(TSL_SCALAR_OPS, { h: here.x, prev: here.y, left: at(-1, 0).x, right: at(1, 0).x, down: at(0, -1).x, up: at(0, 1).x, push, edge }, c);
}

export class RippleField {
  /** Texels a side (the tier's). */
  private texels: number;
  window: CameraWindow;
  private targets: WindowTargets;
  /** What the fluid shader samples: x the height, of the field shown now ({@link show}). */
  private heights: N;
  /** 1 while the field shown holds ripples (readers read it), as a render-group uniform. */
  readonly live: N = TSL.uniform(0).setGroup(TSL.renderGroup);
  /** This field holds ripples. */
  private holds = false;
  /** What presses, as the pass reads it: the interaction field round the same place. */
  private readonly motion: N;
  private readonly u = {
    moved: TSL.uniform(new THREE.Vector2()),
    courant: TSL.uniform(0),
    keep: TSL.uniform(1),
    dt: TSL.uniform(0),
    rings: TSL.uniform(0, 'int'),
    /** The interaction field's window (x, z of its corner, 1 / side) and whether it holds presses (1) this frame. */
    press: TSL.uniform(new THREE.Vector4()),
    origin: TSL.uniform(new THREE.Vector2()),
  };
  private readonly work = new GrowingPass(RING_FLOATS, RING_CAPACITY_START, (rings) => this.makePass(rings));
  private pending: RippleRing[] = [];
  private quietUntil = -Infinity;
  private lastNow: number | null = null;
  /** Passes run so far (diagnostics, tests). */
  passes = 0;
  /** Held still for a GPU measurement (the `fluids` category's hide): no pass runs, the ripples it holds stay. */
  hidden = false;

  /** `texels` a side (a power of two; the tier's `fluid.rippleTexels`, the default tier's by default). */
  constructor(
    private readonly interaction: InteractionField,
    texels = LIGHTING_TIER_SETTINGS[DEFAULT_LIGHTING_TIER].fluid.rippleTexels,
  ) {
    this.texels = texels;
    this.window = new CameraWindow({ texels, cellM: RIPPLE_CELL_M });
    this.targets = new WindowTargets(texels, 1);
    this.heights = untransformedTexture(this.targets.read[0]!);
    this.motion = untransformedTexture(interaction.motionTexture());
  }

  /** Another field of its size, for pictures seen from elsewhere. */
  another(): RippleField {
    return new RippleField(this.interaction, this.texels);
  }

  /** The programs built with this field read `field` from here on: this one, or one beside it round another picture's eye. */
  show(field: RippleField): void {
    this.window.show(field.window);
    this.live.value = field.holds ? 1 : 0;
    this.heights.value = field.targets.read[0]!;
  }

  /** Hold what `field` (of the same size) holds, where it lies: pictures that went off from the rest have this one from now on. */
  startFrom(renderer: FieldRenderer, field: RippleField): void {
    if (renderer.backend?.isWebGLBackend === true) return;
    this.window.startFrom(field.window);
    this.targets.startFrom(renderer, field.targets);
    this.holds = field.holds;
    this.quietUntil = field.quietUntil;
    this.lastNow = field.lastNow;
    this.pending = [...field.pending];
    this.hidden = field.hidden;
  }

  /** Texels a side now. */
  get size(): number {
    return this.texels;
  }

  /** Metres from the eye to the field's edge, along x or z. */
  get reach(): number {
    return (this.texels * RIPPLE_CELL_M) / 2;
  }

  /**
   * The field at `texels` a side from now on (a tier's change): its ripples dropped, its targets and pass made again
   * at the new size. The fluid programs made after it read the new targets (the library makes them again after it).
   */
  resize(texels: number): void {
    if (texels === this.texels) return;
    this.work.dispose();
    this.targets.dispose();
    this.texels = texels;
    this.window = new CameraWindow({ texels, cellM: RIPPLE_CELL_M });
    this.targets = new WindowTargets(texels, 1);
    this.heights = untransformedTexture(this.targets.read[0]!);
    this.lastNow = null;
    this.holds = false;
    this.show(this);
  }

  /** Whether the field holds ripples this frame (readers read it). */
  isLive(): boolean {
    return this.holds;
  }

  /** It holds ripples from here on, or none. */
  private hold(on: boolean): void {
    this.holds = on;
    this.window.setOn(on);
    this.show(this);
  }

  /** A splash to stamp at the next pass (world x, z; strength 0–1). */
  splash(x: number, z: number, strength: number): void {
    if ([x, z, strength].every(Number.isFinite) && strength > 0) this.pending.push({ x, z, strength: Math.min(strength, 1) });
  }

  /**
   * The frame's step, after the interaction field's pass (`now` seconds; the eye in world space): runs while
   * something presses or splashed in the last {@link RIPPLE_QUIET_S}. `interaction`: the field round that eye. Returns
   * whether it still changes.
   */
  update(renderer: FieldRenderer, eye: readonly [number, number, number], now: number, interaction = this.interaction): boolean {
    const dtRaw = this.lastNow === null ? 0 : now - this.lastNow;
    this.lastNow = now;
    if (renderer.backend?.isWebGLBackend === true) {
      this.pending = [];
      return false;
    }
    if (this.hidden) return false;
    const pressing = interaction.isLive() && interaction.changing(now);
    if (pressing || this.pending.length > 0) this.quietUntil = now + RIPPLE_QUIET_S;
    if (now > this.quietUntil) {
      if (this.isLive()) this.hold(false);
      return false;
    }
    const work = this.work.fit(renderer, this.pending.length);
    // Its program is on the way: the ripples stay as they are, and the splashes wait for it.
    if (work === null) return true;
    this.window.follow(eye[0], eye[2]);
    const moved = this.window.moved;
    (this.u.moved.value as THREE.Vector2).set(clampMove(moved[0], this.texels), clampMove(moved[1], this.texels));
    (this.u.origin.value as THREE.Vector2).set(this.window.originX, this.window.originZ);
    const c = rippleConstants(dtRaw);
    this.u.courant.value = c.courant;
    this.u.keep.value = c.keep;
    this.u.dt.value = c.dt;
    const iw = interaction.window;
    (this.u.press.value as THREE.Vector4).set(iw.originX, iw.originZ, 1 / iw.side, interaction.isLive() ? 1 : 0);
    this.motion.value = interaction.motionTexture();
    this.upload(work.storage.value, this.pending.splice(0, work.capacity));
    void renderer.compute(work.pass);
    this.targets.commit(renderer);
    this.passes += 1;
    this.hold(true);
    return true;
  }

  /** A frame with no fluid drawn in its reach: splashes are let go, and the field rests (readers skip it). */
  idle(): void {
    this.pending = [];
    this.lastNow = null;
    if (this.isLive()) this.hold(false);
  }

  /** The ripples' height (metres over the still surface) at a world ground point `p` (vec2 x, z), in a shader: 0 off the field. */
  heightNode(p: N): N {
    const uv = this.window.uvNode(p);
    const inside = this.live.greaterThan(0).and(this.window.edgeNode(uv).greaterThan(1));
    return TSL.select(inside, this.heights.sample(uv).level(0).x, TSL.float(0));
  }

  /** The ripples' unit normal (world) at a world ground point `p` (vec2 x, z), in a shader: straight up off the field. */
  normalNode(p: N): N {
    const uv = this.window.uvNode(p);
    const inside = this.live.greaterThan(0).and(this.window.edgeNode(uv).greaterThan(1));
    const e = 1 / this.texels;
    const h = (du: number, dv: number): N => this.heights.sample(uv.add(TSL.vec2(du, dv))).level(0).x;
    const sx = h(e, 0).sub(h(-e, 0)).div(2 * RIPPLE_CELL_M);
    const sz = h(0, e).sub(h(0, -e)).div(2 * RIPPLE_CELL_M);
    return TSL.select(inside, TSL.normalize(TSL.vec3(sx.negate(), 1, sz.negate())), TSL.vec3(0, 1, 0));
  }

  /** GPU bytes the field holds (0 until its first pass). */
  bytes(): number {
    return this.targets.bytes() + this.work.bytes;
  }

  /** What the field holds now (diagnostics). */
  state(): { live: boolean; passes: number; centre: [number, number] | null; bytes: number } {
    return { live: this.isLive(), passes: this.passes, centre: Number.isNaN(this.window.originX) ? null : this.window.centre(), bytes: this.bytes() };
  }

  dispose(): void {
    this.work.dispose();
    this.targets.dispose();
  }

  /** The frame's rings into the pass's storage. */
  private upload(attr: THREE.BufferAttribute, rings: readonly RippleRing[]): void {
    const dst = attr.array as Float32Array;
    rings.forEach((r, k) => dst.set([r.x, r.z, RIPPLE_RING_DEPTH_M * r.strength, 0], k * RING_FLOATS));
    this.u.rings.value = rings.length;
    if (rings.length > 0) {
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, rings.length * RING_FLOATS);
      attr.needsUpdate = true;
    }
  }

  private makePass(rings: N): N {
    const T = this.texels;
    const read = untransformedTexture(this.targets.read[0]!);
    const write = this.targets.write[0]!;
    const { motion } = this;
    const { moved, courant, keep, dt, press, origin } = this.u;
    const count = this.u.rings;
    return TSL.Fn(() => {
      const index = TSL.instanceIndex;
      const x = index.mod(T);
      const y = index.div(T);
      const texel = TSL.ivec2(x, y);
      // What the texel (di, dj) cells over held before the window moved: zero outside it.
      const at = (di: number, dj: number): N => {
        const s = texel.add(TSL.ivec2(moved)).add(TSL.ivec2(di, dj));
        const inside = s.x.greaterThanEqual(0).and(s.y.greaterThanEqual(0)).and(s.x.lessThan(T)).and(s.y.lessThan(T));
        return TSL.select(inside, read.load(TSL.ivec2(TSL.clamp(s.x, 0, T - 1), TSL.clamp(s.y, 0, T - 1))).xy, TSL.vec2(0, 0));
      };
      const p = TSL.vec2(origin.x, origin.y).add(TSL.vec2(texel).add(0.5).mul(RIPPLE_CELL_M));
      // The interaction field's press at the texel's centre (none outside its window or while it holds nothing).
      const pu = windowUvSteps(TSL_SCALAR_OPS, p.x, p.y, press.x, press.y, press.z);
      const puv = TSL.vec2(pu.u, pu.v);
      const pressIn = press.w.greaterThan(0).and(windowEdgeSteps(TSL_SCALAR_OPS, puv.x, puv.y, INTERACTION_TEXELS).greaterThan(1));
      const m = TSL.select(pressIn, motion.sample(puv).level(0), TSL.vec4(0));
      const push = moverPushSteps(TSL_SCALAR_OPS, m.z, m.x, m.y, dt).toVar();
      TSL.Loop({ start: TSL.int(0), end: count, type: 'int', condition: '<' }, ({ i }: { i: N }) => {
        const r = rings.element(i);
        push.addAssign(ringSteps(TSL_SCALAR_OPS, p.x, p.y, r.x, r.y, r.z));
      });
      const edge = windowEdgeSteps(TSL_SCALAR_OPS, TSL.vec2(texel).add(0.5).div(T).x, TSL.vec2(texel).add(0.5).div(T).y, T);
      const next = rippleTexelNode(at, push, edge, { courant, keep });
      TSL.textureStore(write, TSL.uvec2(x, y), TSL.vec4(next, at(0, 0).x, 0, 0));
    })().compute(T * T, [WORKGROUP]).setName('tl-ripples');
  }
}

const clampMove = (cells: number, texels: number): number => Math.max(-texels - 1, Math.min(texels + 1, cells));
