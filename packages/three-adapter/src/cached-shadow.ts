/**
 * The key light's shadow as a cached static map with a dynamic map on top
 * (HDRP's mixed cached shadows, Unreal's static/dynamic split).
 *
 * Most casters never move, yet three draws every caster into the sun's shadow
 * map every frame (the village class: 426 shadow draws a frame against 197 in
 * the view). Here the light's shadow is one node over two maps:
 *
 * - the **static map** draws only static casters (`shadow-casters.ts`), and
 *   only when what it shows changed (a change anywhere, or one within its
 *   reach; a caster's material changed in place or swapped, or a caster no
 *   longer static), its region stepped, the light turned past the quality
 *   tier's `staticShadowTurnDeg` (a moving sun redraws it at each such
 *   step, not every frame: {@link StaticMapSchedule}), or a new renderer
 *   draws it. Where the maps reach past the houses (`sunReachesFar`), what may
 *   move and has stood for a while is in it as well (a furnished town has
 *   hundreds of doors, crates and panes), until it moves: the place it stood
 *   in is then drawn again without it;
 * - the **dynamic map** is drawn every frame: first the static map's depths
 *   copied in (`ShadowUnderlay`), then every other caster on top, so the map
 *   holds the nearer of the two at each texel. Both only where the views the
 *   frame draws read the map (`shadow-view-footprint.ts`: about a third of
 *   it in a street view; the copy alone is a write to every texel), so the
 *   map holds those views' parts and is drawn again for another view;
 * - the receiver samples the dynamic map only, as it would the single map:
 *   the same filter taps per pixel as an uncached shadow (sampling both maps
 *   and taking the darker cost the village class 0.35 ms a frame of GPU time).
 *
 * Regions: the dynamic map follows the camera square by square of texels, as
 * the single map did. The static map cannot follow that closely without being
 * drawn every frame the camera moves, so its centre moves in steps of
 * {@link STATIC_SHADOW_STEP} of the square's half side, and it is that much
 * larger (same texel size, so the same shadow edges): wherever the camera is
 * within its step, the followed square lies inside the static map. Both grids
 * are whole texels in the light's frame, so static and dynamic texels line up.
 *
 * Each map is a three `ShadowNode` of a stand-in light (an `Object3D` with a
 * target and its own shadow), whose pass draws only its own casters (a filter
 * on three's per-object shadow render function). The stand-ins are never in
 * the scene: their matrices are written here. The static map is never sampled
 * by a receiver, only read texel by texel into the dynamic one: its texels
 * line up with the dynamic map's (same texel size, whole-texel grids), and
 * its depth is moved into the dynamic map's range (both are orthographic:
 * depth is linear in the distance along the light).
 *
 * The pictures of a split screen read one square while their players are near
 * each other, and then both maps are drawn once for all of them. A picture seen
 * from farther off has another square (`cached-shadow-square.ts`, chosen by
 * `sun-squares.ts`): a static map of its own, and the dynamic map drawn there
 * before that picture is.
 *
 * The scene's sun may be another from one frame to the next (another scene's
 * takes over, a preset is cut to): its static map is drawn beside the shown
 * one over a few frames, and both maps are the new sun's from the frame that
 * shows it ({@link CachedShadowNode.takes}). A sun that gives no light draws
 * none ({@link CachedShadowNode.rest}).
 *
 * The targets are depth alone, in 16 bits: three's own shadow targets carry a
 * colour buffer that only coloured shadows read (none are drawn here), as
 * large as the depth and cleared, written and stored with it; and a light's
 * depth range is at most some 200 m, 3 mm a step, a tenth of the default
 * bias.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import { PassShadowNode, ShadowStandIn, ShadowUnderlay, type ShadowNodeLike } from './cached-shadow-pass';
import type { StaticRedrawCauses } from './cached-shadow-schedule';
import type { StaticShiftMode } from './cached-shadow-shift';
import { castFilter, sameMaps, ShadowSquare, type ShadowMaps, type ShadowSquareOptions, type SharedShadow, type StaticReachMode } from './cached-shadow-square';
import type { N } from './effects-tsl';
import { buildingAhead } from './node-builds';
import { KEPT_FRAMES } from './picture-groups';
import { isPreCompiling, type StaticShadowRevision } from './shadow-casters';
import { shadowSourceCounts, type ShadowSourceCounts } from './shadow-source';
import { CastersAlone } from './shadow-warm';

export { SHADOW_SHIFT_TOLERANCE_M, STATIC_SHIFT_URL_PARAM, staticShiftFromUrl, type StaticShiftMode, type StaticShiftPlan, type TexelRect } from './cached-shadow-shift';
export { meetsSquare, STATIC_SHADOW_STEP, staticShadowSize, type ShadowMaps, type StaticReachMode } from './cached-shadow-square';

/** TSL untyped: three's typings lag the node API used here. */
const TSL: N = TSLTyped;
const { Fn, NodeUpdateType } = TSL;

/**
 * The page flag for when the static map is drawn again (diagnostic comparisons): `?staticReach=sphere` a change whose
 * sphere meets the map's reach, its place along the light on the step's grid (before boxes and the square); `box` a
 * change whose box (when known) meets the map's reach; by default that, and a change the dynamic square takes no
 * texels from yet waits for it or for the next drawing.
 */
export const STATIC_REACH_URL_PARAM = 'staticReach';

/** The static reach mode a page's query asks for (anything else: `square`, the default). */
export function staticReachFromUrl(search: string): StaticReachMode {
  const v = new URLSearchParams(search).get(STATIC_REACH_URL_PARAM);
  return v === 'sphere' || v === 'box' ? v : 'square';
}

export interface ShadowParams extends ShadowMaps {
  /** The sun's turn (degrees) past which the static map is drawn again (the quality tier's `staticShadowTurnDeg`). */
  readonly turnDegrees: number;
}

export interface CachedShadowCounts {
  /** Static and dynamic map draws in the last frame, and since the node was made. */
  readonly static: number;
  /** Static casters the last dynamic map drew because the static map lacks them (arrived since it was drawn). */
  readonly waiting: number;
  readonly dynamic: number;
  readonly staticTotal: number;
  readonly dynamicTotal: number;
  /** The static map's draws since the node was made, by cause (a draw with two causes counts under both). */
  readonly staticBy: StaticRedrawCauses;
  /** The shadow sources casters were drawn from (`shadow-source.ts`): plain and cutout sources made, own materials met. */
  readonly shadowSources: ShadowSourceCounts;
  /** The share of the dynamic map the last draw covered: what the views it was drawn for read (1: the whole map). */
  readonly viewShare: number;
  /** GPU bytes held by the static shadow target(s) (doubles on the first shift). */
  readonly bytes: number;
  /** Total uncovered strips drawn across shifts. */
  readonly shiftStrips: number;
  /** Total static caster submissions drawn in shift strips. */
  readonly shiftCasters: number;
  /** Bench-only check counts (present after `?staticShift=check` compares a shift against a whole draw). */
  readonly shiftTexelsOff?: number;
  readonly shiftRunOff?: number;
}

const ShadowBaseNodeBase = THREE.ShadowBaseNode as unknown as new (light: THREE.Light) => {
  updateBeforeType: string;
  setupShadowPosition(builder: unknown): void;
  dispose(): void;
};

/** A further square, and how many frames no picture read it. */
interface FurtherSquare {
  readonly square: ShadowSquare;
  readonly revision: StaticShadowRevision;
  /** `comes`: its first static map is drawn, no picture reads it yet. */
  state: 'comes' | 'used' | 'idle';
  idle: number;
}

/** The key light's shadow node (`light.shadow.shadowNode`): a cached static map and a dynamic map, combined. */
export class CachedShadowNode extends ShadowBaseNodeBase {
  static get type(): string {
    return 'CachedShadowNode';
  }
  private readonly shared: SharedShadow;
  /** The square of the first picture, and those of pictures seen from far off it by their number (from 1 on). */
  private readonly first: ShadowSquare;
  private readonly further = new Map<number, FurtherSquare>();
  /** The squares pictures read now, the first of them the first picture's. */
  private used: ShadowSquare[];
  /** The one the picture drawn now reads ({@link enter}). */
  private on: ShadowSquare;
  private last = { static: 0, dynamic: 0 };
  /** What the squares that are gone drew. */
  private readonly gone = { static: 0, dynamic: 0, strips: 0, casters: 0 };
  /** Its light gives nothing: no map is drawn ({@link rest}). */
  private resting = false;
  /** The held draws' warm passes (none yet: null). */
  private castersAlone: CastersAlone | null = null;
  /** As much of a program's builder as another square's static map is made with (null: no program reads the shadow yet). */
  private builder: { readonly renderer: { readonly reversedDepthBuffer: boolean }; readonly camera: { readonly coordinateSystem: number } } | null = null;
  private readonly opts: ShadowSquareOptions;
  private turnDegrees: number;
  private readonly along = new THREE.Vector3();

  /** The map a surface reads: the dynamic one, which holds the static casters too (null before the first program). */
  get map(): ShadowNodeLike | null {
    return this.shared.dynamicNode;
  }

  constructor(light: THREE.DirectionalLight, private readonly revision: StaticShadowRevision, params: ShadowParams, opts: { readonly reach?: StaticReachMode; readonly shift?: StaticShiftMode; readonly view?: boolean } = {}) {
    super(light);
    this.shared = { light, params, dynamicLight: new ShadowStandIn('dynamic shadow'), dynamicNode: null, underlay: null, wipe: null, reversedDepth: false, lit: null, drawn: null };
    this.opts = { reach: opts.reach ?? 'square', shift: opts.shift ?? 'on', view: opts.view !== false };
    this.turnDegrees = params.turnDegrees;
    this.first = this.on = new ShadowSquare(this.shared, revision, params.turnDegrees, this.opts);
    this.used = [this.first];
    this.updateBeforeType = NodeUpdateType.RENDER;
    this.sizeDynamic();
  }

  /**
   * Whether these maps can show a light of `params` that shines along `direction` (normalized) in this frame; then they
   * do from here on. A light that moves always can. One that jumped (another scene's sun takes over, a preset is cut
   * to), that was dark, or whose maps have another size needs another static map: it is drawn beside the shown one, a
   * slice a frame, and until it is done (in every square that is read) the answer is no. The light stays as it is then
   * (with its shadow in the picture, `shown`) or dark, so its light and both maps change in one frame, and none draws
   * the whole map. `atOnce`: it does not wait, the next frame draws both maps whole.
   *
   * A light that jumps on meanwhile (a preset blended in within a few frames) is not waited for again and again: its
   * map is finished as it was begun and `direction` set to it, so the light steps with its shadows.
   */
  takes(params: ShadowMaps, direction: THREE.Vector3, shown: boolean, atOnce: boolean): boolean {
    this.resting = false;
    let can = true;
    for (const q of this.used) can = q.canTake(params, direction, shown, atOnce) && can;
    for (const q of this.used) q.unseen = !can && !shown;
    if (!can) return false;
    const was = this.shared.params;
    if (!sameMaps(params, was) || params.bias !== was.bias || params.normalBias !== was.normalBias) {
      this.shared.params = params;
      this.sizeDynamic();
      if (this.shared.dynamicNode !== null) this.shared.dynamicNode.casters.allows = castFilter(params);
    }
    for (const q of this.used) q.take(direction);
    return true;
  }

  /** Whether another static map is being drawn beside the shown one: casters of both are drawn from. */
  get changing(): boolean {
    return this.used.some((q) => q.changing);
  }

  /** Its light gives nothing: no map is drawn until {@link takes} is asked again, and none is as it was then. */
  rest(): void {
    if (this.resting) return;
    this.resting = true;
    for (const q of this.used) q.forget();
  }

  /**
   * Place the maps of the first picture's square for this frame: the dynamic one on `dynamicCentre` (the
   * followed square, whole texels), the static one on `point` snapped to its
   * step. `direction` is normalized. `cameras`: the pictures that read it (none told: whichever camera draws).
   *
   * A static map being drawn in slices keeps the place and the direction it was
   * begun with until it is done; the next frame then follows the light and the
   * view to where they are by then. Begun again at each step instead, a map
   * whose light or view steps more often than its slices take is never done,
   * and every slice is lost. Only a jump that leaves the map behind altogether
   * drops it: nothing it holds would be read.
   */
  follow(point: THREE.Vector3, dynamicCentre: THREE.Vector3, direction: THREE.Vector3, cameras: readonly THREE.Camera[] = []): void {
    this.first.cameras = cameras;
    this.first.follow(point, dynamicCentre, direction);
    this.first.light();
    this.on = this.first;
  }

  /** The same for a further square of pictures seen from far off the first one's: `number` from 1 on. It is read once {@link comes} says so. */
  followFurther(number: number, point: THREE.Vector3, dynamicCentre: THREE.Vector3, direction: THREE.Vector3, cameras: readonly THREE.Camera[]): void {
    const f = this.further.get(number);
    if (f === undefined) return;
    f.square.cameras = cameras;
    f.square.follow(point, dynamicCentre, direction);
  }

  /**
   * Make further square `number` ready beside those that are read, for the light as it is shown (`direction`): its static map is
   * drawn a slice a frame where it is followed to. True once it is there: pictures may read it from this frame on.
   */
  comes(number: number, direction: THREE.Vector3): boolean {
    let f = this.further.get(number);
    if (f === undefined) {
      const revision = this.revision.beside();
      const square = new ShadowSquare(this.shared, revision, this.turnDegrees, this.opts);
      this.further.set(number, (f = { square, revision, state: 'comes', idle: 0 }));
      if (this.builder !== null) square.make(this.builder);
    } else if (f.state === 'idle') {
      f.state = 'comes';
      f.square.forget();
    }
    f.idle = 0;
    const q = f.square;
    q.unseen = true;
    q.turnAhead(direction);
    if (!q.canTake(this.shared.params, direction, false, false)) return false;
    q.take(this.along.copy(direction));
    q.unseen = false;
    f.state = 'used';
    this.used = [...this.used, q];
    return true;
  }

  /** No picture reads further square `number` any more, or waits for it: its maps are kept a while. */
  leave(number: number): void {
    const f = this.further.get(number);
    if (f === undefined) return;
    if (f.state !== 'idle') {
      f.state = 'idle';
      f.square.cameras = [];
      this.used = this.used.filter((q) => q !== f.square);
      if (this.on === f.square) this.on = this.first;
    } else if ((f.idle += 1) > KEPT_FRAMES) this.drop(number, f);
  }

  /** The picture drawn next reads square `number` (0: the first). */
  enter(number: number): void {
    this.on = this.further.get(number)?.square ?? this.first;
    this.on.light();
  }

  private drop(number: number, f: FurtherSquare): void {
    this.further.delete(number);
    for (const k of ['static', 'dynamic', 'strips', 'casters'] as const) this.gone[k] += f.square.totals[k];
    f.square.dispose();
    f.revision.end();
  }

  /**
   * The farthest a texel of either map lies from the followed point across the light, along one side of the square
   * (m): the static map's half side, its centre up to a step from the point.
   */
  coverHalf(): number {
    return this.first.coverHalf();
  }

  /** The dynamic map's stand-in as `SharedShadow.params` has it. Receivers compare against this map alone (the static depths are copied into it): its bias is the light's. */
  private sizeDynamic(): void {
    const { dynamicLight, params: p } = this.shared;
    dynamicLight.size(p.mapSize, p.halfExtent, p.near, p.far);
    dynamicLight.shadow.bias = p.bias;
    dynamicLight.shadow.normalBias = p.normalBias;
    this.shared.lit = null;
  }

  /** The dynamic map's side now (texels). */
  get mapSize(): number {
    return this.shared.params.mapSize;
  }

  /** The quality tier's sun turn (degrees) past which the static map is drawn again. */
  setTurnDegrees(degrees: number): void {
    this.turnDegrees = degrees;
    this.first.schedule.setTurnDegrees(degrees);
    for (const f of this.further.values()) f.square.schedule.setTurnDegrees(degrees);
  }

  /** Draw the static map again on the next frame (a new renderer, settings changed), one in slices from its start: those drawn hold what was before. */
  invalidate(): void {
    this.first.invalidate();
    for (const f of this.further.values()) f.square.invalidate();
  }

  /**
   * Before a frame is drawn (after everything that changes the casters): the last frame's draws are counted,
   * and a change reported where it happened draws the static map again if it lies within the map's reach and the
   * dynamic square takes texels there (the static map's rim outside the square is read by nothing until the square
   * moves over it). The square is placed after this look, so changes within reach are kept, and the frame's draw
   * ({@link updateBefore}) asks them of the square where it then stands: one under the rim alone waits, asked again
   * each frame, until the square comes over it or the map is drawn for another cause (a step, as the camera walks on).
   */
  roll(): void {
    this.last = { static: this.first.counts.static, dynamic: this.first.counts.dynamic };
    if (this.resting) this.first.rest();
    else this.first.roll();
    for (const { square, state } of this.further.values()) {
      this.last.static += square.counts.static;
      this.last.dynamic += square.counts.dynamic;
      if (this.resting || state === 'idle') square.rest();
      else square.roll();
    }
  }

  /**
   * Build the programs `objects` (held draws of `frameScene`: a set arriving, a voxel world's shadow stand-ins) take in this
   * light's shadow passes before a frame draws them: each map's pass drawn over them alone ({@link PassShadowNode.warm}).
   * What it builds is marked ahead, and with `pipelines` it is there once the promises added settle ({@link buildingAhead}).
   * Returns the passes drawn (0: the maps are not made yet: the first precompile and frame build them).
   */
  warmCasters(renderer: unknown, frameScene: THREE.Scene, objects: readonly THREE.Object3D[], pipelines: Promise<void>[] | null = null): number {
    const s = this.first.staticNode;
    const d = this.shared.dynamicNode;
    if (s === null || d === null || objects.length === 0) return 0;
    let passes = 0;
    (this.castersAlone ??= new CastersAlone()).draw(frameScene, objects, (scene, camera) =>
      buildingAhead(() => {
        if (s.warm(renderer, scene, camera)) passes += 1;
        if (d.warm(renderer, scene, camera)) passes += 1;
      }, pipelines),
    );
    return passes;
  }

  diagnostics(): CachedShadowCounts {
    const total = { ...this.gone };
    let bytes = 0;
    for (const q of [this.first, ...[...this.further.values()].map((f) => f.square)]) {
      for (const k of ['static', 'dynamic', 'strips', 'casters'] as const) total[k] += q.totals[k];
      bytes += q.staticNode?.targetBytes() ?? 0;
    }
    return {
      static: this.last.static,
      dynamic: this.last.dynamic,
      waiting: this.shared.dynamicNode?.casters.waiting ?? 0,
      staticTotal: total.static,
      dynamicTotal: total.dynamic,
      staticBy: this.first.schedule.drawsBy(),
      shadowSources: shadowSourceCounts(),
      viewShare: (this.shared.drawn ?? this.first).viewShare,
      bytes,
      shiftStrips: total.strips,
      shiftCasters: total.casters,
      ...(this.first.shiftChecks() ?? {}),
    };
  }

  setup(builder: N): N {
    if (builder.renderer.shadowMap.enabled === false) return undefined;
    const { shared, first } = this;
    this.builder ??= { renderer: { reversedDepthBuffer: builder.renderer.reversedDepthBuffer === true }, camera: { coordinateSystem: builder.camera.coordinateSystem } };
    first.make(builder);
    for (const f of this.further.values()) f.square.make(builder);
    const d = (shared.dynamicNode ??= new PassShadowNode(shared.dynamicLight, shared.dynamicLight.shadow, false));
    d.casters.allows = castFilter(shared.params);
    if (shared.underlay === null) {
      const target = first.staticNode!.shadowMap!;
      shared.reversedDepth = builder.renderer.reversedDepthBuffer === true;
      shared.underlay = new ShadowUnderlay(target.depthTexture as THREE.DepthTexture, target.width, shared.reversedDepth, this.revision.standing !== null);
    }
    return Fn((b: N) => {
      this.setupShadowPosition(b);
      return d;
    })();
  }

  updateBefore(frame: N): void {
    if (isPreCompiling(frame.renderer) || this.resting) return;
    const { shared } = this;
    if (shared.dynamicNode === null || shared.dynamicNode.shadowMap === null || this.first.staticNode?.shadowMap == null) return;
    // Those that come draw their static maps beside.
    for (const f of this.further.values()) if (f.state === 'comes') f.square.step(frame);
    this.readBy(frame.camera).before(frame);
  }

  /** The square `camera`'s picture reads (a camera of no picture: that of the picture drawn now). */
  private readBy(camera: THREE.Camera): ShadowSquare {
    for (const q of this.used) if (q.cameras.includes(camera)) return q;
    return this.on;
  }

  override dispose(): void {
    for (const [number, f] of [...this.further]) this.drop(number, f);
    this.used = [this.first];
    this.on = this.first;
    this.first.dispose();
    const { shared } = this;
    shared.dynamicNode?.dispose();
    shared.dynamicNode = null;
    shared.underlay?.dispose();
    shared.underlay = null;
    shared.wipe?.quad.dispose();
    shared.wipe = null;
    this.builder = null;
    super.dispose();
  }
}
