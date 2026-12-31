/**
 * The interaction field: what moving objects press into, round the camera,
 * for anything drawn there to read (foliage, the fluids' ripples, fog's
 * presence field).
 * Visual only: scripts and the simulation never read it.
 *
 * - A {@link CameraWindow} of `INTERACTION_TEXELS`² cells of
 *   `INTERACTION_CELL_M` (64 m round the camera), two RGBA half-float state
 *   textures ({@link WindowTargets}): A = velocity x, z (m/s), pressed amount,
 *   foot height; B = top height, recovery rate (pressed amount a second), how
 *   what is pressed lies (x, z: the way it leans, as long as the pressed
 *   amount). Heights are kept relative to a base height that follows the
 *   camera in whole metres (half floats hold them to about a centimetre near
 *   the camera wherever the world is); the pass moves the stored ones when
 *   the base moves.
 * - Each frame one compute pass, over every texel: the texel's state moved
 *   with the window by whole cells (texels entering start empty), its pressed
 *   amount lowered by its rate times the frame's time (so what an object
 *   pressed stands up again over its recovery time, linearly, the way it
 *   lies), its velocity and lean scaled down with it; then every stamp of the
 *   frame (one per interactor: a soft capsule from where it stood a frame ago
 *   to where it stands now, so a fast mover leaves no gaps) is laid on: a
 *   texel takes a stamp's values where the stamp presses harder than what is
 *   there. The stamps are a storage buffer that grows with their number:
 *   nothing caps how many objects press.
 * - The way a texel is pressed over is remembered, not worked out from where
 *   the body stands now: whoever comes on it pushes it on before them and out
 *   to their side, by how much harder it is pressed than a frame ago
 *   ({@link leanSteps}). So the lean turns evenly from one side of a path to
 *   the other, stays as it is while somebody stands on it, and is pushed over
 *   again by the next one who comes.
 * - Foliage reads it in its vertex stage ({@link InteractionField.foliageOffset})
 *   at the foot of the vertex's stem (`plant-stems.ts`), so a stem and what
 *   it carries lean one way by one amount: read where each vertex stands, the
 *   petals of one flower are pulled apart. The stem turns about its foot, so
 *   it keeps its length and its shape; it is left alone where nothing of the
 *   body is at its height.
 * - A field is one window. Players at one machine who are too far from each
 *   other to share one have a field each (`picture-groups.ts`), and the
 *   programs, built with the first, read the one round the player whose
 *   picture is drawn ({@link InteractionField.show}).
 * - It costs nothing until something presses: no texture reaches the GPU and
 *   no pass runs before the first stamp, and the pass stops (readers skip
 *   their reads) once everything pressed has stood up again. WebGL 2 has no
 *   compute: there the field stays off and the same read falls back to the
 *   analytic push round the view's few subjects (`subject-bend.ts`), what
 *   WebGL 2 drew before the field.
 *
 * The arithmetic of a stamp, the decay and the bend is written once over
 * {@link ScalarOps}: the pass and the shader run it on nodes, the reference
 * (`interaction-field-reference.ts`) and the tests on numbers.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';

import { CameraWindow, scrolledSource, WindowTargets } from './camera-window';
import { GrowingPass } from './compute-passes';
import type { N } from './effects-tsl';
import type { ScalarOps } from '@thirdlight/shared';
import { TSL_SCALAR_OPS } from './field-ops';
import type { SubjectBend } from './subject-bend';
import { untransformedTexture } from './texel-texture-node';
import { reachNews } from './vertex-reach';

const TSL: N = TSLTyped;

/** Texels a side of the field (256 × 0.25 m: 64 m round the camera). */
export const INTERACTION_TEXELS = 256;
/** Metres a texel spans. */
export const INTERACTION_CELL_M = 0.25;
/** Farther than this from every eye nothing is pressed down: past the field's corners, and the step its square follows the eye by. */
export const INTERACTION_REACH_M = (INTERACTION_TEXELS * Math.SQRT1_2 + 1) * INTERACTION_CELL_M;
/** Floats a stamp takes: segment (from x, z, to x, z), (foot, top, radius, strength), (velocity x, z, rate, strength a frame ago). */
export const STAMP_FLOATS = 12;
/** Below this pressed amount a texel counts as untouched. */
export const PRESSED_EPSILON = 1e-3;
/** The most of its height a plant leans sideways (nearly flat, never past). */
const BEND_MAX_SHARE = 0.95;
/** How much more a plant's place beside a body's path counts than the way the body goes, for the way it is pushed (the offset in the body's radii). */
const PART_SHARE = 5;
/** How much more a new push counts than the lean a plant had, for the way it lies after it. */
const PUSH_WEIGHT = 3;
/** Metres above a body's top and below its feet over which it stops pressing (a bridge over the grass parts nothing). */
export const PRESS_FADE_M = 0.5;
/** The most a crown (a bush, a tree) gives way where it is touched (m). */
const CROWN_GIVE_M = 0.3;
/** Below this a stem's height reads as a crown's 0 (m). */
const CROWN_STAND = 1e-3;
/** Stamps the buffer holds at first (it doubles when a frame has more). */
const STAMP_CAPACITY_START = 16;
/** Threads a workgroup of the pass. */
const WORKGROUP = 64;
/** The pass keeps running this long past the slowest recovery after the last change (s), so nothing is left half pressed. */
const QUIET_MARGIN_S = 0.25;

/** One stamp as the steps read it: where it stood a frame ago (a) and stands now (b), its radius, how hard it presses now and pressed a frame ago. */
export interface StampShape<F> {
  ax: F;
  az: F;
  bx: F;
  bz: F;
  radius: F;
  strength: F;
  before: F;
}

/** A stamp's press at a ground point. */
export interface StampPress<F> {
  /** The pressed amount (0 past its radius). */
  value: F;
  /** What it pressed there a frame ago: only what it presses harder now pushes. */
  before: F;
  /** The distance from its path (m). */
  d: F;
  /** The way it pushes there (a unit vector): on with the body where its path runs over the point, out to the side past it; away from one that stands. */
  wx: F;
  wz: F;
}

/** A stamp's press at a ground point (px, pz). */
export function stampSteps<F, B>(o: ScalarOps<F, B>, px: F, pz: F, s: StampShape<F>): StampPress<F> {
  const zero = o.n(0);
  const one = o.n(1);
  const reach = o.max(s.radius, o.n(1e-4));
  const ex = o.sub(s.bx, s.ax);
  const ez = o.sub(s.bz, s.az);
  const len2 = o.add(o.mul(ex, ex), o.mul(ez, ez));
  const fromX = o.sub(px, s.ax);
  const fromZ = o.sub(pz, s.az);
  const along = o.div(o.add(o.mul(fromX, ex), o.mul(fromZ, ez)), o.max(len2, o.n(1e-8)));
  const t = o.min(o.max(along, zero), one);
  const dx = o.sub(fromX, o.mul(ex, t));
  const dz = o.sub(fromZ, o.mul(ez, t));
  const d = o.sqrt(o.add(o.mul(dx, dx), o.mul(dz, dz)));
  const dBefore = o.sqrt(o.add(o.mul(fromX, fromX), o.mul(fromZ, fromZ)));
  // The way it moved (nothing for one that stands), and the offset from it in radii, which counts for more.
  const inv = o.select(o.lt(len2, o.n(1e-10)), zero, o.div(one, o.sqrt(o.max(len2, o.n(1e-10)))));
  const k = o.div(o.n(PART_SHARE), reach);
  const wx = o.add(o.mul(ex, inv), o.mul(dx, k));
  const wz = o.add(o.mul(ez, inv), o.mul(dz, k));
  const n = o.sqrt(o.add(o.mul(wx, wx), o.mul(wz, wz)));
  const still = o.lt(n, o.n(1e-4));
  const over = o.div(one, o.max(n, o.n(1e-4)));
  return {
    value: o.mul(s.strength, fallSteps(o, o.div(d, reach))),
    before: o.mul(s.before, fallSteps(o, o.div(dBefore, reach))),
    d,
    // Straight under one that stands every way is as good: along x.
    wx: o.select(still, one, o.mul(wx, over)),
    wz: o.select(still, zero, o.mul(wz, over)),
  };
}

/**
 * How what is pressed at a texel lies after a stamp that presses it harder (`press.value` over `pressed`, what is left of
 * it): the lean it had, turned toward the way it is pushed by how much harder it is pressed than before. Held as it
 * lies by one that stands on it; pushed the way of the one that comes on it, over whatever lay there.
 */
export function leanSteps<F, B>(o: ScalarOps<F, B>, lx: F, lz: F, pressed: F, press: StampPress<F>): { x: F; z: F } {
  const fresh = o.mul(o.max(o.sub(press.value, o.max(pressed, press.before)), o.n(0)), o.n(PUSH_WEIGHT));
  const x = o.add(lx, o.mul(press.wx, fresh));
  const z = o.add(lz, o.mul(press.wz, fresh));
  const n = o.sqrt(o.add(o.mul(x, x), o.mul(z, z)));
  // Nothing lay there and nothing pushes (it came into the window under one that stands): away from it.
  const none = o.lt(n, o.n(1e-5));
  const k = o.div(press.value, o.max(n, o.n(1e-5)));
  return { x: o.select(none, o.mul(press.wx, press.value), o.mul(x, k)), z: o.select(none, o.mul(press.wz, press.value), o.mul(z, k)) };
}

/** (1 − q²)², 0 from q = 1 on: the press's falloff from the body to its radius. */
export function fallSteps<F, B>(o: ScalarOps<F, B>, q: F): F {
  const c = o.min(q, o.n(1));
  const k = o.sub(o.n(1), o.mul(c, c));
  return o.mul(k, k);
}

/** A texel's pressed amount after `dt` seconds at its rate (never below 0). */
export function decaySteps<F, B>(o: ScalarOps<F, B>, pressed: F, rate: F, dt: F): F {
  return o.max(o.sub(pressed, o.mul(rate, dt)), o.n(0));
}

/** What the field holds where a plant stands, as the bend reads it. */
export interface FieldRead<F> {
  /** The pressed amount (bilinear). */
  pressed: F;
  /** How what is pressed lies (x, z; its length the pressed amount where the texels round it agree). */
  lx: F;
  lz: F;
  /** The stamp's feet and top (relative to the field's base). */
  foot: F;
  top: F;
}

/** A plant's vertex as the bend reads it. */
export interface PlantVertex<F> {
  /** From its stem's foot (m): across (x, z) and up (y). */
  x: F;
  y: F;
  z: F;
  /** Its bend weight (0 at the root, 1 at the tip). */
  weight: F;
  /** How high its stem stands (m): over 0 it turns about the foot as one, under 0 (a wide one) each part about the point under it; 0: a crown (`plant-stems.ts`). */
  stand: F;
}

/** How a vertex is pressed: the way it leans (a unit vector) and how much of its height by (past 1 it is held nearly flat). */
export interface PlantPress<F> {
  wx: F;
  wz: F;
  amount: F;
}

/**
 * The press on a vertex whose stem's foot stands at height `foot` (relative to the field's base). A stem is met as high
 * as it stands and leans as one, whatever of it is above the body, but by the square of the body's share of its height
 * where it is the higher one. A crown is touched only as high as the body stands, and gives way by {@link CROWN_GIVE_M}
 * at most. What ends under the body's feet (a bridge over the grass) is left alone.
 */
export function plantPressSteps<F, B>(o: ScalarOps<F, B>, f: FieldRead<F>, foot: F, v: PlantVertex<F>): PlantPress<F> {
  const zero = o.n(0);
  const one = o.n(1);
  const stand = o.max(v.stand, o.sub(zero, v.stand));
  const crown = o.lt(stand, o.n(CROWN_STAND));
  const at = o.add(foot, o.select(crown, v.y, stand));
  const share = o.min(o.div(o.max(o.sub(f.top, foot), zero), o.max(stand, o.n(CROWN_STAND))), one);
  const over = o.select(crown, o.sub(at, f.top), zero);
  const gap = o.max(o.max(over, o.sub(f.foot, at)), zero);
  const give = o.select(crown, crownGiveSteps(o, v), o.mul(share, share));
  return unitPress(o, f.lx, f.lz, o.mul(o.mul(f.pressed, give), fallSteps(o, o.div(gap, o.n(PRESS_FADE_M)))));
}

/** The most of its height a vertex leans by as part of a crown (a stem's: all of it). */
export function crownGiveSteps<F, B>(o: ScalarOps<F, B>, v: PlantVertex<F>): F {
  const crown = o.lt(o.max(v.stand, o.sub(o.n(0), v.stand)), o.n(CROWN_STAND));
  return o.select(crown, o.min(o.div(o.n(CROWN_GIVE_M), o.max(v.y, o.n(CROWN_STAND))), o.n(1)), o.n(1));
}

/** A press of `amount` toward (x, z) of any length (nowhere: along x, the same for the whole plant). */
export function unitPress<F, B>(o: ScalarOps<F, B>, x: F, z: F, amount: F): PlantPress<F> {
  const n = o.sqrt(o.add(o.mul(x, x), o.mul(z, z)));
  const none = o.lt(n, o.n(1e-5));
  const k = o.div(o.n(1), o.max(n, o.n(1e-5)));
  return { wx: o.select(none, o.n(1), o.mul(x, k)), wz: o.select(none, o.n(0), o.mul(z, k)), amount };
}

/**
 * The offset (x, y, z) of a pressed plant's vertex: turned about its stem's foot, the way it is pressed. Most of the bend
 * lies near the foot, so what a stem carries at its tip turns as a whole and keeps its shape; the turn keeps every vertex
 * as far from the foot as it was, and none sinks into the ground (it comes to lie on it).
 */
export function plantBendSteps<F, B>(o: ScalarOps<F, B>, p: PlantPress<F>, v: PlantVertex<F>): { x: F; y: F; z: F } {
  const zero = o.n(0);
  const one = o.n(1);
  const sin = o.min(o.mul(p.amount, o.mul(v.weight, o.sub(o.n(2), v.weight))), o.n(BEND_MAX_SHARE));
  const less = o.sub(one, o.sqrt(o.sub(one, o.mul(sin, sin))));
  // How far it lies from the foot along the way it leans (a wide stem's vertex stands over its own).
  const out = o.select(o.lt(v.stand, zero), zero, o.add(o.mul(v.x, p.wx), o.mul(v.z, p.wz)));
  const along = o.sub(o.mul(v.y, sin), o.mul(out, less));
  const down = o.min(o.add(o.mul(v.y, less), o.mul(out, sin)), o.mul(o.max(v.y, zero), o.n(BEND_MAX_SHARE)));
  return { x: o.mul(p.wx, along), y: o.sub(zero, down), z: o.mul(p.wz, along) };
}

/** The most a pressed plant's vertex moves that stands up to `tall` over its foot and `across` beside it (m). */
export const mostBent = (tall: number, across: number): number => tall + across;

/** The frame's stamps: `count` of them packed `STAMP_FLOATS` each (heights absolute). */
export interface InteractionStamps {
  readonly packed: Float32Array;
  readonly count: number;
  /** The slowest recovery among them (s): how long the field must keep running after they stop. */
  readonly longestRecovery: number;
}

/** What of a renderer the field uses. */
interface FieldRenderer {
  readonly backend?: { readonly isWebGLBackend?: boolean };
  compute(nodes: N): unknown;
  copyTextureToTexture(src: THREE.Texture, dst: THREE.Texture): void;
}

export class InteractionField {
  /** WebGL 2's fallback: the view's subjects as uniforms (null: nothing bends there). */
  constructor(readonly subjects: SubjectBend | null = null) {}

  readonly window = new CameraWindow({ texels: INTERACTION_TEXELS, cellM: INTERACTION_CELL_M });
  /** The state textures (JS objects only until the first pass). */
  private readonly targets = new WindowTargets(INTERACTION_TEXELS, 2);
  /** What readers sample: A (velocity, pressed, foot) and B (top, rate, how it lies), of the field shown now ({@link show}). */
  private readonly motion: N = untransformedTexture(this.targets.read[0]!);
  private readonly span: N = untransformedTexture(this.targets.read[1]!);
  /** Render-group uniforms readers take: 1 while the field shown holds something; its base height. */
  readonly live: N = TSL.uniform(0).setGroup(TSL.renderGroup);
  private readonly base: N = TSL.uniform(0).setGroup(TSL.renderGroup);
  /** This field holds something. */
  private holds = false;
  /** The pass's inputs (its window's corner its own: readers may be shown another field's). */
  private readonly u = { moved: TSL.uniform(new THREE.Vector2()), dt: TSL.uniform(0), shift: TSL.uniform(0), count: TSL.uniform(0, 'int'), origin: TSL.uniform(new THREE.Vector2()) };
  private readonly work = new GrowingPass(STAMP_FLOATS, STAMP_CAPACITY_START, (stamps) => this.makePass(stamps));
  private baseHeight: number | null = null;
  /** The field changes until then (seconds): the last change plus the slowest recovery. */
  private settleUntil = -Infinity;
  private lastLongest = 0;
  private readonly last = { packed: new Float32Array(0), count: 0 };
  private stampCount = 0;
  /** Passes run so far (diagnostics, tests). */
  passes = 0;

  /** Whether the field holds something this frame (readers read it). */
  isLive(): boolean {
    return this.holds;
  }

  /** The programs built with this field read `field` from here on: this one, or one beside it round another picture's eye. */
  show(field: InteractionField): void {
    this.window.show(field.window);
    this.live.value = field.holds ? 1 : 0;
    this.base.value = field.baseHeight ?? 0;
    this.motion.value = field.targets.read[0]!;
    this.span.value = field.targets.read[1]!;
  }

  /** Hold what `field` holds, where it lies: pictures that went off from the rest have this one from now on. */
  startFrom(renderer: FieldRenderer, field: InteractionField): void {
    if (renderer.backend?.isWebGLBackend === true) return;
    this.window.startFrom(field.window);
    this.targets.startFrom(renderer, field.targets);
    this.baseHeight = field.baseHeight;
    this.hold(field.holds);
    this.settleUntil = field.settleUntil;
    this.lastLongest = field.lastLongest;
    // (What the other was last given: a stamp that moved since then is seen to have moved.)
    this.differs({ packed: field.last.packed, count: field.last.count, longestRecovery: field.lastLongest });
  }

  /**
   * The frame's update, before its draw: the stamps (`stamps.count` 0: none this frame), the eye (world), the
   * frame's time (`now` and `dt`, seconds). A pass runs while anything in the field still changes (a stamp moved,
   * eased or left, and for the slowest recovery after) and when the window must follow the eye; a field that only
   * holds objects standing still is left as it is. Returns whether the field still changes (a host drawing on
   * demand draws again).
   */
  update(renderer: FieldRenderer, stamps: InteractionStamps, eye: readonly [number, number, number], now: number, dt: number): boolean {
    if (renderer.backend?.isWebGLBackend === true) return false;
    if (this.differs(stamps)) this.settleUntil = now + Math.max(stamps.longestRecovery, this.lastLongest) + QUIET_MARGIN_S;
    this.lastLongest = stamps.longestRecovery;
    this.stampCount = stamps.count;
    const base = Math.round(eye[1]);
    const active = now <= this.settleUntil;
    const follow = stamps.count > 0 && (this.window.wouldMove(eye[0], eye[2]) || base !== this.baseHeight);
    if (!active && !follow) {
      // Nothing presses and everything stood up again: readers skip the field.
      if (stamps.count === 0 && this.isLive()) {
        this.hold(false);
        this.window.setOn(false);
        this.show(this);
      }
      return false;
    }
    const work = this.work.fit(renderer, stamps.count);
    // Its program is on the way, or a larger one for stamps it has no room for: they press once it is there, moving or not.
    if (work === null || work.capacity < stamps.count) this.settleUntil = Math.max(this.settleUntil, now + QUIET_MARGIN_S);
    if (work === null) return true;
    this.window.follow(eye[0], eye[2]);
    // A move past the window clears it all: kept in a range an int holds.
    (this.u.moved.value as THREE.Vector2).set(clampMove(this.window.moved[0]), clampMove(this.window.moved[1]));
    (this.u.origin.value as THREE.Vector2).set(this.window.originX, this.window.originZ);
    this.u.shift.value = this.baseHeight === null ? 0 : this.baseHeight - base;
    this.baseHeight = base;
    this.u.dt.value = Math.max(0, dt);
    const count = Math.min(stamps.count, work.capacity);
    this.upload(work.storage.value, stamps, count, base);
    this.u.count.value = count;
    void renderer.compute(work.pass);
    this.targets.commit(renderer);
    this.passes += 1;
    this.hold(true);
    this.window.setOn(true);
    this.show(this);
    return active;
  }

  private hold(on: boolean): void {
    if (on !== this.holds) reachNews.count += 1;
    this.holds = on;
  }

  /** Whether the frame's stamps differ from the last frame's (kept for the next comparison). */
  private differs(stamps: InteractionStamps): boolean {
    const n = stamps.count * STAMP_FLOATS;
    let same = this.last.count === stamps.count;
    for (let k = 0; same && k < n; k++) same = this.last.packed[k] === stamps.packed[k];
    if (same) return false;
    if (this.last.packed.length < n) this.last.packed = new Float32Array(n * 2);
    this.last.packed.set(stamps.packed.subarray(0, n));
    this.last.count = stamps.count;
    return true;
  }

  /** Whether what the field holds still changes at `now` (seconds, the clock `update` is given): a stamp moved, or a press is standing up again. */
  changing(now: number): boolean {
    return now <= this.settleUntil;
  }

  /** State texture A (velocity x, z, pressed amount, foot height), for another window's pass to read (the ripple field). */
  motionTexture(): THREE.Texture {
    return this.targets.read[0]!;
  }

  /** State texture B (top height, rate, how what is pressed lies: x, z), for another window's pass to read (fog's presence field). */
  spanTexture(): THREE.Texture {
    return this.targets.read[1]!;
  }

  /** The height the field's heights are kept relative to (null before its first pass). */
  get baseHeightM(): number | null {
    return this.baseHeight;
  }

  /** The most a vertex may be pushed now that stands up to `tall` metres over its foot and `across` beside it (what culling bounds grow by). */
  reach(tall: number, across: number): number {
    return this.isLive() || this.subjects?.isLive() === true ? mostBent(Math.max(0, tall), Math.max(0, across)) : 0;
  }

  /** GPU bytes the field holds (0 until its first pass). */
  bytes(): number {
    return this.targets.bytes() + this.work.bytes;
  }

  /** What the field holds now (diagnostics). */
  state(): { live: boolean; stamps: number; passes: number; centre: [number, number] | null; bytes: number } {
    return { live: this.isLive(), stamps: this.stampCount, passes: this.passes, centre: Number.isNaN(this.window.originX) ? null : this.window.centre(), bytes: this.bytes() };
  }

  /** Whether a program built for WebGL 2 (`webgl`) or WebGPU reads a bend at all. */
  reads(webgl: boolean): boolean {
    return !webgl || this.subjects !== null;
  }

  /** The uniform a program tests before its read: above 0 while something bends (the field, or WebGL 2's subjects). */
  liveFor(webgl: boolean): N {
    return webgl ? this.subjects!.live : this.live;
  }

  /**
   * The bend's offset (world) of a plant's vertex `v` whose stem's foot stands at `foot` (world), `ease` its rule's
   * `bendAway`, in the vertex stage; call it only where {@link liveFor} is on. What presses is read at the foot, so
   * a stem leans one way and by one amount. A WebGL 2 program reads the subjects' analytic push.
   */
  foliageOffset(foot: N, v: PlantVertex<N>, ease: N, webgl = false): N {
    const o = TSL_SCALAR_OPS;
    const bent = (p: PlantPress<N>): N => {
      const by = plantBendSteps(o, { ...p, amount: p.amount.mul(ease) }, v);
      return TSL.vec3(by.x, by.y, by.z);
    };
    if (webgl) return bent(this.subjects!.press(foot, v));
    const out = TSL.vec3(0).toVar();
    const uv = this.window.uvNode(TSL.vec2(foot.x, foot.z)).toVar();
    TSL.If(this.window.edgeNode(uv).greaterThan(1), () => {
      const here = this.motion.sample(uv).level(0).toVar();
      TSL.If(here.z.greaterThan(PRESSED_EPSILON), () => {
        const lain = this.span.sample(uv).level(0).toVar();
        out.assign(bent(plantPressSteps(o, { pressed: here.z, lx: lain.z, lz: lain.w, foot: here.w, top: lain.x }, foot.y.sub(this.base), v)));
      });
    });
    return out;
  }

  dispose(): void {
    this.work.dispose();
    this.targets.dispose();
  }

  /** The frame's first `count` stamps into the pass's storage, heights made relative. */
  private upload(attr: THREE.BufferAttribute, stamps: InteractionStamps, count: number, base: number): void {
    const dst = attr.array as Float32Array;
    const n = count * STAMP_FLOATS;
    dst.set(stamps.packed.subarray(0, n));
    for (let k = 0; k < count; k++) {
      dst[k * STAMP_FLOATS + 4]! -= base;
      dst[k * STAMP_FLOATS + 5]! -= base;
    }
    if (n > 0) {
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, n);
      attr.needsUpdate = true;
    }
  }

  private makePass(stamps: N): N {
    const T = INTERACTION_TEXELS;
    const readA = untransformedTexture(this.targets.read[0]!);
    const readB = untransformedTexture(this.targets.read[1]!);
    const [writeA, writeB] = this.targets.write;
    const { moved, dt, shift, count, origin } = this.u;
    return TSL.Fn(() => {
      const index = TSL.instanceIndex;
      const x = index.mod(T);
      const y = index.div(T);
      const texel = TSL.ivec2(x, y);
      const a = TSL.vec4(0).toVar();
      const b = TSL.vec4(0).toVar();
      const { source, inside } = scrolledSource(texel, TSL.ivec2(moved), T);
      // What the texel held, moved with the window and standing up again at its rate; entering texels start empty.
      TSL.If(inside, () => {
        const sa = readA.load(source).toVar();
        const sb = readB.load(source).toVar();
        const left = decaySteps(TSL_SCALAR_OPS, sa.z, sb.y, dt).toVar();
        const keep = TSL.select(sa.z.greaterThan(PRESSED_EPSILON), left.div(TSL.max(sa.z, PRESSED_EPSILON)), 0).toVar();
        a.assign(TSL.vec4(sa.xy.mul(keep), left, sa.w.add(shift)));
        b.assign(TSL.vec4(sb.x.add(shift), sb.y, sb.zw.mul(keep)));
      });
      const p = TSL.vec2(origin.x, origin.y).add(TSL.vec2(texel).add(0.5).mul(INTERACTION_CELL_M));
      TSL.Loop({ start: TSL.int(0), end: count, type: 'int', condition: '<' }, ({ i }: { i: N }) => {
        const s0 = stamps.element(i.mul(3)).toVar();
        const s1 = stamps.element(i.mul(3).add(1)).toVar();
        // Most stamps lie far from a texel: their box is all that is read for it.
        const ring = s1.z.add(INTERACTION_CELL_M * 2);
        const lo = TSL.min(s0.xy, s0.zw).sub(ring);
        const hi = TSL.max(s0.xy, s0.zw).add(ring);
        TSL.If(p.x.greaterThanEqual(lo.x).and(p.y.greaterThanEqual(lo.y)).and(p.x.lessThanEqual(hi.x)).and(p.y.lessThanEqual(hi.y)), () => {
          const s2 = stamps.element(i.mul(3).add(2));
          const st = stampSteps(TSL_SCALAR_OPS, p.x, p.y, { ax: s0.x, az: s0.y, bx: s0.z, bz: s0.w, radius: s1.z, strength: s1.w, before: s2.w });
          const value = st.value.toVar();
          TSL.If(value.greaterThan(a.z), () => {
            const lain = leanSteps(TSL_SCALAR_OPS, b.z, b.w, a.z, { ...st, value });
            const way = TSL.vec2(lain.x, lain.z).toVar();
            b.assign(TSL.vec4(s1.y, value.mul(s2.z), way));
            a.assign(TSL.vec4(s2.x, s2.y, value, s1.x));
          }).ElseIf(a.z.lessThan(PRESSED_EPSILON).and(st.d.lessThan(ring)), () => {
            // A ring past the press keeps the stamp's span, so a read between texels at its rim never mixes in an empty texel's heights.
            a.assign(TSL.vec4(a.x, a.y, a.z, s1.x));
            b.assign(TSL.vec4(s1.y, b.y, b.zw));
          });
        });
      });
      TSL.textureStore(writeA, TSL.uvec2(x, y), a);
      TSL.textureStore(writeB, TSL.uvec2(x, y), b);
    })().compute(T * T, [WORKGROUP]).setName('tl-interaction-field');
  }
}

const clampMove = (cells: number): number => Math.max(-INTERACTION_TEXELS - 1, Math.min(INTERACTION_TEXELS + 1, cells));
