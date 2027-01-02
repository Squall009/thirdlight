/**
 * One square of the key light's shadow (`cached-shadow.ts`): its static map, kept between frames, and what of the
 * dynamic map the views in it read.
 *
 * A frame of one picture has one square. The pictures of a split screen read the same one while their players are near
 * each other; for one seen from far off there is another, with a static map of its own (sun-squares.ts). The dynamic
 * map is one texture for all squares ({@link SharedShadow}): it is drawn for a square before the first picture that
 * reads it there, and again once a picture of another square was drawn.
 */
import * as THREE from 'three/webgpu';
import { LIGHT_LAYERS_ALL } from '@thirdlight/project-model';
import { FRAME_SHADOW_RESERVE_MS, frameArbiter, threadProfiler } from '@thirdlight/shared';

import { ShadowStandIn, ShadowUnderlay, PassShadowNode } from './cached-shadow-pass';
import { StaticPatcher, type StaticPatchPlan } from './cached-shadow-patch';
import { checkStaticCasters, LaterFrame, StaticMapSchedule } from './cached-shadow-schedule';
import {
  captureStaticPlacement,
  casterReaches,
  createStaticPlacementSnapshot,
  planStaticShift,
  planWholeSlices,
  StaticShiftChecker,
  type StaticShiftMode,
  type StaticShiftPlan,
  type StaticWholeSlicePlan,
} from './cached-shadow-shift';
import { wipeQuad, type DepthQuad } from './depth-quad';
import type { N } from './effects-tsl';
import { LeftOutDraws } from './left-out-draws';
import { objectLightLayers } from './light-layers';
import { perfMark } from './perf-marks';
import type { ChangeReach, StaticChangeSource, StaticShadowRevision } from './shadow-casters';
import { FOOTPRINT_PAD_M, FOOTPRINT_PAD_TEXELS, lookupAsideM, ViewFootprint } from './shadow-view-footprint';
import { MERGE_QUIET_MS } from './static-merge';

const WHOLE_STATIC_SLICES = 4;
const WHOLE_STATIC_SLICES_FAST = 8;
const STATIC_SLICE_HIGH_HZ_INTERVAL_MS = 10;
const STATIC_SLICE_FAST_INTERVAL_MS = 20;
const STATIC_SLICE_CONTINUE_MIN_MS = 8;
const STATIC_SLICE_CONTINUE_MAX_STEPS = 2;
const STATIC_SHIFT_SLICE_HEADROOM_MS = 4;
const STATIC_WHOLE_SLICE_COST_MS = 3.5;
const STATIC_DEFER_MIN_COST_MS = 2;

/** The turn between two frames (its cosine) past which a light jumped, and did not move. */
const JUMP_COS = Math.cos(THREE.MathUtils.degToRad(4));

interface PendingStaticSlice {
  readonly kind: 'whole' | 'shift';
  readonly wholePlan?: StaticWholeSlicePlan;
  readonly shiftPlan?: StaticShiftPlan;
  readonly shiftUnderlay?: ShadowUnderlay;
  nextIndex: number;
  readonly totalSlices: number;
  readonly prevDrawn: number;
  drawnTotal: number;
  readonly startRevision: number;
  readonly startChangeCount: number;
  elapsedMs: number;
}

/** The frame's look over the static map's casters for one that changed since it was drawn. */
const STATIC_CHECK_SPAN = threadProfiler.span('key light static map check', 'render');

/** The static map's centre moves in steps of this fraction of the shadow square's half side (it is drawn again at each step). */
export const STATIC_SHADOW_STEP = 0.5;

/** What a change must meet to draw the static map again (`STATIC_REACH_URL_PARAM`). */
export type StaticReachMode = 'sphere' | 'box' | 'square';

/** Metres round the dynamic square a waiting change counts as in it (its box is already grown for what reaches past it). */
const SQUARE_REACH_PAD_M = 1;

const _corner = new THREE.Vector3();

/**
 * Whether `sphere` (or `box`, when known) meets the side planes of an orthographic shadow `frustum` (planes 0–3:
 * across the light), grown by `pad` metres: the map's square, whatever the depth.
 */
export function meetsSquare(frustum: THREE.Frustum, sphere: THREE.Sphere, box: THREE.Box3 | null, pad: number): boolean {
  for (let i = 0; i < 4; i += 1) {
    const plane = frustum.planes[i]!;
    if (box === null) {
      if (plane.distanceToPoint(sphere.center) < -sphere.radius - pad) return false;
      continue;
    }
    const n = plane.normal;
    _corner.set(n.x > 0 ? box.max.x : box.min.x, n.y > 0 ? box.max.y : box.min.y, n.z > 0 ? box.max.z : box.min.z);
    if (plane.distanceToPoint(_corner) < -pad) return false;
  }
  return true;
}

/** Texels added round the static map beyond the step's reach (the dynamic square's own snapping moves it up to half a texel). */
const STATIC_SHADOW_PAD_TEXELS = 4;

/** What a light's shadow maps are drawn with, as its realization planned them (lighting.ts). */
export interface ShadowMaps {
  /** Square map side, texels, and half the side of the followed square, metres. */
  readonly mapSize: number;
  readonly halfExtent: number;
  readonly near: number;
  readonly far: number;
  /** The light's distance before the square's centre, metres. */
  readonly distance: number;
  readonly bias: number;
  readonly normalBias: number;
  /** The light layers whose casters the maps hold (the light's `shadowCasterMask`; absent: every layer). */
  readonly casters?: number;
}

const castersOf = (p: ShadowMaps): number => p.casters ?? LIGHT_LAYERS_ALL;
/** What casts into maps of `p` (null: every caster). */
export const castFilter = (p: ShadowMaps): ((o: THREE.Object3D) => boolean) | null => {
  const layers = castersOf(p);
  return layers === LIGHT_LAYERS_ALL ? null : (o) => (objectLightLayers(o) & layers) !== 0;
};

/** Whether maps of `a` and `b` have the same texels over the same square and depths. */
export const sameMaps = (a: ShadowMaps, b: ShadowMaps): boolean => a.mapSize === b.mapSize && a.halfExtent === b.halfExtent && a.near === b.near && a.far === b.far && a.distance === b.distance && castersOf(a) === castersOf(b);

/** The static map's side in texels and half side in metres for `p` (same texel size as the dynamic map). */
export function staticShadowSize(p: Pick<ShadowMaps, 'mapSize' | 'halfExtent'>): { mapSize: number; halfExtent: number; texel: number } {
  const texel = (2 * p.halfExtent) / p.mapSize;
  // Half the dynamic side, plus the camera's reach within a step, plus the pad (whole texels).
  const halfTexels = Math.ceil(p.mapSize / 2 + (p.mapSize / 2) * (STATIC_SHADOW_STEP / 2)) + STATIC_SHADOW_PAD_TEXELS;
  return { mapSize: halfTexels * 2, halfExtent: halfTexels * texel, texel };
}

/** What the squares of one light have together: the map receivers read with its pass, and what every map is drawn with. */
export interface SharedShadow {
  /** The light whose shadow the maps are (theirs has its intensity). */
  readonly light: THREE.DirectionalLight;
  /** What the maps are shown with (`CachedShadowNode.takes` changes it). */
  params: ShadowMaps;
  readonly dynamicLight: ShadowStandIn;
  dynamicNode: PassShadowNode | null;
  underlay: ShadowUnderlay | null;
  /** What empties a place of a static map before it is drawn again, and what it waits for (none: it can be drawn). */
  wipe: { readonly quad: DepthQuad; readonly lacks: LeftOutDraws } | null;
  reversedDepth: boolean;
  /** Whose square the dynamic map's stand-in light shines on, and whose part the dynamic map holds. */
  lit: ShadowSquare | null;
  drawn: ShadowSquare | null;
}

/** What a page's query decides of the maps. */
export interface ShadowSquareOptions {
  /** What a change reported where it happened must meet to draw the static map. */
  readonly reach: StaticReachMode;
  /**
   * Whether a step across the light shifts the previous static target (`on`, `off`, or bench-only `check`), and, `on`,
   * whether a change is drawn into it in its place alone.
   */
  readonly shift: StaticShiftMode;
  /** Whether the dynamic map is drawn where the views read it alone. */
  readonly view: boolean;
}

/** What a look over the static map found: the step that is a shift of it, and the places of it that are to be drawn again. */
interface Found {
  readonly shift: StaticShiftPlan | null;
  readonly patch: StaticPatchPlan | null;
}
const NOTHING_FOUND: Found = { shift: null, patch: null };

/** How a square comes to another light: its maps are as they were, drawn again whole, or drawn beside the shown ones by now. */
type Way = 'kept' | 'again' | 'beside';

export class ShadowSquare {
  /** The pictures that read it (none told: whichever camera draws is alone in it). */
  cameras: readonly THREE.Camera[] = [];
  /** The static map: null before the first program. */
  staticNode: PassShadowNode | null = null;
  readonly staticLight = new ShadowStandIn('static shadow');
  /** Map draws in this frame and since it was made, and what the static map's shifts drew. */
  readonly counts = { static: 0, dynamic: 0 };
  readonly totals = { static: 0, dynamic: 0, strips: 0, casters: 0 };
  /** Where and along what the static map was last placed, and whether it must be drawn again. */
  readonly schedule: StaticMapSchedule;
  /** The static map's size and depth reach as it is drawn next. */
  private staticSize: { mapSize: number; halfExtent: number; texel: number };
  /** The static map's depth reach beyond the dynamic one's (its centre is up to half a step off along the light). */
  private depthPad = 0;
  /** Where the dynamic square lies, and along what the light was last followed: where it is seen to shine. */
  private readonly centre = new THREE.Vector3();
  private readonly shone = new THREE.Vector3(Number.NaN, 0, 0);
  private shiftUnderlay: ShadowUnderlay | null = null;
  private shiftChecker: StaticShiftChecker | null = null;
  private readonly lastPlacement = createStaticPlacementSnapshot();
  private drawnRevision = -1;
  private drawnBy: unknown = null;
  /** The frame the static map was last looked after in, and the one the dynamic map was last drawn in for this square. */
  private steppedIn = -1;
  private drawnIn = -1;
  /** What each view the dynamic map was last drawn for reads of it (the first of `kept`; null: it was drawn whole). */
  private views: ViewFootprint[] | null = null;
  private readonly footprints: ViewFootprint[] = [];
  private readonly footprintsNow: ViewFootprint[] = [];
  /** The dynamic pass met a static caster the static map lacks. */
  private missed = false;
  private readonly tmp = new THREE.Vector3();
  private readonly reachSphere = new THREE.Sphere();
  private readonly reachBox = new THREE.Box3();
  private reachFrustum: THREE.Frustum | null = null;
  private readonly staticOutside = new Set<THREE.Object3D>();
  private staticDrawCount = 0;
  private readonly outsideState = { rev: -1, changes: -1, draws: -1 };
  private readonly withinFrom = new Set<StaticChangeSource>();
  private pendingSlice: PendingStaticSlice | null = null;
  /** The light another static map is being drawn for beside the shown one, and its slices once all are drawn ({@link canTake}). */
  private ahead: { readonly params: ShadowMaps; readonly direction: THREE.Vector3; drawn: PendingStaticSlice | null } | null = null;
  private way: Way = 'kept';
  /** Nothing in the pictures is shaded by these maps yet: the dynamic one waits for the static one. */
  unseen = false;
  /** The drawn static map's reach, while {@link ahead} moves the stand-in that has it. */
  private readonly drawnFrustum = new THREE.Frustum();
  /** The static map's drawings that can wait for a frame with time left: those of all of it, and those of places in it. */
  private readonly whole = new LaterFrame(STATIC_DEFER_MIN_COST_MS);
  private readonly places = new LaterFrame();
  /** Where the static map is drawn again for a change that lies there, if it can be ({@link canPatch}), and what it lacks. */
  private readonly patcher: StaticPatcher;

  /** `revision`: the static casters' changes as this square alone takes and forgets them. */
  constructor(
    private readonly shared: SharedShadow,
    private readonly revision: StaticShadowRevision,
    turnDegrees: number,
    private readonly opts: ShadowSquareOptions,
  ) {
    this.staticSize = staticShadowSize(shared.params);
    this.schedule = new StaticMapSchedule(turnDegrees);
    this.patcher = new StaticPatcher(revision);
    this.sizeStatic(shared.params);
  }

  /** Make the static map and its pass, if they are not there (`builder`: of a program that reads the shadow). */
  make(builder: N): void {
    if (this.staticNode === null) {
      const s = new PassShadowNode(this.staticLight, this.staticLight.shadow, true);
      this.staticNode = s;
      s.awaited = this.patcher.lacking;
      this.revision.setDrawnCheck((o) => s.drawnWith.has(o), this.reaches, { stands: (o) => s.drawnWith.stands(o), leaves: (o, out) => s.leaves(o, out) });
      s.casters.reach = this.reaches;
      // What stands for now goes into the map where a place of it can be drawn again alone once it does not.
      const { standing } = this.revision;
      if (standing !== null && this.opts.reach === 'square' && this.opts.shift === 'on') {
        s.casters.stands = (o) => standing.stands(o);
        s.casters.levelsOf = (o) => standing.levelsOf(o);
      }
      this.filterStatic();
      this.schedule.due('other');
    }
    this.staticNode.ensureTarget(builder);
  }

  /** One that stood for a while casts otherwise than it was drawn. */
  private readonly strays = (o: THREE.Object3D): void => {
    this.revision.standing?.stirs(o);
    this.revision.strayed(o);
  };

  /** Whether a static caster casts from the static map. */
  private readonly holdsStatic = (o: THREE.Object3D): boolean => this.staticNode?.drawnWith.stands(o) === true;

  /** Whether a caster lies where the static map reaches (a pass looks its frustum up once: {@link reachFrustum}). */
  private readonly reaches = (o: THREE.Object3D): boolean => casterReaches(o, this.meetsReach, this.boxMeetsReach, this.reachSphere, this.reachBox);
  private readonly meetsReach = (sp: THREE.Sphere): boolean => (this.reachFrustum ?? this.staticLight.shadow.getFrustum()).intersectsSphere(sp);
  private readonly boxMeetsReach = (box: THREE.Box3): boolean => (this.reachFrustum ?? this.staticLight.shadow.getFrustum()).intersectsBox(box);

  /**
   * Whether these maps can show a light of `params` that shines along `direction` in this frame (`CachedShadowNode.takes`);
   * {@link take} then lets them. While they cannot, the static map they need is drawn beside the shown one.
   */
  canTake(params: ShadowMaps, direction: THREE.Vector3, shown: boolean, atOnce: boolean): boolean {
    const holds = this.lastPlacement.valid;
    const beside = !atOnce && (holds || !shown) && this.staticNode?.shadowMap != null && frameArbiter.inFrame && frameArbiter.intervalMs !== null && this.opts.shift !== 'check';
    if (sameMaps(params, this.shared.params) && (holds ? this.shone.dot(direction) >= JUMP_COS : !beside)) this.way = 'kept';
    else if (!beside) this.way = 'again';
    else {
      const a = this.ahead;
      if (a === null || !sameMaps(a.params, params)) this.placeStatic({ params, direction: direction.clone(), drawn: null });
      if (a === null || this.ahead !== a || a.drawn === null) return false;
      this.way = 'beside';
    }
    return true;
  }

  /** The maps are those of the light last asked for from here on ({@link SharedShadow.params} are its). A light that jumped on since its map was begun shines along `direction` as the map does. */
  take(direction: THREE.Vector3): void {
    if (this.way === 'again') this.forget();
    else if (this.ahead !== null) {
      // Back to the shown one before the next was there.
      if (this.way === 'kept') return this.placeStatic(null);
      const { drawn, direction: along } = this.ahead;
      if (along.dot(direction) < JUMP_COS) direction.copy(along);
      this.ahead = null;
      this.filterStatic();
      // What the last frame's dynamic pass met without a place in the static map was looked for in the one before.
      this.missed = false;
      this.commitSlices(drawn!, this.staticNode!);
    }
  }

  /** A static map begun for a light that shines another way by now is begun again (nothing it shades is seen yet). */
  turnAhead(direction: THREE.Vector3): void {
    if (this.ahead !== null && this.ahead.direction.dot(direction) < JUMP_COS) this.placeStatic({ params: this.ahead.params, direction: direction.clone(), drawn: null });
  }

  /** Both maps are drawn again, whole, as they are asked for from here on. */
  forget(): void {
    this.placeStatic(null);
    this.lastPlacement.valid = false;
    this.staticDrawCount += 1;
    this.revision.markDrawnUpdated();
  }

  /** The static map drawn from here on is `ahead`'s (null: the shown light's again), placed at the next follow. */
  private placeStatic(ahead: ShadowSquare['ahead']): void {
    this.cancelPendingSlice();
    this.ahead = ahead;
    this.sizeStatic(ahead?.params ?? this.shared.params);
    this.filterStatic();
    this.schedule.forget();
  }

  /** Whether another static map is being drawn beside the shown one: casters of both are drawn from. */
  get changing(): boolean {
    return this.ahead !== null;
  }

  /** Place the maps for this frame (`CachedShadowNode.follow`). */
  follow(point: THREE.Vector3, centre: THREE.Vector3, direction: THREE.Vector3): void {
    this.shone.copy(direction);
    this.centre.copy(centre);
    if (this.shared.lit === this) this.shared.lit = null;
    const a = this.ahead;
    // Drawn for another light, and not shown before the next frame: it stays where it was drawn.
    if (a !== null && a.drawn !== null) return;
    const p = a?.params ?? this.shared.params;
    const sc = this.schedule;
    if (this.pendingSlice !== null) {
      if (point.distanceTo(sc.centre) < this.staticSize.halfExtent) return;
      this.cancelPendingSlice();
    }
    const step = p.halfExtent * STATIC_SHADOW_STEP;
    // A whole number of texels, so the static grid lines up with the dynamic one.
    const texelStep = Math.max(1, Math.round(step / this.staticSize.texel)) * this.staticSize.texel;
    if (sc.follow(point, a?.direction ?? direction, texelStep, this.opts.reach === 'sphere')) this.staticLight.place(sc.centre, sc.direction, p.distance + this.depthPad);
  }

  /** The dynamic map's stand-in light shines on this square from here on. */
  light(): void {
    const { shared } = this;
    if (shared.lit === this) return;
    shared.lit = this;
    shared.dynamicLight.place(this.centre, this.shone, shared.params.distance);
  }

  private cancelPendingSlice(): void {
    if (this.pendingSlice === null) return;
    this.pendingSlice = null;
    this.staticNode?.resetSpareSlice();
  }

  /** `CachedShadowNode.coverHalf`. */
  coverHalf(): number {
    const { halfExtent } = this.shared.params;
    return Math.max(halfExtent, this.staticSize.halfExtent + halfExtent * STATIC_SHADOW_STEP);
  }

  /** The static map's stand-in, sized for `p`. */
  private sizeStatic(p: ShadowMaps): void {
    this.staticSize = staticShadowSize(p);
    this.depthPad = p.halfExtent * (STATIC_SHADOW_STEP / 2) + this.staticSize.texel;
    this.staticLight.size(this.staticSize.mapSize, this.staticSize.halfExtent, p.near, p.far + 2 * this.depthPad);
  }

  /** The static map takes the casters of the light it is drawn for next. */
  private filterStatic(): void {
    if (this.staticNode !== null) this.staticNode.casters.allows = castFilter(this.ahead?.params ?? this.shared.params);
  }

  /** Draw the static map again on the next frame (a new renderer, settings changed), one in slices from its start: those drawn hold what was before. */
  invalidate(): void {
    this.cancelPendingSlice();
    if (this.ahead !== null) this.ahead.drawn = null;
    this.schedule.due('other');
  }

  /** The static casters' changes since the last frame are looked at (`CachedShadowNode.roll`). */
  roll(): void {
    this.counts.static = this.counts.dynamic = 0;
    if (this.pendingSlice !== null) return;
    const frustum = this.staticLight.shadow.getFrustum();
    const mode = this.opts.reach;
    const reach: ChangeReach = (s, box) => (box !== null && mode !== 'sphere' ? frustum.intersectsBox(box) : frustum.intersectsSphere(s));
    const later: ChangeReach | undefined = mode !== 'square' ? undefined : () => true;
    // Static casters that arrived within reach wait (casting through the dynamic map) until they have been quiet a while.
    if (this.revision.settle(reach, this.revision.now(), MERGE_QUIET_MS)) {
      this.schedule.dueWithin(['set arrived']);
      // What the dynamic pass met waiting for the map were the arrivals: they are drawn now.
      this.missed = false;
    }
    const from = this.withinFrom;
    from.clear();
    if (this.revision.drain(reach, from, later)) this.schedule.dueWithin(from);
  }

  /** Nothing is drawn: what changes is in the map that is drawn once it is asked for again. */
  rest(): void {
    this.counts.static = this.counts.dynamic = 0;
    this.revision.drain(null);
  }

  /** Before a picture of this square draws the first thing that reads the shadow: the static map as far as it is due, once a frame, and the dynamic one where the pictures read it. */
  before(frame: N): void {
    this.step(frame);
    if (this.unseen) return;
    if (this.shared.drawn === this && this.drawnIn === frame.frameId && this.shows(frame.camera)) return;
    this.drawDynamic(frame);
  }

  /** Whether the dynamic map as this square last drew it holds what `camera` reads of it. */
  private shows(camera: THREE.Camera): boolean {
    if (this.views === null) return true;
    for (const v of this.views) if (v.isFor(camera)) return true;
    return false;
  }

  /** Which kept changes the pictures can see where the maps stand this frame: those within the static map's reach that the dynamic square takes texels from, but for what `shiftPlan` draws. */
  private seen(shiftPlan: StaticShiftPlan | null): ChangeReach {
    const frustum = this.staticLight.shadow.getFrustum();
    this.light();
    const square = this.shared.dynamicLight.shadow.getFrustum();
    return (sp, box) => {
      if (shiftPlan !== null && shiftPlan.changeWhollyInStrips(sp, box)) return false;
      return (box !== null ? frustum.intersectsBox(box) : frustum.intersectsSphere(sp)) && meetsSquare(square, sp, box, SQUARE_REACH_PAD_M);
    };
  }

  /** The kept changes that are {@link seen} draw the static map again. */
  private squareTakes(shiftPlan: StaticShiftPlan | null): void {
    const from = this.withinFrom;
    from.clear();
    if (this.revision.meets(this.seen(shiftPlan), from)) this.schedule.dueWithin(from);
  }

  /** The kept changes that are {@link seen} are drawn into the static map where they lie: the places of it to draw now (null: none, or all of it is due). */
  private squarePatches(): StaticPatchPlan | null {
    const from = this.withinFrom;
    from.clear();
    const next = this.patcher.next(this.lastPlacement, this.seen(null), this.centre, from, this.places.waits);
    if (next !== 'whole') return next;
    this.schedule.dueWithin(from);
    return null;
  }

  /** Whether a part of the static map can be drawn again by itself: there is a map, and what empties a place of it. */
  private canPatch(renderer: object, s: PassShadowNode): boolean {
    if (this.opts.reach !== 'square' || this.opts.shift !== 'on' || !this.lastPlacement.valid || this.ahead !== null) return false;
    const { shared } = this;
    if (shared.wipe === null) {
      shared.wipe = { quad: wipeQuad('static shadow wipe', shared.reversedDepth), lacks: new LeftOutDraws() };
      s.warmQuad(renderer, shared.wipe.quad, shared.wipe.lacks);
    }
    const { lacks } = shared.wipe;
    return !lacks.any() || lacks.ready();
  }

  /** Line the underlay up for this frame: the shown static map, its texel under each dynamic one, and the depth moved between their ranges. */
  private alignUnderlay(u: ShadowUnderlay, s: PassShadowNode): void {
    const { dynamicLight, params } = this.shared;
    const dc = dynamicLight.shadow.camera;
    const lp = this.lastPlacement;
    const size = lp.valid ? lp.size : this.staticSize.mapSize;
    const half = params.mapSize / 2;
    const p = lp.valid
      ? this.tmp.copy(dynamicLight.target.position).applyMatrix4(lp.viewProjection)
      : this.tmp.copy(dynamicLight.target.position).project(this.staticLight.shadow.camera);
    u.setSource(s.shadowMap!.depthTexture as THREE.DepthTexture);
    u.setSize(size);
    u.offset.value.set(Math.round(((p.x + 1) / 2) * size - half), Math.round(((1 - p.y) / 2) * size - half));
    const dir = lp.valid ? lp.direction : this.schedule.direction;
    const pos = lp.valid ? lp.position : this.staticLight.position;
    const near = lp.valid ? lp.near : this.staticLight.shadow.camera.near;
    const far = lp.valid ? lp.far : this.staticLight.shadow.camera.far;
    const k = pos.dot(dir) - dynamicLight.position.dot(dir);
    u.scale.value = (far - near) / (dc.far - dc.near);
    u.shift.value = (near - dc.near + k) / (dc.far - dc.near);
  }

  private advancePendingSlice(frame: N, s: PassShadowNode, pending: PendingStaticSlice): void {
    perfMark('tl:shadow:static');
    this.reachFrustum = this.staticLight.shadow.getFrustum();
    const interval = frameArbiter.intervalMs;
    let steps = 0;
    while (pending.nextIndex < pending.totalSlices) {
      const idx = pending.nextIndex;
      const t0 = performance.now();
      const drawn = pending.kind === 'whole'
        ? s.renderSliceIntoSpare(frame, { kind: 'whole', plan: pending.wholePlan!, sliceIndex: idx, clear: idx === 0 })
        : s.renderSliceIntoSpare(frame, { kind: 'shift', plan: pending.shiftPlan!, underlay: pending.shiftUnderlay!, stripIndex: idx, drawOverlap: idx === 0 });
      pending.elapsedMs += performance.now() - t0;
      pending.drawnTotal += drawn;
      pending.nextIndex += 1;
      steps += 1;
      if (pending.nextIndex >= pending.totalSlices) break;
      const rem = frameArbiter.remainingMs(performance.now(), FRAME_SHADOW_RESERVE_MS);
      if (interval === null || interval <= STATIC_SLICE_FAST_INTERVAL_MS || rem === null || rem < STATIC_SLICE_CONTINUE_MIN_MS || steps >= STATIC_SLICE_CONTINUE_MAX_STEPS) break;
    }
    if (pending.nextIndex < pending.totalSlices) return;
    this.pendingSlice = null;
    this.whole.drawn(pending.elapsedMs);
    this.missed = false;
    // Drawn for a light that jumped: it takes the map with the next frame ({@link take}), not amid this one's draws.
    if (this.ahead !== null) this.ahead.drawn = pending;
    else this.commitSlices(pending, s);
  }

  /** The spare target `pending`'s slices were drawn into is the static map from here on. */
  private commitSlices(pending: PendingStaticSlice, s: PassShadowNode): void {
    const clean = this.revision.value === pending.startRevision && this.revision.changeCount === pending.startChangeCount;
    if (pending.kind === 'shift') {
      const plan = pending.shiftPlan!;
      s.commitShiftSpare(plan, pending.prevDrawn, pending.drawnTotal);
      if (clean) this.revision.mapShifted((sp, box) => plan.changeWhollyInStrips(sp, box));
      this.totals.strips += plan.strips.length;
      this.totals.casters += s.shiftCasters;
    } else {
      s.commitWholeSpare(pending.drawnTotal);
      if (clean) this.revision.mapDrawn();
      this.drawnRevision = pending.startRevision;
    }
    this.staticDrawn(pending.kind === 'shift');
  }

  /** The static map was drawn, or shifted, as it is placed now. */
  private staticDrawn(shifted: boolean): void {
    const { lacking } = this.patcher;
    if (!shifted) lacking.clear();
    const { partly } = this.staticNode!;
    for (const o of partly) lacking.add(o);
    partly.length = 0;
    this.staticDrawCount += 1;
    this.revision.markDrawnUpdated();
    captureStaticPlacement(this.lastPlacement, this.staticLight.target.position, this.staticLight.position, this.schedule.direction, this.staticSize.mapSize, this.staticLight.shadow.camera);
    this.counts.static += 1;
    this.totals.static += 1;
    this.schedule.drawn(shifted);
  }

  /** The static map as far as it is due in this frame, once in it: drawn, shifted, a slice of either, or looked over for a change. */
  step(frame: N): void {
    const s = this.staticNode;
    if (s === null || s.shadowMap === null || this.steppedIn === frame.frameId) return;
    this.steppedIn = frame.frameId;
    const { renderer } = frame;
    const { intensity } = this.shared.light.shadow;
    this.staticLight.shadow.intensity = intensity;
    this.shared.dynamicLight.shadow.intensity = intensity;
    if (renderer !== this.drawnBy) {
      this.cancelPendingSlice();
      this.schedule.due('other');
      // Its first map is drawn beside the frames: there is none to wait for.
      if (this.ahead !== null && this.drawnBy === null) this.drawnBy = renderer;
    }
    if (this.pendingSlice !== null) {
      this.advancePendingSlice(frame, s, this.pendingSlice);
      return;
    }
    if (this.ahead?.drawn != null) return;
    // A static caster the map misses is drawn by the dynamic pass meanwhile; while changes are held it waits for their one redraw.
    threadProfiler.begin(STATIC_CHECK_SPAN);
    const { shift, patch } = renderer === this.drawnBy ? this.lookOver(renderer, s) : NOTHING_FOUND;
    threadProfiler.end(STATIC_CHECK_SPAN);
    this.missed = false;
    if (this.schedule.pending) this.drawStatic(frame, s, shift);
    else if (patch !== null || (this.patcher.on && !this.revision.holding && this.patcher.adds(false, this.places.waits))) this.drawPlaces(frame, s, patch);
  }

  /** What makes the static map due: a change kept for where it now stands, a caster that changed. The shift that brings it here, if one does; and the places of it alone that are to be drawn, if it is not due. */
  private lookOver(renderer: object, s: PassShadowNode): Found {
    let shiftPlan: StaticShiftPlan | null = null;
    let patch: StaticPatchPlan | null = null;
    if (this.opts.shift !== 'off' && this.schedule.canShift) {
      const sc = this.staticLight.shadow.camera;
      const result = planStaticShift({
        size: this.staticSize.mapSize,
        halfExtent: this.staticSize.halfExtent,
        near: sc.near,
        far: sc.far,
        depthPad: 1e-3,
        prev: this.lastPlacement,
        nextCentre: this.staticLight.target.position,
        nextPosition: this.staticLight.position,
        nextViewMatrixInverse: sc.matrixWorldInverse,
      });
      if (result.eligible) shiftPlan = result.plan;
    }
    const { stands } = s.casters;
    if (stands !== null) s.drawnWith.lookAtStanding(stands, this.strays);
    this.patcher.on = this.canPatch(renderer, s);
    if (this.opts.reach === 'square' && !this.revision.holding) {
      if (!this.patcher.on) this.squareTakes(shiftPlan);
      // Else a step is drawn by itself: what changed is looked for where it lies after it.
      else if (!this.schedule.pending) patch = this.squarePatches();
    }
    checkStaticCasters(this.schedule, this.revision, this.drawnRevision, this.missed, s.drawnWith, s.casters);
    // The casters it was drawn without can be drawn now; the dynamic map leaves them to it, so nothing else shows them.
    if (s.leftOut.ready()) {
      s.leftOut.clear();
      this.schedule.due('missed');
    }
    return { shift: shiftPlan, patch };
  }

  /** The place `plan` names is drawn again in the static map (null: none is), and what it lacks is drawn over what is in it: nothing else of it is drawn. */
  private drawPlaces(frame: N, s: PassShadowNode, plan: StaticPatchPlan | null): void {
    perfMark('tl:shadow:static');
    const t0 = performance.now();
    this.reachFrustum = this.staticLight.shadow.getFrustum();
    const { lacking } = this.patcher;
    if (plan !== null) {
      this.patcher.adds(true);
      for (const o of s.drawPatch(frame, plan, this.shared.wipe!.quad)) lacking.add(o);
      this.schedule.patched(this.withinFrom);
    }
    for (const o of lacking) if (s.drawnWith.has(o)) lacking.delete(o);
    if (lacking.size > 0) {
      s.drawAdded(frame, lacking);
      this.schedule.added();
      lacking.clear();
    }
    this.places.drawn(performance.now() - t0);
    this.staticDrawCount += 1;
    this.revision.markDrawnUpdated();
    this.counts.static += 1;
    this.totals.static += 1;
  }

  /** The static map is due: drawn now, begun in slices, or put off a few frames where only casters changed and the frame has no time left. */
  private drawStatic(frame: N, s: PassShadowNode, shiftPlan: StaticShiftPlan | null): void {
    const { renderer } = frame;
    if (this.lastPlacement.valid && this.opts.shift !== 'check' && this.schedule.changeOnly && this.whole.waits()) return;
    const rem = frameArbiter.remainingMs(performance.now(), FRAME_SHADOW_RESERVE_MS);
    const interval = frameArbiter.intervalMs;
    const canSlice = frameArbiter.inFrame && interval !== null && (this.lastPlacement.valid || this.ahead !== null) && this.opts.shift !== 'check' && renderer === this.drawnBy;
    if (shiftPlan !== null && this.schedule.canShift) {
      const shiftUnderlay = (this.shiftUnderlay ??= new ShadowUnderlay(s.shadowMap!.depthTexture as THREE.DepthTexture, this.staticSize.mapSize, this.shared.reversedDepth));
      if (canSlice && shiftPlan.strips.length > 1 && (interval <= STATIC_SLICE_FAST_INTERVAL_MS || (rem ?? Number.POSITIVE_INFINITY) < STATIC_SHIFT_SLICE_HEADROOM_MS)) {
        s.prepareShiftUnderlay(shiftPlan, shiftUnderlay);
        this.beginSlices(frame, s, { kind: 'shift', shiftPlan, shiftUnderlay, totalSlices: shiftPlan.strips.length, prevDrawn: s.drawn });
        return;
      }
      // The static map drawn again (measurements line it up with the frames: a large map is a GPU frame's worth).
      perfMark('tl:shadow:static');
      this.reachFrustum = this.staticLight.shadow.getFrustum();
      const t0 = performance.now();
      s.drawShift(frame, shiftPlan, shiftUnderlay);
      this.whole.drawn(performance.now() - t0);
      this.revision.mapShifted((sp, box) => shiftPlan.changeWhollyInStrips(sp, box));
      this.totals.strips += shiftPlan.strips.length;
      this.totals.casters += s.shiftCasters;
      this.staticDrawn(true);
      if (this.opts.shift === 'check') this.checkShift(frame, s);
      return;
    }
    if (this.opts.reach !== 'sphere' && this.schedule.recenterAlong()) {
      this.staticLight.place(this.schedule.centre, this.schedule.direction, (this.ahead?.params ?? this.shared.params).distance + this.depthPad);
    }
    if (canSlice && (this.ahead !== null || interval <= STATIC_SLICE_FAST_INTERVAL_MS || this.whole.ms > STATIC_WHOLE_SLICE_COST_MS)) {
      const sc = this.staticLight.shadow.camera;
      s.resetSpareSlice();
      const slices = interval !== null && interval <= STATIC_SLICE_HIGH_HZ_INTERVAL_MS ? WHOLE_STATIC_SLICES_FAST : WHOLE_STATIC_SLICES;
      const wholePlan = planWholeSlices(this.staticSize.mapSize, this.staticSize.halfExtent, sc.near, sc.far, sc.matrixWorldInverse, slices);
      this.beginSlices(frame, s, { kind: 'whole', wholePlan, totalSlices: wholePlan.slices.length, prevDrawn: 0 });
      return;
    }
    perfMark('tl:shadow:static');
    this.reachFrustum = this.staticLight.shadow.getFrustum();
    const t0 = performance.now();
    s.draw(frame);
    this.whole.drawn(performance.now() - t0);
    this.revision.mapDrawn();
    this.drawnRevision = this.revision.value;
    this.drawnBy = renderer;
    this.staticDrawn(false);
    this.patcher.on = this.canPatch(renderer, s);
  }

  /** The static map is drawn into its spare target a slice at a time, from this frame on. */
  private beginSlices(frame: N, s: PassShadowNode, of: Pick<PendingStaticSlice, 'kind' | 'wholePlan' | 'shiftPlan' | 'shiftUnderlay' | 'totalSlices' | 'prevDrawn'>): void {
    const pending: PendingStaticSlice = { ...of, nextIndex: 0, drawnTotal: 0, startRevision: this.revision.value, startChangeCount: this.revision.changeCount, elapsedMs: 0 };
    this.pendingSlice = pending;
    this.advancePendingSlice(frame, s, pending);
  }

  /** Bench only: the shifted map against one drawn whole. */
  private checkShift(frame: N, s: PassShadowNode): void {
    const { renderer } = frame;
    // `StaticShiftChecker` calls `QuadMesh.render`, which overwrites `frame.scene` and `frame.camera` on the shared `NodeFrame`.
    const checker = (this.shiftChecker ??= new StaticShiftChecker());
    const size = this.staticSize.mapSize;
    const savedScene = frame.scene;
    const savedCamera = frame.camera;
    const captured = checker.captureShifted(renderer, s.shadowMap!.depthTexture as THREE.DepthTexture, size);
    frame.scene = savedScene;
    frame.camera = savedCamera;
    if (!captured) return;
    this.reachFrustum = this.staticLight.shadow.getFrustum();
    const whole = s.drawCheckWhole(frame);
    if (whole === null) return;
    const sc = this.staticLight.shadow.camera;
    checker.compareWhole(renderer, whole.depthTexture as THREE.DepthTexture, size, sc.far - sc.near);
    frame.scene = savedScene;
    frame.camera = savedCamera;
  }

  /** What of the dynamic map is read by the views it is drawn for: those of the pictures in this square, or `camera`'s alone where it is none of them (null: all of it). */
  private readBy(camera: THREE.Camera): ViewFootprint[] | null {
    if (!this.opts.view) return null;
    const { mapSize, halfExtent, normalBias } = this.shared.params;
    const map = this.shared.dynamicLight.shadow.camera as THREE.OrthographicCamera;
    const pad = FOOTPRINT_PAD_M + lookupAsideM() + Math.abs(normalBias) + (FOOTPRINT_PAD_TEXELS * 2 * halfExtent) / mapSize;
    const of = this.cameras.includes(camera) ? this.cameras.length : 1;
    const now = this.footprintsNow;
    now.length = 0;
    for (let i = 0; i < of; i += 1) {
      const f = (this.footprints[i] ??= new ViewFootprint());
      if (!f.place(of === 1 ? camera : this.cameras[i]!, map, pad)) return null;
      now.push(f);
    }
    return now;
  }

  /** Draw the dynamic map for the views that read it here. */
  private drawDynamic(frame: N): void {
    const { shared } = this;
    const s = this.staticNode!;
    const d = shared.dynamicNode!;
    const { casters } = d;
    this.light();
    const views = (this.views = casters.views = this.readBy(frame.camera));
    // An empty static map has nothing to copy (a scene with no static casters draws the dynamic map alone).
    const u = shared.underlay;
    if (u !== null && s.drawn > 0 && (views === null || views.some((v) => v.count > 0))) {
      this.alignUnderlay(u, s);
      u.cover(views);
      d.underlay = u.mesh;
    } else d.underlay = null;
    const os = this.outsideState;
    if (os.rev !== this.revision.value || os.changes !== this.revision.changeCount || os.draws !== this.staticDrawCount) {
      this.staticOutside.clear();
      os.rev = this.revision.value;
      os.changes = this.revision.changeCount;
      os.draws = this.staticDrawCount;
    }
    casters.held = this.holdsStatic;
    casters.holding = s.drawnWith;
    casters.stands = s.casters.stands;
    casters.reach = this.reaches;
    casters.outside = this.pendingSlice === null && this.ahead === null ? this.staticOutside : null;
    d.staticDrawnWith = s.drawnWith;
    // A static caster the map lacks is asked for where the shown map lies, not where the next is being drawn.
    const camera = this.staticLight.shadow.camera as THREE.OrthographicCamera & { reversedDepth?: boolean };
    this.reachFrustum = this.ahead === null ? this.staticLight.shadow.getFrustum() : this.drawnFrustum.setFromProjectionMatrix(this.lastPlacement.viewProjection, camera.coordinateSystem, camera.reversedDepth === true);
    casters.missed = false;
    d.draw(frame);
    // What the static map lacks is drawn over what is in it in a while; while nothing can be, it is drawn again whole.
    if (this.patcher.on) for (const o of casters.lacking) this.patcher.lacking.add(o);
    else this.missed ||= casters.missed;
    shared.drawn = this;
    this.drawnIn = frame.frameId;
    this.counts.dynamic += 1;
    this.totals.dynamic += 1;
  }

  /** The share of the dynamic map its views read at its last drawing (1: the whole map). */
  get viewShare(): number {
    if (this.views === null) return 1;
    let share = 0;
    for (const v of this.views) share += v.share;
    return Math.min(1, share);
  }

  /** The bench's comparison of shifts ({@link checkShift}). */
  shiftChecks(): ReturnType<StaticShiftChecker['counts']> | null {
    return this.shiftChecker?.counts() ?? null;
  }

  dispose(): void {
    this.cancelPendingSlice();
    this.ahead = null;
    this.staticNode?.dispose();
    this.staticNode = null;
    this.shiftUnderlay?.dispose();
    this.shiftUnderlay = null;
    this.shiftChecker?.dispose();
    this.shiftChecker = null;
    this.reachFrustum = null;
    this.staticOutside.clear();
    this.revision.setDrawnCheck(null);
    this.staticDrawCount += 1;
    this.lastPlacement.valid = false;
    this.schedule.due('other');
    if (this.shared.lit === this) this.shared.lit = null;
    if (this.shared.drawn === this) this.shared.drawn = null;
  }
}
