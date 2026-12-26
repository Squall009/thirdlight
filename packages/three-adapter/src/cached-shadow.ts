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
 *   draws it;
 * - the **dynamic map** is drawn every frame: first the static map's depths
 *   copied in (`ShadowUnderlay`), then every other caster on top, so the map
 *   holds the nearer of the two at each texel. Both only where the view the
 *   frame draws reads the map (`shadow-view-footprint.ts`: about a third of
 *   it in a street view; the copy alone is a write to every texel), so the
 *   map holds one view's part and is drawn again for each view;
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
 * The scene's sun may be another from one frame to the next (another scene's
 * takes over, a preset is cut to): its static map is drawn beside the shown
 * one over a few frames, and both maps are the new sun's from the frame that
 * shows it ({@link CachedShadowNode.takes}). A sun that gives no light draws
 * none ({@link CachedShadowNode.rest}).
 *
 * The targets are depth alone, in 16 bits: three's own shadow targets carry a
 * colour buffer that only coloured shadows read (none are drawn here), as
 * large as the depth and cleared, written and stored with it; and a light's
 * depth range is at most some 120 m, 2 mm a step, a twentieth of the default
 * bias.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { LIGHT_LAYERS_ALL } from '@thirdlight/project-model';

import type { N } from './effects-tsl';
import { frameParts } from './frame-parts';
import { objectLightLayers } from './light-layers';
import { passCastersOf } from './pass-casters';
import { passDrawListOf, type PassDrawList } from './pass-draw-list';
import { casterMeetsRegion, casterSphereOf, DrawnCasters, isPreCompiling, isStaticCaster, type ChangeReach, type StaticChangeSource, type StaticShadowRevision } from './shadow-casters';
import { MERGE_QUIET_MS } from './static-merge';
import { withEmptyInstanceDraws } from './attribute-instancing';
import { INSTANCE_CULLER_KEY } from './attribute-instancing';
import type { CopyMergedDraws, CopyMergedPass } from './copy-merged-draws';
import type { InstanceOcclusion } from './occlusion-instances';
import { STATIC_SHADOW_CAMERA_KEY } from './view-cull';
import { shadowSeesCutaways } from './cutaway-layer';
import { perfMark } from './perf-marks';
import { LeftOutDraws, notingLeftOut } from './left-out-draws';
import { buildingAhead } from './node-builds';
import { withPlainShadow, shadowSourceCounts, withShadowSources, type ShadowSourceCounts } from './shadow-source';
import { CastersAlone } from './shadow-warm';
import { FOOTPRINT_MAX_CORNERS, FOOTPRINT_PAD_M, FOOTPRINT_PAD_TEXELS, lookupAsideM, ViewFootprint } from './shadow-view-footprint';
import { depthOnlyTarget, sizeDepthOnly } from './depth-only-target';
import { FRAME_SHADOW_RESERVE_MS, frameArbiter, threadProfiler } from '@thirdlight/shared';
import { drawIntoOwnTarget, type OwnTargetRenderer } from './own-target-draw';
import {
  captureStaticPlacement,
  createStaticPlacementSnapshot,
  planStaticShift,
  planWholeSlices,
  StaticShiftChecker,
  targetDepthBytes,
  worldBoxOf,
  type StaticShiftMode,
  type StaticShiftPlan,
  type StaticWholeSlicePlan,
} from './cached-shadow-shift';

const MAX_STATIC_DEFER_FRAMES = 4;
const WHOLE_STATIC_SLICES = 4;
const STATIC_SLICE_FAST_INTERVAL_MS = 20;
const STATIC_SLICE_CONTINUE_MIN_MS = 8;
const STATIC_SLICE_CONTINUE_MAX_STEPS = 2;
const STATIC_SHIFT_SLICE_HEADROOM_MS = 4;
const STATIC_WHOLE_SLICE_COST_MS = 3.5;
const STATIC_DEFER_MIN_COST_MS = 2;

/** The turn between two frames (its cosine) past which a light jumped, and did not move. */
const JUMP_COS = Math.cos(THREE.MathUtils.degToRad(4));

type StaticSliceJob =
  | { readonly kind: 'whole'; readonly plan: StaticWholeSlicePlan; readonly sliceIndex: number; readonly clear: boolean }
  | { readonly kind: 'shift'; readonly plan: StaticShiftPlan; readonly underlay: ShadowUnderlay; readonly stripIndex: number; readonly drawOverlap: boolean };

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

export { SHADOW_SHIFT_TOLERANCE_M, STATIC_SHIFT_URL_PARAM, staticShiftFromUrl, type StaticShiftMode, type StaticShiftPlan, type TexelRect } from './cached-shadow-shift';

/**
 * Each map's draw as a span of the page's thread (inside the frame's draw submit, so in its category): three's walk
 * of the scene for the map's camera, the filter, and the casters' submission.
 */
const STATIC_MAP_SPAN = threadProfiler.span('key light static shadow map', 'render');
const DYNAMIC_MAP_SPAN = threadProfiler.span('key light dynamic shadow map', 'render');
/** The frame's look over the static map's casters for one that changed since it was drawn. */
const STATIC_CHECK_SPAN = threadProfiler.span('key light static map check', 'render');

/** TSL untyped: three's typings lag the node API used here. */
const TSL: N = TSLTyped;
const { Fn, If, Discard, float, int, ivec2, positionGeometry, screenCoordinate, textureLoad, uniform, vec4, NodeUpdateType } = TSL;

/** The static map's centre moves in steps of this fraction of the shadow square's half side (it is drawn again at each step). */
export const STATIC_SHADOW_STEP = 0.5;

/**
 * The page flag for when the static map is drawn again (diagnostic comparisons): `?staticReach=sphere` a change whose
 * sphere meets the map's reach, its place along the light on the step's grid (before boxes and the square); `box` a
 * change whose box (when known) meets the map's reach; by default that, and a change the dynamic square takes no
 * texels from yet waits for it or for the next drawing.
 */
export const STATIC_REACH_URL_PARAM = 'staticReach';

/** What a change must meet to draw the static map again ({@link STATIC_REACH_URL_PARAM}). */
export type StaticReachMode = 'sphere' | 'box' | 'square';

/** The static reach mode a page's query asks for (anything else: `square`, the default). */
export function staticReachFromUrl(search: string): StaticReachMode {
  const v = new URLSearchParams(search).get(STATIC_REACH_URL_PARAM);
  return v === 'sphere' || v === 'box' ? v : 'square';
}

/** Metres round the dynamic square a waiting change counts as in it (its box is already grown for what reaches past it). */
const SQUARE_REACH_PAD_M = 1;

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
    _eye.set(n.x > 0 ? box.max.x : box.min.x, n.y > 0 ? box.max.y : box.min.y, n.z > 0 ? box.max.z : box.min.z);
    if (plane.distanceToPoint(_eye) < -pad) return false;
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

export interface ShadowParams extends ShadowMaps {
  /** The sun's turn (degrees) past which the static map is drawn again (the quality tier's `staticShadowTurnDeg`). */
  readonly turnDegrees: number;
}

const castersOf = (p: ShadowMaps): number => p.casters ?? LIGHT_LAYERS_ALL;
/** What casts into maps of `p` (null: every caster). */
const castFilter = (p: ShadowMaps): ((o: THREE.Object3D) => boolean) | null => {
  const layers = castersOf(p);
  return layers === LIGHT_LAYERS_ALL ? null : (o) => (objectLightLayers(o) & layers) !== 0;
};

/** Whether maps of `a` and `b` have the same texels over the same square and depths. */
const sameMaps = (a: ShadowMaps, b: ShadowMaps): boolean => a.mapSize === b.mapSize && a.halfExtent === b.halfExtent && a.near === b.near && a.far === b.far && a.distance === b.distance && castersOf(a) === castersOf(b);

/** The static map's side in texels and half side in metres for `p` (same texel size as the dynamic map). */
export function staticShadowSize(p: Pick<ShadowMaps, 'mapSize' | 'halfExtent'>): { mapSize: number; halfExtent: number; texel: number } {
  const texel = (2 * p.halfExtent) / p.mapSize;
  // Half the dynamic side, plus the camera's reach within a step, plus the pad (whole texels).
  const halfTexels = Math.ceil(p.mapSize / 2 + (p.mapSize / 2) * (STATIC_SHADOW_STEP / 2)) + STATIC_SHADOW_PAD_TEXELS;
  return { mapSize: halfTexels * 2, halfExtent: halfTexels * texel, texel };
}

const _basis = new THREE.Matrix4();
const _eye = new THREE.Vector3();
const _origin = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();

/**
 * `point` snapped to a grid of `step` metres in the frame three's shadow
 * camera has for a light shining along `direction` (normalized), written to
 * `out`. The camera's own axes (`lookAt` with +Y up) make the grid whole
 * texels of the map when `step` is a whole number of texels.
 */
export function snapToLightGrid(point: THREE.Vector3, direction: THREE.Vector3, step: number, out: THREE.Vector3): THREE.Vector3 {
  _eye.copy(direction).negate();
  _basis.lookAt(_eye, _origin, _up);
  _basis.extractBasis(_x, _y, _z);
  const u = Math.round(point.dot(_x) / step) * step;
  const v = Math.round(point.dot(_y) / step) * step;
  const w = Math.round(point.dot(_z) / step) * step;
  return out.set(0, 0, 0).addScaledVector(_x, u).addScaledVector(_y, v).addScaledVector(_z, w);
}

/** What three's shadow pass hands a render-object function. */
type RenderObjectFn = (object: THREE.Object3D, ...rest: unknown[]) => void;

interface ShadowNodeLike {
  light: THREE.Object3D;
  shadow: THREE.DirectionalLightShadow;
  shadowMap: THREE.RenderTarget | null;
  updateBeforeType: string;
  updateShadow(frame: unknown): void;
  renderShadow(frame: unknown): void;
  getShadowMaterial(): THREE.Material;
  getShadowRenderObjectFunction(renderer: unknown, shadow?: unknown): RenderObjectFn;
  dispose(): void;
}

const ShadowNodeBase = THREE.ShadowNode as unknown as new (light: THREE.Object3D, shadow: THREE.LightShadow) => ShadowNodeLike;

/** One map's pass: three's shadow node, drawing only the static casters or only the others. */
class PassShadowNode extends ShadowNodeBase {
  /** Three's own function, and it with each caster's material swapped for its shadow source ({@link withShadowSources}). */
  private three: RenderObjectFn | null = null;
  private sourced: RenderObjectFn | null = null;
  private base: RenderObjectFn | null = null;
  private filtered: RenderObjectFn | null = null;
  /** Casters drawn into the map by its last pass. */
  drawn = 0;
  /** Drawn before the first caster of each pass (the dynamic map's copy of the static one); null: none. */
  underlay: THREE.Mesh | null = null;
  /** The dynamic pass: what the view drawn now reads of the map (a moving caster that cannot shade it is left out); null: all of it. */
  view: ViewFootprint | null = null;
  /** The frame's list whose casters three looks through for this pass (null: the scene). */
  private list: PassDrawList | null = null;
  private underlaid = false;
  /** The static pass: what each caster was drawn with (a change made in place draws the map again). */
  drawnWith = new DrawnCasters();
  /**
   * The dynamic pass: whether the static map holds a static caster. One it
   * does not (it turned static since the map was drawn) is drawn here this
   * frame, and `missed` asks for the static map again.
   */
  staticHolds: ((o: THREE.Object3D) => boolean) | null = null;
  /**
   * Whether the static map reaches a caster (its pass shows the hidden ones it reaches; the dynamic pass leaves out a
   * static one it does not, which casts nowhere in either map). Null: every caster.
   */
  staticReach: ((o: THREE.Object3D) => boolean) | null = null;
  /** The dynamic pass: static casters drawn into the static map and those already found outside its reach. */
  staticDrawnWith: DrawnCasters | null = null;
  staticOutside: Set<THREE.Object3D> | null = null;
  private readonly hiddenScratch: THREE.Object3D[] = [];
  missed = false;
  /** The dynamic pass: static casters it drew because the static map lacks them (waiting for its next drawing). */
  waiting = 0;
  /** The casters the light's shadow caster mask lets in (null: every caster). */
  casts: ((o: THREE.Object3D) => boolean) | null = null;
  /** The warm pass's stand-in of the map's target (one texel, the map's formats), made at the first warm. */
  private warmTarget: THREE.RenderTarget | null = null;
  /** A warm pass runs: three's own function draws (no bookkeeping), into the stand-in. */
  private warming = false;
  /** Active merged copy-row draws while this pass renders (null when unmerged or warming). */
  private mergedDraws: CopyMergedDraws | null = null;
  /** Second static target allocated lazily on the first shift (ping-pong with `shadowMap`). */
  private spareTarget: THREE.RenderTarget | null = null;
  private spareDrawnWith = new DrawnCasters();
  private activeDrawnWith: DrawnCasters | null = null;
  private pendingShiftCasters: THREE.Object3D[] | null = null;
  /** Active shift state during one `updateShadow` call (null for whole draws). */
  private activeShift: { readonly plan: StaticShiftPlan; readonly underlay: ShadowUnderlay } | null = null;
  private activeSliceJob: StaticSliceJob | null = null;
  /** Reusable scene holding only the shift overlap quad during the first render of a shift. */
  private shiftScene: THREE.Scene | null = null;
  private readonly viewSphere = new THREE.Sphere();
  private readonly meetsView = (sp: THREE.Sphere): boolean => this.view!.meetsSphere(sp);
  /** The casters three walks for the dynamic map: a static one is the filter's to judge (the map it is missing from is told). */
  private readonly walked = (o: THREE.Object3D): boolean => isStaticCaster(o) || this.shadesView(o);
  /** Scratch bounds for per-strip reach tests during a shift. */
  private readonly shiftSphere = new THREE.Sphere();
  private readonly shiftBox = new THREE.Box3();
  /** When true (bench-only whole comparison), skip mutating `drawnWith`, `drawn`, and `missed`. */
  private checkPass = false;
  /** Static caster submissions drawn across the strips of the last shift. */
  shiftCasters = 0;
  /** The static pass: what its map lacks for want of a pipeline, and what the map being drawn in slices does. */
  readonly leftOut = new LeftOutDraws();
  private readonly spareLeftOut = new LeftOutDraws();
  constructor(
    light: THREE.Object3D,
    shadow: THREE.LightShadow,
    private readonly staticPass: boolean,
  ) {
    super(light, shadow);
    if (staticPass) shadow.camera.userData[STATIC_SHADOW_CAMERA_KEY] = true;
    // Drawn by the cached node (which decides when), never by the frame on its own.
    this.updateBeforeType = NodeUpdateType.NONE;
  }
  override getShadowMaterial(): THREE.Material {
    return withPlainShadow(super.getShadowMaterial());
  }

  override getShadowRenderObjectFunction(renderer: unknown, shadow?: unknown): RenderObjectFn {
    const three = super.getShadowRenderObjectFunction(renderer, shadow);
    // The drawn pass and the warm pass both hand three each caster's shadow source: their build keys stay one.
    if (three !== this.three) {
      this.three = three;
      this.sourced = withShadowSources(three, renderer as object);
    }
    const base = this.sourced!;
    if (this.warming) return base;
    if (base !== this.base) {
      const want = this.staticPass;
      this.base = base;
      this.filtered = (object, ...rest) => {
        this.list?.end();
        // The pass's render objects come in draw order: the underlay goes in before the first of them.
        const u = this.underlay;
        if (!this.underlaid && u !== null) {
          this.underlaid = true;
          base(u, rest[0], rest[1], u.geometry, u.material, null, ...rest.slice(5));
        }
        // A caster outside the light's shadow caster mask is in neither map.
        if (this.casts !== null && !this.casts(object)) return;
        const isStatic = isStaticCaster(object);
        if (isStatic !== want) {
          if (!isStatic || this.staticHolds === null || this.staticHolds(object)) return;
          if (this.staticReach !== null && !this.staticReach(object)) {
            this.staticOutside?.add(object);
            return;
          }
          if (!this.checkPass) {
            this.missed = true;
            this.waiting += 1;
          }
        } else if (want && this.staticReach !== null && !this.staticReach(object)) {
          return;
        } else if (!want && !this.shadesView(object)) return;
        // A batch cast member by member draws those this map takes.
        if (passCastersOf(object)?.pick(rest[1] as THREE.Camera, this.view === null ? null : this.meetsView) === 0) return;
        const merged = this.mergedDraws;
        if (merged !== null && merged.mergedPath === 'first-instance') {
          if (want && !this.checkPass) this.recordDrawn(object);
          const pass: CopyMergedPass = want ? 'static' : 'other';
          const taken = merged.takeForPass(object, pass);
          if (taken === 'suppress') return;
          if (taken !== 'none') {
            if (!this.checkPass) this.drawn += 1;
            base(taken.mesh, rest[0], rest[1], taken.geometry, taken.material, ...rest.slice(4));
            return;
          }
        }
        if (want && !this.checkPass) this.recordDrawn(object);
        if (!this.checkPass) this.drawn += 1;
        base(object, ...rest);
      };
    }
    return this.filtered!;
  }
  /** Whether a moving caster's shadow may fall where the view reads the map (its bounds not known: yes). */
  private shadesView(o: THREE.Object3D): boolean {
    const view = this.view;
    if (view === null) return true;
    const region = casterMeetsRegion(o, this.meetsView, this.viewSphere);
    if (region !== null) return region;
    if (casterSphereOf(o, this.viewSphere) !== null) return view.meetsSphere(this.viewSphere);
    // The sphere three's own frustum test of the draw takes.
    const m = o as THREE.SkinnedMesh;
    if (m.isMesh !== true || !m.frustumCulled) return true;
    let sphere = m.boundingSphere as THREE.Sphere | null | undefined;
    if (sphere === null) {
      m.computeBoundingSphere();
      sphere = m.boundingSphere;
    } else if (sphere === undefined) {
      if (m.geometry.boundingSphere === null) m.geometry.computeBoundingSphere();
      sphere = m.geometry.boundingSphere;
    }
    return view.meetsSphere(this.viewSphere.copy(sphere!).applyMatrix4(m.matrixWorld));
  }

  private recordDrawn(object: THREE.Object3D): void {
    if (this.pendingShiftCasters !== null) this.pendingShiftCasters.push(object);
    else (this.activeDrawnWith ?? this.drawnWith).add(object);
  }

  /** Three's own target for a shadow map, of depth alone. */
  setupRenderTarget(shadow: THREE.LightShadow, builder: N): { shadowMap: THREE.RenderTarget; depthTexture: THREE.DepthTexture } {
    const shadowMap = depthOnlyTarget(shadow.mapSize.width, 'ShadowDepthTexture');
    const depthTexture = shadowMap.depthTexture!;
    depthTexture.compareFunction = builder.renderer.reversedDepthBuffer === true ? THREE.GreaterEqualCompare : THREE.LessEqualCompare;
    return { shadowMap, depthTexture };
  }

  override updateShadow(frame: unknown): void {
    if (this.shadowMap !== null) sizeDepthOnly(this.shadowMap, this.shadow.mapSize.width);
    super.updateShadow(frame);
  }

  override renderShadow(frame: unknown): void {
    // The static map is kept: what it is drawn without is noted (the dynamic one is drawn again next frame).
    if (!this.staticPass || this.warming || this.checkPass) this.renderMap(frame);
    else notingLeftOut((frame as { renderer: object }).renderer, this.activeSliceJob !== null ? this.spareLeftOut : this.leftOut, () => this.renderMap(frame));
  }

  private renderMap(frame: unknown): void {
    if (this.activeSliceJob !== null) {
      this.renderSlice(frame, this.activeSliceJob);
      return;
    }
    if (this.activeShift !== null) {
      this.renderShift(frame, this.activeShift.plan, this.activeShift.underlay);
      return;
    }
    if (this.warming && this.warmTarget !== null) {
      const { renderer, scene } = frame as { renderer: OwnTargetRenderer & { render(s: THREE.Object3D, c: THREE.Camera): void }; scene: THREE.Scene };
      drawIntoOwnTarget(renderer, this.warmTarget, () => renderer.render(scene, this.shadow.camera));
      return;
    }
    if (this.staticPass || this.warming || this.staticDrawnWith === null) {
      super.renderShadow(frame);
      return;
    }
    // Hide static leaf casters already in the static map (or proven outside its reach) so three skips traversing them.
    const hidden = this.hiddenScratch;
    const hideLeaf = (o: THREE.Object3D): void => {
      if (o.visible && o.children.length === 0 && isStaticCaster(o)) {
        o.visible = false;
        hidden.push(o);
      }
    };
    this.staticDrawnWith.forEachObject(hideLeaf);
    if (this.staticOutside !== null) {
      for (const o of this.staticOutside) hideLeaf(o);
    }
    const list = passDrawListOf((frame as { scene: THREE.Object3D }).scene);
    list?.beginCasters(this.view === null ? null : this.walked);
    this.list = list;
    try {
      super.renderShadow(frame);
      list?.end();
      // If every caster was hidden, the object filter never ran to emit the underlay; copy the static depths now.
      if (!this.underlaid && this.underlay !== null) {
        this.underlaid = true;
        const nodeFrame = frame as {
          renderer: {
            render(s: THREE.Object3D, c: THREE.Camera): void;
            getRenderObjectFunction(): RenderObjectFn | null;
            setRenderObjectFunction(fn: RenderObjectFn | null): void;
          };
          scene: THREE.Scene;
          camera?: THREE.Camera;
        };
        const { renderer } = nodeFrame;
        const prevRoFn = renderer.getRenderObjectFunction();
        const prevFrameScene = nodeFrame.scene;
        const prevFrameCamera = nodeFrame.camera;
        const quadScene = (this.shiftScene ??= new THREE.Scene());
        quadScene.matrixWorldAutoUpdate = false;
        quadScene.overrideMaterial = null;
        (quadScene as unknown as { children: THREE.Object3D[] }).children = [this.underlay];
        try {
          renderer.setRenderObjectFunction(null);
          renderer.render(quadScene, this.shadow.camera);
        } finally {
          (quadScene as unknown as { children: THREE.Object3D[] }).children = [];
          renderer.setRenderObjectFunction(prevRoFn);
          nodeFrame.scene = prevFrameScene;
          if (prevFrameCamera !== undefined) nodeFrame.camera = prevFrameCamera;
        }
      }
    } finally {
      list?.end();
      this.list = null;
      for (let i = 0; i < hidden.length; i += 1) hidden[i]!.visible = true;
      hidden.length = 0;
    }
  }

  /** Allocate (or resize) the spare ping-pong target matching `shadowMap`. */
  private ensureSpareTarget(): THREE.RenderTarget {
    const map = this.shadowMap!;
    // As large as the map is to be drawn: the drawn one may still be the last light's ({@link CachedShadowNode.takes}).
    const { width } = this.shadow.mapSize;
    if (this.spareTarget === null) {
      const t = depthOnlyTarget(width, map.depthTexture!.name);
      const d = t.depthTexture!;
      d.minFilter = THREE.NearestFilter;
      d.magFilter = THREE.NearestFilter;
      this.spareTarget = t;
    } else sizeDepthOnly(this.spareTarget, width);
    return this.spareTarget;
  }

  /** Total depth bytes across the static target(s) allocated so far. */
  targetBytes(): number {
    return targetDepthBytes(this.shadowMap) + targetDepthBytes(this.spareTarget);
  }

  /** The spare ping-pong target, if allocated (used by bench check readback). */
  getSpareTarget(): THREE.RenderTarget | null {
    return this.spareTarget;
  }

  /** Render overlap quad (clearing the whole target) then each uncovered strip under scissor. */
  private renderShift(frame: unknown, plan: StaticShiftPlan, underlay: ShadowUnderlay): void {
    const { shadow, shadowMap, light } = this;
    const nodeFrame = frame as {
      renderer: {
        autoClear: boolean;
        render(s: THREE.Object3D, c: THREE.Camera): void;
        getRenderObjectFunction(): RenderObjectFn | null;
        setRenderObjectFunction(fn: RenderObjectFn | null): void;
      };
      scene: THREE.Scene;
      camera?: THREE.Camera;
    };
    const { renderer, scene } = nodeFrame;
    const prevFrameScene = nodeFrame.scene;
    const prevFrameCamera = nodeFrame.camera;
    if (shadowMap === null) return;
    shadow.updateMatrices(light as unknown as THREE.Light);
    shadowMap.setSize(shadow.mapSize.width, shadow.mapSize.height, shadowMap.depth);

    const prevAutoClear = renderer.autoClear;
    const prevScissor = shadowMap.scissor.clone();
    const prevScissorTest = shadowMap.scissorTest;
    const prevSceneName = scene.name;
    const prevRoFn = renderer.getRenderObjectFunction();
    const host = scene.userData[INSTANCE_CULLER_KEY] as Partial<InstanceOcclusion> | undefined;
    const merged = host?.mergedPath === 'first-instance' && host.mergedDraws !== undefined ? host.mergedDraws : null;
    const baseReach = this.staticReach;
    let stripDrawn = 0;

    try {
      // Clear the entire destination target (WebGPU loadOp clear ignores scissor) and copy overlapping texels.
      renderer.autoClear = true;
      shadowMap.scissor.set(plan.overlap.dst.x, plan.overlap.dst.y, plan.overlap.dst.width, plan.overlap.dst.height);
      shadowMap.scissorTest = true;
      const quadScene = (this.shiftScene ??= new THREE.Scene());
      quadScene.matrixWorldAutoUpdate = false;
      quadScene.overrideMaterial = null;
      (quadScene as unknown as { children: THREE.Object3D[] }).children = [underlay.mesh];
      renderer.setRenderObjectFunction(null);
      renderer.render(quadScene, shadow.camera);
      (quadScene as unknown as { children: THREE.Object3D[] }).children = [];

      // Keep the copied overlap (autoClear off) and rasterize each uncovered strip with the map's own camera.
      renderer.autoClear = false;
      renderer.setRenderObjectFunction(prevRoFn);
      scene.name = `Shadow Map Shift [ ${light.name || 'ID: ' + light.id} ]`;

      for (let i = 0; i < plan.strips.length; i += 1) {
        const strip = plan.strips[i]!;
        const testStrip = (sp: THREE.Sphere): boolean => plan.sphereMeetsStrip(sp, i);
        const stripReach = (o: THREE.Object3D): boolean => {
          if (baseReach !== null && !baseReach(o)) return false;
          const region = casterMeetsRegion(o, testStrip, this.shiftSphere);
          if (region !== null) return region;
          const sphere = casterSphereOf(o, this.shiftSphere);
          if (sphere !== null) return plan.sphereMeetsStrip(sphere, i);
          const box = worldBoxOf(o, this.shiftBox);
          if (box !== null) return plan.boxMeetsStrip(box, i);
          return true;
        };
        shadowMap.scissor.set(strip.x, strip.y, strip.width, strip.height);
        shadowMap.scissorTest = true;
        this.staticReach = stripReach;
        this.drawn = 0;
        withEmptyInstanceDraws(() => {
          if (merged !== null) {
            merged.beginPass('static', (row) =>
              row.mesh.visible &&
              row.mesh.castShadow &&
              isStaticCaster(row.mesh) &&
              (this.casts === null || this.casts(row.mesh)) &&
              stripReach(row.mesh),
            );
            this.mergedDraws = merged;
          }
          try {
            renderer.render(scene, shadow.camera);
          } finally {
            this.mergedDraws = null;
          }
        }, stripReach);
        stripDrawn += this.drawn;
      }
    } finally {
      this.staticReach = baseReach;
      this.mergedDraws = null;
      nodeFrame.scene = prevFrameScene;
      if (prevFrameCamera !== undefined) nodeFrame.camera = prevFrameCamera;
      scene.name = prevSceneName;
      renderer.setRenderObjectFunction(prevRoFn);
      renderer.autoClear = prevAutoClear;
      shadowMap.scissor.copy(prevScissor);
      shadowMap.scissorTest = prevScissorTest;
    }
    this.shiftCasters = stripDrawn;
  }

  private renderSlice(frame: unknown, job: StaticSliceJob): void {
    const { shadow, shadowMap, light } = this;
    const nodeFrame = frame as {
      renderer: {
        autoClear: boolean;
        render(s: THREE.Object3D, c: THREE.Camera): void;
        getRenderObjectFunction(): RenderObjectFn | null;
        setRenderObjectFunction(fn: RenderObjectFn | null): void;
      };
      scene: THREE.Scene;
      camera?: THREE.Camera;
    };
    const { renderer, scene } = nodeFrame;
    const prevFrameScene = nodeFrame.scene;
    const prevFrameCamera = nodeFrame.camera;
    if (shadowMap === null) return;
    shadow.updateMatrices(light as unknown as THREE.Light);
    shadowMap.setSize(shadow.mapSize.width, shadow.mapSize.height, shadowMap.depth);
    const prevAutoClear = renderer.autoClear;
    const prevScissor = shadowMap.scissor.clone();
    const prevScissorTest = shadowMap.scissorTest;
    const prevSceneName = scene.name;
    const prevRoFn = renderer.getRenderObjectFunction();
    const host = scene.userData[INSTANCE_CULLER_KEY] as Partial<InstanceOcclusion> | undefined;
    const merged = host?.mergedPath === 'first-instance' && host.mergedDraws !== undefined ? host.mergedDraws : null;
    const baseReach = this.staticReach;
    try {
      if (job.kind === 'shift' && job.drawOverlap) {
        renderer.autoClear = true;
        const dst = job.plan.overlap.dst;
        shadowMap.scissor.set(dst.x, dst.y, dst.width, dst.height);
        shadowMap.scissorTest = true;
        const quadScene = (this.shiftScene ??= new THREE.Scene());
        quadScene.matrixWorldAutoUpdate = false;
        quadScene.overrideMaterial = null;
        (quadScene as unknown as { children: THREE.Object3D[] }).children = [job.underlay.mesh];
        renderer.setRenderObjectFunction(null);
        renderer.render(quadScene, shadow.camera);
        (quadScene as unknown as { children: THREE.Object3D[] }).children = [];
      }
      renderer.autoClear = job.kind === 'whole' ? job.clear : false;
      renderer.setRenderObjectFunction(prevRoFn);
      scene.name = job.kind === 'whole'
        ? `Shadow Map Slice [ ${light.name || 'ID: ' + light.id} ]`
        : `Shadow Map Shift [ ${light.name || 'ID: ' + light.id} ]`;
      const rect = job.kind === 'whole' ? job.plan.slices[job.sliceIndex]! : job.plan.strips[job.stripIndex]!;
      const testSphere = job.kind === 'whole'
        ? (sp: THREE.Sphere): boolean => job.plan.sphereMeetsSlice(sp, job.sliceIndex)
        : (sp: THREE.Sphere): boolean => job.plan.sphereMeetsStrip(sp, job.stripIndex);
      const testBox = job.kind === 'whole'
        ? (bx: THREE.Box3): boolean => job.plan.boxMeetsSlice(bx, job.sliceIndex)
        : (bx: THREE.Box3): boolean => job.plan.boxMeetsStrip(bx, job.stripIndex);
      const regionReach = (o: THREE.Object3D): boolean => {
        if (baseReach !== null && !baseReach(o)) return false;
        const region = casterMeetsRegion(o, testSphere, this.shiftSphere);
        if (region !== null) return region;
        const sphere = casterSphereOf(o, this.shiftSphere);
        if (sphere !== null) return testSphere(sphere);
        const box = worldBoxOf(o, this.shiftBox);
        if (box !== null) return testBox(box);
        return true;
      };
      shadowMap.scissor.set(rect.x, rect.y, rect.width, rect.height);
      shadowMap.scissorTest = true;
      this.staticReach = regionReach;
      this.drawn = 0;
      withEmptyInstanceDraws(() => {
        if (merged !== null) {
          merged.beginPass('static', (row) =>
            row.mesh.visible &&
            row.mesh.castShadow &&
            isStaticCaster(row.mesh) &&
            (this.casts === null || this.casts(row.mesh)) &&
            regionReach(row.mesh),
          );
          this.mergedDraws = merged;
        }
        try {
          renderer.render(scene, shadow.camera);
        } finally {
          this.mergedDraws = null;
        }
      }, regionReach);
    } finally {
      this.staticReach = baseReach;
      this.mergedDraws = null;
      nodeFrame.scene = prevFrameScene;
      if (prevFrameCamera !== undefined) nodeFrame.camera = prevFrameCamera;
      scene.name = prevSceneName;
      renderer.setRenderObjectFunction(prevRoFn);
      renderer.autoClear = prevAutoClear;
      shadowMap.scissor.copy(prevScissor);
      shadowMap.scissorTest = prevScissorTest;
    }
  }

  prepareShiftUnderlay(plan: StaticShiftPlan, shiftUnderlay: ShadowUnderlay): void {
    shiftUnderlay.setSize(plan.size);
    shiftUnderlay.setSource(this.shadowMap!.depthTexture as THREE.DepthTexture);
    shiftUnderlay.offset.value.set(plan.dx, plan.dy);
    shiftUnderlay.scale.value = plan.depthScale;
    shiftUnderlay.shift.value = plan.depthShift;
  }

  renderSliceIntoSpare(frame: unknown, job: StaticSliceJob): number {
    const live = this.shadowMap!;
    const liveDrawn = this.drawn;
    const spare = this.ensureSpareTarget();
    this.shadowMap = spare;
    this.spareTarget = live;
    if (job.kind === 'whole') this.activeDrawnWith = this.spareDrawnWith;
    else this.pendingShiftCasters ??= [];
    this.drawn = 0;
    let sliceDrawn = 0;
    const span = STATIC_MAP_SPAN;
    threadProfiler.begin(span);
    const at = frameParts.on ? performance.now() : 0;
    this.activeSliceJob = job;
    try {
      this.updateShadow(frame);
      sliceDrawn = this.drawn;
    } finally {
      this.activeSliceJob = null;
      this.activeDrawnWith = null;
      this.mergedDraws = null;
      this.shadowMap = live;
      this.spareTarget = spare;
      this.drawn = liveDrawn;
      threadProfiler.end(span);
      if (frameParts.on) frameParts.nested(performance.now() - at);
    }
    return sliceDrawn;
  }

  commitWholeSpare(drawnCount: number): DrawnCasters {
    const prev = this.shadowMap!;
    this.shadowMap = this.spareTarget!;
    this.spareTarget = prev;
    const prevDrawnWith = this.drawnWith;
    this.drawnWith = this.spareDrawnWith;
    this.spareDrawnWith = prevDrawnWith;
    this.spareDrawnWith.clear();
    this.leftOut.clear();
    this.leftOut.take(this.spareLeftOut);
    this.drawn = drawnCount;
    this.underlaid = false;
    return this.drawnWith;
  }

  commitShiftSpare(prevDrawn: number, shiftCasters: number): void {
    const prev = this.shadowMap!;
    this.shadowMap = this.spareTarget!;
    this.spareTarget = prev;
    const casters = this.pendingShiftCasters;
    this.pendingShiftCasters = null;
    if (casters !== null) for (let i = 0; i < casters.length; i += 1) this.drawnWith.add(casters[i]!);
    // What the map lacked it lacks in the part it keeps.
    this.leftOut.take(this.spareLeftOut);
    this.shiftCasters = shiftCasters;
    this.drawn = prevDrawn + shiftCasters;
    this.underlaid = false;
  }

  resetSpareSlice(): void {
    this.spareDrawnWith.clear();
    this.spareLeftOut.clear();
    this.pendingShiftCasters = null;
  }

  /**
   * Shift the static map from the current target into the ping-pong spare target
   * inside one `updateShadow` call, keeping `drawnWith` and keeping `drawn` non-zero
   * while the overlap holds anything.
   */
  drawShift(frame: unknown, plan: StaticShiftPlan, shiftUnderlay: ShadowUnderlay): void {
    const prevDrawn = this.drawn;
    const prev = this.shadowMap!;
    const next = this.ensureSpareTarget();
    this.shadowMap = next;
    this.spareTarget = prev;
    this.underlaid = false;
    this.shiftCasters = 0;
    shiftUnderlay.setSize(plan.size);
    shiftUnderlay.setSource(prev.depthTexture as THREE.DepthTexture);
    shiftUnderlay.offset.value.set(plan.dx, plan.dy);
    shiftUnderlay.scale.value = plan.depthScale;
    shiftUnderlay.shift.value = plan.depthShift;
    const span = STATIC_MAP_SPAN;
    threadProfiler.begin(span);
    const at = frameParts.on ? performance.now() : 0;
    this.activeShift = { plan, underlay: shiftUnderlay };
    try {
      this.updateShadow(frame);
    } finally {
      this.activeShift = null;
      this.mergedDraws = null;
      threadProfiler.end(span);
      if (frameParts.on) frameParts.nested(performance.now() - at);
    }
    this.drawn = prevDrawn + this.shiftCasters;
  }

  /** Bench-only whole draw into the spare target without touching `drawnWith`, `drawn`, or `shadowMap`. */
  drawCheckWhole(frame: unknown): THREE.RenderTarget | null {
    const shifted = this.shadowMap;
    const spare = this.ensureSpareTarget();
    if (shifted === null) return null;
    const host = (frame as { scene?: THREE.Scene }).scene?.userData[INSTANCE_CULLER_KEY] as Partial<InstanceOcclusion> | undefined;
    const merged = host?.mergedPath === 'first-instance' && host.mergedDraws !== undefined ? host.mergedDraws : null;
    const reach = this.staticReach;
    this.shadowMap = spare;
    this.spareTarget = shifted;
    this.checkPass = true;
    try {
      withEmptyInstanceDraws(() => {
        if (merged !== null) {
          merged.beginPass('static', (row) =>
            row.mesh.visible &&
            row.mesh.castShadow &&
            isStaticCaster(row.mesh) &&
            (this.casts === null || this.casts(row.mesh)) &&
            (reach === null || reach(row.mesh)),
          );
          this.mergedDraws = merged;
        }
        try {
          this.updateShadow(frame);
        } finally {
          this.mergedDraws = null;
        }
      }, reach ?? undefined);
    } finally {
      this.checkPass = false;
      this.mergedDraws = null;
      this.shadowMap = shifted;
      this.spareTarget = spare;
    }
    return spare;
  }

  /**
   * This map's pass, drawn over `scene` (the held draws alone) into a one-texel stand-in of the map's target: the
   * same program, pipeline and render context kind as the map's own pass (its target's formats, no outputs, the
   * map's orthographic camera), so a draw built here builds nothing when the map first draws it. The map is not
   * written. False: no map yet (nothing to match).
   */
  warm(renderer: unknown, scene: THREE.Scene, camera: THREE.Camera): boolean {
    const map = this.shadowMap;
    if (map === null) return false;
    this.warmTarget ??= depthOnlyTarget(1, 'ShadowDepthTexture');
    this.warming = true;
    try {
      this.updateShadow({ renderer, scene, camera });
    } finally {
      this.warming = false;
    }
    return true;
  }

  /** Draw the map now (its casters, after the underlay if one is set). */
  draw(frame: unknown): void {
    this.drawn = 0;
    this.waiting = 0;
    this.underlaid = false;
    this.drawnWith.clear();
    this.leftOut.clear();
    const span = this.staticPass ? STATIC_MAP_SPAN : DYNAMIC_MAP_SPAN;
    threadProfiler.begin(span);
    const at = frameParts.on ? performance.now() : 0;
    const host = (frame as { scene?: THREE.Scene }).scene?.userData[INSTANCE_CULLER_KEY] as Partial<InstanceOcclusion> | undefined;
    const merged = host?.mergedPath === 'first-instance' && host.mergedDraws !== undefined ? host.mergedDraws : null;
    try {
      const reach = this.staticReach;
      if (this.staticPass) {
        withEmptyInstanceDraws(() => {
          if (merged !== null) {
            merged.beginPass('static', (row) =>
              row.mesh.visible &&
              row.mesh.castShadow &&
              isStaticCaster(row.mesh) &&
              (this.casts === null || this.casts(row.mesh)) &&
              (reach === null || reach(row.mesh)),
            );
            this.mergedDraws = merged;
          }
          try {
            this.updateShadow(frame);
          } finally {
            this.mergedDraws = null;
          }
        }, reach ?? undefined);
      } else {
        if (merged !== null) {
          merged.beginPass('other', (row) =>
            row.mesh.castShadow &&
            (this.casts === null || this.casts(row.mesh)) &&
            (!isStaticCaster(row.mesh) || (!(this.staticHolds?.(row.mesh) ?? false) && !(this.staticOutside?.has(row.mesh) ?? false) && (reach === null || reach(row.mesh)))),
          );
          this.mergedDraws = merged;
        }
        try {
          this.updateShadow(frame);
        } finally {
          this.mergedDraws = null;
        }
      }
    } finally {
      this.mergedDraws = null;
      threadProfiler.end(span);
      // Drawn from within a scene pass's draw: that draw's time leaves the map out.
      if (frameParts.on) frameParts.nested(performance.now() - at);
    }
  }


  override dispose(): void {
    this.warmTarget?.depthTexture?.dispose();
    this.warmTarget?.dispose();
    this.warmTarget = null;
    this.spareTarget?.depthTexture?.dispose();
    this.spareTarget?.dispose();
    this.spareTarget = null;
    this.shiftScene = null;
    super.dispose();
  }

  /**
   * The map's render target, for a map no receiver samples (a receiver's
   * shadow setup makes it otherwise). Its depth is read texel by texel, never
   * compared: no compare function (a WebGL 2 texel fetch of a texture with a
   * compare mode is undefined) and nearest filtering.
   */
  ensureTarget(builder: N): THREE.RenderTarget {
    if (this.shadowMap === null) {
      const { shadowMap, depthTexture } = this.setupRenderTarget(this.shadow, builder);
      depthTexture.compareFunction = null;
      depthTexture.minFilter = THREE.NearestFilter;
      depthTexture.magFilter = THREE.NearestFilter;
      this.shadow.camera.coordinateSystem = builder.camera.coordinateSystem;
      this.shadow.camera.updateProjectionMatrix();
      this.shadowMap = shadowMap;
    }
    return this.shadowMap;
  }
}

/** The corners of the whole map in its clip space, in a fan's order. */
const WHOLE_MAP = [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0];

/**
 * The static map's depths drawn into the dynamic map: a polygon over the part
 * the view reads (or the whole map), each texel reading the static texel at
 * the same place (`offset` texels away) and writing its depth moved into the
 * dynamic range (`depth × scale + shift`). Texels where the static map holds nothing, or a
 * caster outside the dynamic map's depth range (the single map would have
 * clipped it), are left as they are.
 */
class ShadowUnderlay {
  readonly mesh: THREE.Mesh;
  readonly offset = uniform(new THREE.Vector2());
  readonly scale = uniform(1);
  readonly shift = uniform(0);
  /** The polygon's corners in the map's clip space, and whether they are the whole map's. */
  private readonly corners: THREE.BufferAttribute;
  private whole = false;
  /** The source depth texture node (swapped on ping-pong target flips with no new program). */
  private readonly source: N;
  /** The static map's last texel (a uniform: a resized map builds no program). */
  private readonly last = uniform(0);
  constructor(staticDepth: THREE.DepthTexture, staticSize: number, reversed: boolean) {
    this.setSize(staticSize);
    const m = new THREE.MeshBasicNodeMaterial();
    m.name = 'static shadow underlay';
    // Drawn with this material in the shadow pass, not the pass's depth material.
    (m as unknown as { allowOverride: boolean }).allowOverride = false;
    m.colorWrite = false;
    m.side = THREE.DoubleSide;
    m.fog = false;
    m.lights = false;
    m.vertexNode = vec4(positionGeometry.xy, 0, 1);
    const last = int(this.last);
    const raw = ivec2(screenCoordinate.xy.floor().add(this.offset));
    const texel = raw.clamp(ivec2(0, 0), ivec2(last, last));
    // A reversed depth buffer stores 1 − depth (far at 0): moved in the forward sense, written back reversed.
    const stored = textureLoad(staticDepth, texel);
    this.source = stored;
    const forward = reversed ? float(1).sub(stored) : stored;
    const moved = forward.mul(this.scale).add(this.shift);
    m.depthNode = Fn(() => {
      const outside = raw.x.lessThan(0).or(raw.y.lessThan(0)).or(raw.x.greaterThan(last)).or(raw.y.greaterThan(last));
      If(outside.or(forward.greaterThanEqual(1)).or(moved.lessThan(0)).or(moved.greaterThanEqual(1)), () => {
        Discard();
      });
      return reversed ? float(1).sub(moved) : moved;
    })();
    // A fan over a convex polygon's corners: its triangles share their edges, so no texel is drawn twice or missed.
    this.corners = new THREE.BufferAttribute(new Float32Array(FOOTPRINT_MAX_CORNERS * 3), 3);
    this.corners.setUsage(THREE.DynamicDrawUsage);
    const fan: number[] = [];
    for (let i = 1; i < FOOTPRINT_MAX_CORNERS - 1; i += 1) fan.push(0, i, i + 1);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', this.corners);
    g.setIndex(fan);
    this.mesh = new THREE.Mesh(g, m);
    this.cover(null);
    this.mesh.name = 'static shadow underlay';
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
  }
  /** Draw over what a view reads of the map (null: the whole map). */
  cover(view: ViewFootprint | null): void {
    if (view === null && this.whole) return;
    this.whole = view === null;
    const out = this.corners.array as Float32Array;
    if (view === null) out.set(WHOLE_MAP);
    this.mesh.geometry.setDrawRange(0, ((view === null ? 4 : view.clipCorners(out)) - 2) * 3);
    this.corners.needsUpdate = true;
  }
  /** Swap the depth texture read by the underlay without rebuilding its program. */
  setSource(depth: THREE.DepthTexture): void {
    if (this.source.value === depth) return;
    this.source.value = depth;
  }
  /** The static map's side (texels). */
  setSize(staticSize: number): void {
    this.last.value = staticSize - 1;
  }
  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

/** A light that is only a shadow: placed here, never in the scene. */
class ShadowStandIn extends THREE.Object3D {
  readonly target = new THREE.Object3D();
  readonly shadow: THREE.DirectionalLightShadow;
  constructor(name: string) {
    super();
    this.name = name;
    // Three reads a light's shadow matrix as drawn only while it casts.
    this.castShadow = true;
    this.matrixAutoUpdate = false;
    this.target.matrixAutoUpdate = false;
    this.shadow = new THREE.DirectionalLight().shadow;
    // What a block layer cuts away from the view still casts.
    shadowSeesCutaways(this.shadow.camera);
  }
  /** Its map's side (texels; three resizes the map at its next draw) and its camera's square and depth range. */
  size(mapSize: number, halfExtent: number, near: number, far: number): void {
    const s = this.shadow;
    s.mapSize.set(mapSize, mapSize);
    s.camera.left = -halfExtent;
    s.camera.right = halfExtent;
    s.camera.top = halfExtent;
    s.camera.bottom = -halfExtent;
    s.camera.near = near;
    s.camera.far = far;
    s.camera.updateProjectionMatrix();
  }
  /** Shine along `dir` (normalized) on `centre` from `distance` before it. */
  place(centre: THREE.Vector3, dir: THREE.Vector3, distance: number): void {
    this.target.position.copy(centre);
    this.position.copy(centre).addScaledVector(dir, -distance);
    this.updateMatrix();
    this.updateMatrixWorld();
    this.target.updateMatrix();
    this.target.updateMatrixWorld();
    // Its camera and frustum where it now shines (what a change must touch to show in its map).
    this.shadow.updateMatrices(this as unknown as THREE.Light);
  }
}

/** Why the static map was drawn again: the light turned, its region stepped, a caster changed, or anything else (a new renderer, settings, the first draw). */
export interface StaticRedrawCauses {
  readonly turn: number;
  readonly step: number;
  /** The steps where the centre moved along the light only (its place across the map unchanged: the map's depth window moved). */
  readonly stepAlong: number;
  /** Steps drawn by shifting the previous static target and drawing only uncovered strips. */
  readonly shift: number;
  /** A caster changed: a draw with any of the four parts below, counted once. */
  readonly change: number;
  readonly other: number;
  /** The parts of `change`. The dynamic pass met a static caster the map does not hold. */
  readonly missed: number;
  /** A change reported where it happened lay within the map's reach. */
  readonly within: number;
  /** The `within` draws by who reported a change within reach (a draw with two sources counts under both). */
  readonly withinBy: Readonly<Partial<Record<StaticChangeSource, number>>>;
  /** A change reported anywhere (the revision moved). */
  readonly anywhere: number;
  /** A caster the map holds changed what its shadow wears (material or version), or stopped being static. */
  readonly look: number;
}

/** The parts of a caster change (`StaticRedrawCauses`' `missed`, `within`, `anywhere`, `look`). */
export type StaticChangePart = 'missed' | 'within' | 'anywhere' | 'look';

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
  /** The share of the dynamic map the last draw covered: what its view reads (1: the whole map). */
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

/** Bits of a static map's pending redraw causes. */
const CAUSE_TURN = 1;
const CAUSE_STEP = 2;
const CAUSE_OTHER = 8;
const CAUSE_PART: Readonly<Record<StaticChangePart, number>> = { missed: 16, within: 32, anywhere: 64, look: 128 };
const STATIC_CHANGE_PARTS = Object.keys(CAUSE_PART) as StaticChangePart[];
const CAUSE_CHANGE = CAUSE_PART.missed | CAUSE_PART.within | CAUSE_PART.anywhere | CAUSE_PART.look;

/**
 * When the static map is drawn again: the centre and light direction it was last placed with, the turn it waits for,
 * and why it is due (counted by cause once drawn). Every reason funnels into one pending flag, so a frame with several
 * (the sun turned, casters came and went) draws the map once.
 */
export class StaticMapSchedule {
  /** Where the map was last placed, and along what (NaN: never). */
  readonly centre = new THREE.Vector3(Number.NaN, 0, 0);
  readonly direction = new THREE.Vector3(Number.NaN, 0, 0);
  private causes = CAUSE_OTHER;
  private readonly by = { turn: 0, step: 0, stepAlong: 0, shift: 0, change: 0, other: 0, missed: 0, within: 0, anywhere: 0, look: 0 };
  private readonly withinBy: Partial<Record<StaticChangeSource, number>> = {};
  /** Who reported the pending `within` part, and whether the centre moved across the light since the map was drawn. */
  private readonly withinFrom = new Set<StaticChangeSource>();
  private movedAcross = false;
  private lastAlong = Number.NaN;
  private cosTurn = 1;
  private readonly tmp = new THREE.Vector3();

  constructor(turnDegrees: number) {
    this.setTurnDegrees(turnDegrees);
  }

  /** The light turning by more than `degrees` since the map was drawn draws it again; less, the map keeps the direction it was drawn along. */
  setTurnDegrees(degrees: number): void {
    this.cosTurn = Math.cos(THREE.MathUtils.degToRad(degrees));
  }

  /**
   * The map's place this frame: `point` snapped to `step` m across the light, in the frame of the direction the map
   * keeps until the light (`direction`, normalized) turns past the turn. Along the light the map's place moves nothing
   * in its texels, only its depth window: it is the point's own whenever the map is placed, and kept until the point
   * is more than half a step from it (the window's pad); with `alongGrid` it is snapped to the step like the rest (a
   * diagnostic comparison). True when it moved (placed again, and due).
   */
  follow(point: THREE.Vector3, direction: THREE.Vector3, step: number, alongGrid = false): boolean {
    const turned = !(this.direction.dot(direction) >= this.cosTurn);
    if (turned) this.direction.copy(direction);
    const centre = snapToLightGrid(point, this.direction, step, this.tmp);
    // `_x`, `_y` are the light frame's axes across the map and `_z` along it (the snap just set them).
    const d = _eye.subVectors(centre, this.centre);
    const across = turned || !(Math.abs(d.dot(_x)) + Math.abs(d.dot(_y)) < 1e-6);
    if (alongGrid) {
      this.lastAlong = Number.NaN;
      if (!turned && centre.distanceToSquared(this.centre) < 1e-12) return false;
    } else {
      const along = point.dot(_z);
      this.lastAlong = along;
      const prevAlong = this.centre.dot(_z);
      const depthOutside = turned || !Number.isFinite(this.centre.x) || Math.abs(along - prevAlong) > step / 2;
      if (!across && !depthOutside) return false;
      // Keep the current depth window on across-the-light steps while the point stays inside the pad,
      // so shifting never moves the near/far planes across casters and opens discarded holes.
      const targetAlong = depthOutside ? along : prevAlong;
      centre.addScaledVector(_z, targetAlong - centre.dot(_z));
    }
    if (across) this.movedAcross = true;
    this.centre.copy(centre);
    // A turn moves the light's frame, so the snapped centre with it: counted as the turn.
    this.causes |= turned ? CAUSE_TURN : CAUSE_STEP;
    return true;
  }

  /** What it shows changed (a part of a caster change, or `other`: a new renderer, settings, a disposal). */
  due(cause: StaticChangePart | 'other'): void {
    this.causes |= cause === 'other' ? CAUSE_OTHER : CAUSE_PART[cause];
  }

  /** A change within reach reported by `sources` (the `within` part, its sources counted when drawn). */
  dueWithin(sources: Iterable<StaticChangeSource>): void {
    this.causes |= CAUSE_PART.within;
    for (const x of sources) this.withinFrom.add(x);
  }

  /** Re-centre the map along the light to the latest followed point before a whole drawing, keeping its across-the-light grid place unchanged. */
  recenterAlong(): boolean {
    if (!Number.isFinite(this.lastAlong) || !Number.isFinite(this.centre.x) || !Number.isFinite(this.direction.x)) return false;
    const prevAlong = -this.centre.dot(this.direction);
    const delta = this.lastAlong - prevAlong;
    if (Math.abs(delta) <= 1e-6) return false;
    this.centre.addScaledVector(this.direction, -delta);
    return true;
  }

  /** Placed again at the next follow and drawn (the map's size changed: its grid and reach with it). */
  forget(): void {
    this.centre.set(Number.NaN, 0, 0);
    this.lastAlong = Number.NaN;
    this.causes |= CAUSE_OTHER;
  }

  /** Whether the map is to be drawn this frame. */
  get pending(): boolean {
    return this.causes !== 0;
  }

  /** Whether pending causes represent a pure region step across the light (eligible for a shift). */
  get canShift(): boolean {
    return (this.causes & CAUSE_STEP) !== 0 && (this.causes & (CAUSE_TURN | CAUSE_OTHER | CAUSE_CHANGE)) === 0;
  }

  /** Whether pending causes represent only caster changes (safe to defer briefly while dynamic pass covers waiting casters). */
  get changeOnly(): boolean {
    return (this.causes & CAUSE_CHANGE) !== 0 && (this.causes & (CAUSE_TURN | CAUSE_STEP | CAUSE_OTHER)) === 0;
  }

  /** The map was drawn now: its causes counted and cleared. */
  drawn(shifted = false): void {
    const c = this.causes;
    if ((c & CAUSE_TURN) !== 0) this.by.turn += 1;
    if ((c & CAUSE_STEP) !== 0) this.by.step += 1;
    if ((c & CAUSE_STEP) !== 0 && !this.movedAcross) this.by.stepAlong += 1;
    if (shifted) this.by.shift += 1;
    for (const x of this.withinFrom) this.withinBy[x] = (this.withinBy[x] ?? 0) + 1;
    this.withinFrom.clear();
    this.movedAcross = false;
    if ((c & CAUSE_CHANGE) !== 0) this.by.change += 1;
    if ((c & CAUSE_OTHER) !== 0) this.by.other += 1;
    for (const part of STATIC_CHANGE_PARTS) if ((c & CAUSE_PART[part]) !== 0) this.by[part] += 1;
    this.causes = 0;
  }

  /** The draws so far by cause. */
  drawsBy(): StaticRedrawCauses {
    return { ...this.by, withinBy: { ...this.withinBy } };
  }
}

/**
 * The frame's check of the casters the static map was drawn with, each part due on its own (counted apart): the
 * revision moved since `drawnRevision` (`anywhere`), the dynamic pass met a static caster the map lacks while no hold
 * is in force (`missed`), a held caster changed what it wears (`look`). The holder walk runs only when nothing else
 * already draws the map this frame.
 */
export function checkStaticCasters(schedule: StaticMapSchedule, revision: StaticShadowRevision, drawnRevision: number, missed: boolean, drawnWith: DrawnCasters): void {
  if (revision.value !== drawnRevision) schedule.due('anywhere');
  if (missed && !revision.holding) schedule.due('missed');
  if (!schedule.pending && drawnWith.changed()) schedule.due('look');
}

const ShadowBaseNodeBase = THREE.ShadowBaseNode as unknown as new (light: THREE.Light) => {
  updateBeforeType: string;
  setupShadowPosition(builder: unknown): void;
  dispose(): void;
};

/** The key light's shadow node (`light.shadow.shadowNode`): a cached static map and a dynamic map, combined. */
export class CachedShadowNode extends ShadowBaseNodeBase {
  static get type(): string {
    return 'CachedShadowNode';
  }
  private readonly light: THREE.DirectionalLight;
  private readonly revision: StaticShadowRevision;
  /** What both maps are shown with ({@link takes} changes it), and the static map's size and depth reach as it is drawn next. */
  private params: ShadowMaps;
  private staticSize: { mapSize: number; halfExtent: number; texel: number };
  /** The static map's depth reach beyond the dynamic one's (its centre is up to half a step off along the light). */
  private depthPad: number;
  private readonly staticLight: ShadowStandIn;
  private readonly dynamicLight: ShadowStandIn;
  private staticNode: PassShadowNode | null = null;
  private dynamicNode: PassShadowNode | null = null;
  private underlay: ShadowUnderlay | null = null;
  private shiftUnderlay: ShadowUnderlay | null = null;
  private shiftChecker: StaticShiftChecker | null = null;
  private reversedDepth = false;
  /** Where and along what the static map was last placed, and whether it must be drawn again. */
  private readonly schedule: StaticMapSchedule;
  private readonly lastPlacement = createStaticPlacementSnapshot();
  private drawnRevision = -1;
  private drawnBy: unknown = null;
  private readonly cameraFrame = new WeakMap<object, number>();
  /** What the view the dynamic map was last drawn for reads of it (null: it is always drawn whole). */
  private readonly footprint: ViewFootprint | null;
  private counts = { static: 0, dynamic: 0 };
  private last = { static: 0, dynamic: 0 };
  private totals = { static: 0, dynamic: 0 };
  private shiftStrips = 0;
  private shiftCasters = 0;
  private readonly tmp = new THREE.Vector3();
  private readonly reachSphere = new THREE.Sphere();
  private readonly reachBox = new THREE.Box3();
  private reachFrustum: THREE.Frustum | null = null;
  private readonly staticOutside = new Set<THREE.Object3D>();
  private staticDrawCount = 0;
  private readonly outsideState = { rev: -1, changes: -1, draws: -1 };
  private readonly withinFrom = new Set<StaticChangeSource>();
  /** What a change reported where it happened must meet to draw the static map ({@link StaticReachMode}). */
  private readonly reachMode: StaticReachMode;
  /** Whether a step across the light shifts the previous static target (`on`, `off`, or bench-only `check`). */
  private readonly shiftMode: StaticShiftMode;
  private pendingSlice: PendingStaticSlice | null = null;
  /** The light another static map is being drawn for beside the shown one, and its slices once all are drawn ({@link takes}). */
  private ahead: { readonly params: ShadowMaps; readonly direction: THREE.Vector3; drawn: PendingStaticSlice | null } | null = null;
  /** Along what the maps were last followed: where the light is seen to shine. */
  private readonly shone = new THREE.Vector3(Number.NaN, 0, 0);
  /** Its light gives nothing: no map is drawn ({@link rest}). */
  private resting = false;
  /** Nothing in the picture is shaded by these maps yet: the dynamic one waits for the static one. */
  private unseen = false;
  /** The drawn static map's reach, while {@link ahead} moves the stand-in that has it. */
  private readonly drawnFrustum = new THREE.Frustum();
  private lastStaticMs = 0;
  private deferCount = 0;
  /** The held draws' warm passes (none yet: null). */
  private castersAlone: CastersAlone | null = null;

  /** The map a surface reads: the dynamic one, which holds the static casters too (null before the first program). */
  get map(): ShadowNodeLike | null {
    return this.dynamicNode;
  }

  constructor(light: THREE.DirectionalLight, revision: StaticShadowRevision, params: ShadowParams, opts: { readonly reach?: StaticReachMode; readonly shift?: StaticShiftMode; readonly view?: boolean } = {}) {
    super(light);
    this.light = light;
    this.revision = revision;
    this.params = params;
    this.staticSize = staticShadowSize(params);
    this.schedule = new StaticMapSchedule(params.turnDegrees);
    this.reachMode = opts.reach ?? 'square';
    this.shiftMode = opts.shift ?? 'on';
    this.footprint = opts.view === false ? null : new ViewFootprint();
    this.depthPad = 0;
    this.updateBeforeType = NodeUpdateType.RENDER;
    this.dynamicLight = new ShadowStandIn('dynamic shadow');
    this.staticLight = new ShadowStandIn('static shadow');
    this.sizeStatic(params);
    this.sizeDynamic();
  }

  /**
   * Whether these maps can show a light of `params` that shines along `direction` (normalized) in this frame; then they
   * do from here on. A light that moves always can. One that jumped (another scene's sun takes over, a preset is cut
   * to), that was dark, or whose maps have another size needs another static map: it is drawn beside the shown one, a
   * slice a frame, and until it is done the answer is no. The light stays as it is then (with its shadow in the picture,
   * `shown`) or dark, so its light and both maps change in one frame, and none draws the whole map. `atOnce`: it does
   * not wait, the next frame draws both maps whole.
   *
   * A light that jumps on meanwhile (a preset blended in within a few frames) is not waited for again and again: its
   * map is finished as it was begun and `direction` set to it, so the light steps with its shadows.
   */
  takes(params: ShadowMaps, direction: THREE.Vector3, shown: boolean, atOnce: boolean): boolean {
    this.resting = false;
    this.unseen = false;
    const holds = this.lastPlacement.valid;
    const beside = !atOnce && (holds || !shown) && this.staticNode?.shadowMap != null && frameArbiter.inFrame && frameArbiter.intervalMs !== null && this.shiftMode !== 'check';
    if (sameMaps(params, this.params) && (holds ? this.shone.dot(direction) >= JUMP_COS : !beside)) {
      // Back to the shown one before the next was there.
      if (this.ahead !== null) this.placeStatic(null);
      // Read as they are by every pass: no map is another for them.
      if (params.bias !== this.params.bias || params.normalBias !== this.params.normalBias) {
        this.params = params;
        this.sizeDynamic();
      }
      return true;
    }
    if (!beside) {
      this.retune(params);
      return true;
    }
    const a = this.ahead;
    if (a === null || !sameMaps(a.params, params)) this.placeStatic({ params, direction: direction.clone(), drawn: null });
    else if (a.drawn !== null) {
      if (a.direction.dot(direction) < JUMP_COS) direction.copy(a.direction);
      this.ahead = null;
      this.params = params;
      this.sizeDynamic();
      this.sizeUnderlays();
      this.filterCasters();
      // What the last frame's dynamic pass met without a place in the static map was looked for in the one before.
      this.dynamicNode!.missed = false;
      this.commitSlices(a.drawn, this.staticNode!, this.dynamicNode!);
      return true;
    }
    this.unseen = !shown;
    return false;
  }

  /** The static map drawn from here on is `ahead`'s (null: the shown light's again), placed at the next follow. */
  private placeStatic(ahead: CachedShadowNode['ahead']): void {
    this.cancelPendingSlice();
    this.ahead = ahead;
    this.sizeStatic(ahead?.params ?? this.params);
    this.filterCasters();
    this.schedule.forget();
  }

  /** Whether another static map is being drawn beside the shown one: casters of both are drawn from. */
  get changing(): boolean {
    return this.ahead !== null;
  }

  /** Its light gives nothing: no map is drawn until {@link takes} is asked again, and none is as it was then. */
  rest(): void {
    if (this.resting) return;
    this.resting = true;
    this.retune(this.params);
  }

  /**
   * Place the maps for this frame: the dynamic one on `dynamicCentre` (the
   * followed square, whole texels), the static one on `point` snapped to its
   * step. `direction` is normalized.
   *
   * A static map being drawn in slices keeps the place and the direction it was
   * begun with until it is done; the next frame then follows the light and the
   * view to where they are by then. Begun again at each step instead, a map
   * whose light or view steps more often than its slices take is never done,
   * and every slice is lost. Only a jump that leaves the map behind altogether
   * drops it: nothing it holds would be read.
   */
  follow(point: THREE.Vector3, dynamicCentre: THREE.Vector3, direction: THREE.Vector3): void {
    this.shone.copy(direction);
    this.dynamicLight.place(dynamicCentre, direction, this.params.distance);
    const a = this.ahead;
    // Drawn for another light, and not shown before the next frame: it stays where it was drawn.
    if (a !== null && a.drawn !== null) return;
    const p = a?.params ?? this.params;
    const sc = this.schedule;
    if (this.pendingSlice !== null) {
      if (point.distanceTo(sc.centre) < this.staticSize.halfExtent) return;
      this.cancelPendingSlice();
    }
    const step = p.halfExtent * STATIC_SHADOW_STEP;
    // A whole number of texels, so the static grid lines up with the dynamic one.
    const texelStep = Math.max(1, Math.round(step / this.staticSize.texel)) * this.staticSize.texel;
    if (sc.follow(point, a?.direction ?? direction, texelStep, this.reachMode === 'sphere')) this.staticLight.place(sc.centre, sc.direction, p.distance + this.depthPad);
  }

  private cancelPendingSlice(): void {
    if (this.pendingSlice === null) return;
    this.pendingSlice = null;
    this.staticNode?.resetSpareSlice();
  }

  /**
   * The farthest a texel of either map lies from the followed point across the light, along one side of the square
   * (m): the static map's half side, its centre up to a step from the point.
   */
  coverHalf(): number {
    return Math.max(this.params.halfExtent, this.staticSize.halfExtent + this.params.halfExtent * STATIC_SHADOW_STEP);
  }

  /** The static map's stand-in, sized for `p`. */
  private sizeStatic(p: ShadowMaps): void {
    this.staticSize = staticShadowSize(p);
    this.depthPad = p.halfExtent * (STATIC_SHADOW_STEP / 2) + this.staticSize.texel;
    this.staticLight.size(this.staticSize.mapSize, this.staticSize.halfExtent, p.near, p.far + 2 * this.depthPad);
  }

  /** The dynamic map's stand-in as {@link params} has it. Receivers compare against this map alone (the static depths are copied into it): its bias is the light's. */
  private sizeDynamic(): void {
    const p = this.params;
    this.dynamicLight.size(p.mapSize, p.halfExtent, p.near, p.far);
    this.dynamicLight.shadow.bias = p.bias;
    this.dynamicLight.shadow.normalBias = p.normalBias;
  }

  /** What each map takes casters of: the static one those of the light it is drawn for next. */
  private filterCasters(): void {
    if (this.staticNode !== null) this.staticNode.casts = castFilter(this.ahead?.params ?? this.params);
    if (this.dynamicNode !== null) this.dynamicNode.casts = castFilter(this.params);
  }

  private sizeUnderlays(): void {
    this.underlay?.setSize(this.staticSize.mapSize);
    this.shiftUnderlay?.setSize(this.staticSize.mapSize);
  }

  /**
   * Both maps are `params`' from here on, the light, its node and the receivers' programs kept: three keys a lit
   * program by its lights' ids, so a light made again would build every lit program again. Three reallocates a shadow
   * map whose `mapSize` changed at its next draw (its pass sets the target's size, which lets the old texture go), the
   * receivers read the size as a uniform, and the static map is placed and drawn again, whole.
   */
  private retune(params: ShadowMaps): void {
    this.params = params;
    this.placeStatic(null);
    this.sizeDynamic();
    this.sizeUnderlays();
    this.lastPlacement.valid = false;
    this.staticDrawCount += 1;
    this.revision.markDrawnUpdated();
  }

  /** The dynamic map's side now (texels). */
  get mapSize(): number {
    return this.params.mapSize;
  }

  /** The quality tier's sun turn (degrees) past which the static map is drawn again. */
  setTurnDegrees(degrees: number): void {
    this.schedule.setTurnDegrees(degrees);
  }

  /** Draw the static map again on the next frame (a new renderer, settings changed), one in slices from its start: those drawn hold what was before. */
  invalidate(): void {
    this.cancelPendingSlice();
    if (this.ahead !== null) this.ahead.drawn = null;
    this.schedule.due('other');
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
    this.last = this.counts;
    this.counts = { static: 0, dynamic: 0 };
    // Nothing is drawn: what changes is in the map that is drawn once its light gives any.
    if (this.resting) return void this.revision.drain(null);
    if (this.pendingSlice !== null) return;
    const frustum = this.staticLight.shadow.getFrustum();
    const mode = this.reachMode;
    const reach: ChangeReach = (s, box) => (box !== null && mode !== 'sphere' ? frustum.intersectsBox(box) : frustum.intersectsSphere(s));
    const later: ChangeReach | undefined = mode !== 'square' ? undefined : () => true;
    // Static casters that arrived within reach wait (casting through the dynamic map) until they have been quiet a while.
    if (this.revision.settle(reach, this.revision.now(), MERGE_QUIET_MS)) {
      this.schedule.dueWithin(['set arrived']);
      // What the dynamic pass met waiting for the map were the arrivals: they are drawn now.
      if (this.dynamicNode !== null) this.dynamicNode.missed = false;
    }
    const from = this.withinFrom;
    from.clear();
    if (this.revision.drain(reach, from, later)) this.schedule.dueWithin(from);
  }

  /**
   * Build the programs `objects` (held draws of `frameScene`: a set arriving, a voxel world's shadow stand-ins) take in this
   * light's shadow passes before a frame draws them: each map's pass drawn over them alone ({@link PassShadowNode.warm}).
   * What it builds is marked ahead, and with `pipelines` it is there once the promises added settle ({@link buildingAhead}).
   * Returns the passes drawn (0: the maps are not made yet: the first precompile and frame build them).
   */
  warmCasters(renderer: unknown, frameScene: THREE.Scene, objects: readonly THREE.Object3D[], pipelines: Promise<void>[] | null = null): number {
    const s = this.staticNode;
    const d = this.dynamicNode;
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
    return {
      static: this.last.static,
      dynamic: this.last.dynamic,
      waiting: this.dynamicNode?.waiting ?? 0,
      staticTotal: this.totals.static,
      dynamicTotal: this.totals.dynamic,
      staticBy: this.schedule.drawsBy(),
      shadowSources: shadowSourceCounts(),
      viewShare: this.dynamicNode?.view?.share ?? 1,
      bytes: this.staticNode?.targetBytes() ?? 0,
      shiftStrips: this.shiftStrips,
      shiftCasters: this.shiftCasters,
      ...(this.shiftChecker?.counts() ?? {}),
    };
  }

  setup(builder: N): N {
    if (builder.renderer.shadowMap.enabled === false) return undefined;
    if (this.staticNode === null || this.dynamicNode === null) {
      const s = new PassShadowNode(this.staticLight, this.staticLight.shadow, true);
      this.staticNode = s;
      this.dynamicNode = new PassShadowNode(this.dynamicLight, this.dynamicLight.shadow, false);
      this.dynamicNode.staticHolds = (o) => s.drawnWith.has(o);
      this.dynamicNode.staticDrawnWith = s.drawnWith;
      this.revision.setDrawnCheck((o) => s.drawnWith.has(o));
      this.dynamicNode.staticOutside = this.staticOutside;
      // Hoist the frustum reference per pass so multi-bounds reach checks avoid repeated lookups.
      const testFrustum = (sp: THREE.Sphere): boolean => (this.reachFrustum ?? this.staticLight.shadow.getFrustum()).intersectsSphere(sp);
      const reach = (o: THREE.Object3D): boolean => {
        const frustum = this.reachFrustum ?? this.staticLight.shadow.getFrustum();
        const region = casterMeetsRegion(o, testFrustum, this.reachSphere);
        if (region !== null) return region;
        const sphere = casterSphereOf(o, this.reachSphere);
        if (sphere !== null) return frustum.intersectsSphere(sphere);
        const box = worldBoxOf(o, this.reachBox);
        if (box !== null) return frustum.intersectsBox(box);
        return true;
      };
      s.staticReach = reach;
      this.dynamicNode.staticReach = reach;
      this.filterCasters();
      this.schedule.due('other');
    }
    if (this.underlay === null) {
      const target = this.staticNode.ensureTarget(builder);
      this.reversedDepth = builder.renderer.reversedDepthBuffer === true;
      this.underlay = new ShadowUnderlay(target.depthTexture as THREE.DepthTexture, this.staticSize.mapSize, this.reversedDepth);
    }
    const d = this.dynamicNode;
    return Fn((b: N) => {
      this.setupShadowPosition(b);
      return d;
    })();
  }

  /** The kept changes asked of the maps where they stand this frame: one within the static map's reach that the dynamic square takes texels from draws it. */
  private squareTakes(shiftPlan: StaticShiftPlan | null): void {
    const frustum = this.staticLight.shadow.getFrustum();
    const square = this.dynamicLight.shadow.getFrustum();
    const from = this.withinFrom;
    from.clear();
    const takes: ChangeReach = (sp, box) => {
      if (shiftPlan !== null && shiftPlan.changeWhollyInStrips(sp, box)) return false;
      return (box !== null ? frustum.intersectsBox(box) : frustum.intersectsSphere(sp)) && meetsSquare(square, sp, box, SQUARE_REACH_PAD_M);
    };
    if (this.revision.meets(takes, from)) this.schedule.dueWithin(from);
  }

  /** Line the underlay up for this frame: the static texel under each dynamic one, and the depth moved between their ranges. */
  private alignUnderlay(u: ShadowUnderlay): void {
    const dc = this.dynamicLight.shadow.camera;
    const lp = this.lastPlacement;
    const size = lp.valid ? lp.size : this.staticSize.mapSize;
    const half = this.params.mapSize / 2;
    const p = lp.valid
      ? this.tmp.copy(this.dynamicLight.target.position).applyMatrix4(lp.viewProjection)
      : this.tmp.copy(this.dynamicLight.target.position).project(this.staticLight.shadow.camera);
    u.offset.value.set(Math.round(((p.x + 1) / 2) * size - half), Math.round(((1 - p.y) / 2) * size - half));
    const dir = lp.valid ? lp.direction : this.schedule.direction;
    const pos = lp.valid ? lp.position : this.staticLight.position;
    const near = lp.valid ? lp.near : this.staticLight.shadow.camera.near;
    const far = lp.valid ? lp.far : this.staticLight.shadow.camera.far;
    const k = pos.dot(dir) - this.dynamicLight.position.dot(dir);
    u.scale.value = (far - near) / (dc.far - dc.near);
    u.shift.value = (near - dc.near + k) / (dc.far - dc.near);
  }

  private advancePendingSlice(frame: N, s: PassShadowNode, d: PassShadowNode, pending: PendingStaticSlice): void {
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
    this.lastStaticMs = pending.elapsedMs;
    this.deferCount = 0;
    d.missed = false;
    // Drawn for a light that jumped: it takes the map with the next frame ({@link takes}), not amid this one's draws.
    if (this.ahead !== null) this.ahead.drawn = pending;
    else this.commitSlices(pending, s, d);
  }

  /** The spare target `pending`'s slices were drawn into is the static map from here on. */
  private commitSlices(pending: PendingStaticSlice, s: PassShadowNode, d: PassShadowNode): void {
    if (pending.kind === 'shift') {
      const plan = pending.shiftPlan!;
      s.commitShiftSpare(pending.prevDrawn, pending.drawnTotal);
      this.staticDrawCount += 1;
      this.revision.markDrawnUpdated();
      this.underlay?.setSource(s.shadowMap!.depthTexture as THREE.DepthTexture);
      const clean = this.revision.value === pending.startRevision && this.revision.changeCount === pending.startChangeCount;
      if (clean) this.revision.mapShifted((sp, box) => plan.changeWhollyInStrips(sp, box));
      this.shiftStrips += plan.strips.length;
      this.shiftCasters += s.shiftCasters;
      captureStaticPlacement(this.lastPlacement, this.staticLight.target.position, this.staticLight.position, this.schedule.direction, this.staticSize.mapSize, this.staticLight.shadow.camera);
      this.counts.static += 1;
      this.totals.static += 1;
      this.schedule.drawn(true);
    } else {
      d.staticDrawnWith = s.commitWholeSpare(pending.drawnTotal);
      this.staticDrawCount += 1;
      this.revision.markDrawnUpdated();
      this.underlay?.setSource(s.shadowMap!.depthTexture as THREE.DepthTexture);
      const clean = this.revision.value === pending.startRevision && this.revision.changeCount === pending.startChangeCount;
      if (clean) this.revision.mapDrawn();
      this.drawnRevision = pending.startRevision;
      captureStaticPlacement(this.lastPlacement, this.staticLight.target.position, this.staticLight.position, this.schedule.direction, this.staticSize.mapSize, this.staticLight.shadow.camera);
      this.counts.static += 1;
      this.totals.static += 1;
      this.schedule.drawn(false);
    }
  }

  updateBefore(frame: N): void {
    const renderer = frame.renderer;
    if (isPreCompiling(renderer) || this.resting) return;
    const s = this.staticNode;
    const d = this.dynamicNode;
    if (s === null || d === null || s.shadowMap === null || d.shadowMap === null) return;
    // Once per frame and view camera (three's own shadow node does the same). The dynamic map holds what one view reads
    // of it: a view whose render goes on after another's was drawn within it has its own part drawn again.
    if (this.cameraFrame.get(frame.camera) === frame.frameId) {
      if (!this.unseen && d.view !== null && !d.view.isFor(frame.camera)) this.drawDynamic(frame, s, d);
      return;
    }
    this.cameraFrame.set(frame.camera, frame.frameId);
    const intensity = this.light.shadow.intensity;
    this.staticLight.shadow.intensity = intensity;
    this.dynamicLight.shadow.intensity = intensity;
    if (renderer !== this.drawnBy) {
      this.cancelPendingSlice();
      this.schedule.due('other');
      // Its first map is drawn beside the frames: there is none to wait for.
      if (this.ahead !== null && this.drawnBy === null) this.drawnBy = renderer;
    }
    if (this.pendingSlice !== null) {
      this.advancePendingSlice(frame, s, d, this.pendingSlice);
    } else if (this.ahead?.drawn == null) {
      // A static caster the map misses is drawn by the dynamic pass meanwhile; while changes are held it waits for their one redraw.
      threadProfiler.begin(STATIC_CHECK_SPAN);
      let shiftPlan: StaticShiftPlan | null = null;
      if (renderer === this.drawnBy) {
        if (this.shiftMode !== 'off' && this.schedule.canShift) {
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
        if (this.reachMode === 'square' && !this.revision.holding) this.squareTakes(shiftPlan);
        checkStaticCasters(this.schedule, this.revision, this.drawnRevision, d.missed, s.drawnWith);
        // The casters it was drawn without can be drawn now; the dynamic map leaves them to it, so nothing else shows them.
        if (s.leftOut.ready()) {
          s.leftOut.clear();
          this.schedule.due('missed');
        }
      }
      threadProfiler.end(STATIC_CHECK_SPAN);
      d.missed = false;
      if (this.schedule.pending) {
        const now = performance.now();
        const rem = frameArbiter.remainingMs(now, FRAME_SHADOW_RESERVE_MS);
        const defer =
          frameArbiter.inFrame &&
          this.lastPlacement.valid &&
          this.shiftMode !== 'check' &&
          this.schedule.changeOnly &&
          rem !== null &&
          rem < Math.max(STATIC_DEFER_MIN_COST_MS, this.lastStaticMs) &&
          this.deferCount < MAX_STATIC_DEFER_FRAMES;
        if (defer) {
          this.deferCount += 1;
        } else {
          this.deferCount = 0;
          const interval = frameArbiter.intervalMs;
          const canSlice = frameArbiter.inFrame && interval !== null && (this.lastPlacement.valid || this.ahead !== null) && this.shiftMode !== 'check' && renderer === this.drawnBy;
          if (shiftPlan !== null && this.schedule.canShift) {
            if (canSlice && shiftPlan.strips.length > 1 && (interval <= STATIC_SLICE_FAST_INTERVAL_MS || (rem ?? Number.POSITIVE_INFINITY) < STATIC_SHIFT_SLICE_HEADROOM_MS)) {
              const prevDepth = s.shadowMap.depthTexture as THREE.DepthTexture;
              const shiftUnderlay = (this.shiftUnderlay ??= new ShadowUnderlay(prevDepth, this.staticSize.mapSize, this.reversedDepth));
              s.prepareShiftUnderlay(shiftPlan, shiftUnderlay);
              const pending: PendingStaticSlice = {
                kind: 'shift',
                shiftPlan,
                shiftUnderlay,
                nextIndex: 0,
                totalSlices: shiftPlan.strips.length,
                prevDrawn: s.drawn,
                drawnTotal: 0,
                startRevision: this.revision.value,
                startChangeCount: this.revision.changeCount,
                elapsedMs: 0,
              };
              this.pendingSlice = pending;
              this.advancePendingSlice(frame, s, d, pending);
            } else {
              // The static map drawn again (measurements line it up with the frames: a large map is a GPU frame's worth).
              perfMark('tl:shadow:static');
              const prevDepth = s.shadowMap.depthTexture as THREE.DepthTexture;
              const shiftUnderlay = (this.shiftUnderlay ??= new ShadowUnderlay(prevDepth, this.staticSize.mapSize, this.reversedDepth));
              this.reachFrustum = this.staticLight.shadow.getFrustum();
              const t0 = performance.now();
              s.drawShift(frame, shiftPlan, shiftUnderlay);
              this.lastStaticMs = performance.now() - t0;
              this.staticDrawCount += 1;
              this.revision.markDrawnUpdated();
              this.underlay?.setSource(s.shadowMap.depthTexture as THREE.DepthTexture);
              this.revision.mapShifted((sp, box) => shiftPlan.changeWhollyInStrips(sp, box));
              this.shiftStrips += shiftPlan.strips.length;
              this.shiftCasters += s.shiftCasters;
              captureStaticPlacement(this.lastPlacement, this.staticLight.target.position, this.staticLight.position, this.schedule.direction, this.staticSize.mapSize, this.staticLight.shadow.camera);
              if (this.shiftMode === 'check') {
                // `StaticShiftChecker` calls `QuadMesh.render`, which overwrites `frame.scene` and `frame.camera` on the shared `NodeFrame`.
                const checker = (this.shiftChecker ??= new StaticShiftChecker());
                const size = this.staticSize.mapSize;
                const savedScene = frame.scene;
                const savedCamera = frame.camera;
                const captured = checker.captureShifted(renderer, s.shadowMap.depthTexture as THREE.DepthTexture, size);
                frame.scene = savedScene;
                frame.camera = savedCamera;
                if (captured) {
                  this.reachFrustum = this.staticLight.shadow.getFrustum();
                  const whole = s.drawCheckWhole(frame);
                  if (whole !== null) {
                    const sc = this.staticLight.shadow.camera;
                    checker.compareWhole(renderer, whole.depthTexture as THREE.DepthTexture, size, sc.far - sc.near);
                    frame.scene = savedScene;
                    frame.camera = savedCamera;
                  }
                }
              }
              this.counts.static += 1;
              this.totals.static += 1;
              this.schedule.drawn(true);
            }
          } else {
            if (this.reachMode !== 'sphere' && this.schedule.recenterAlong()) {
              this.staticLight.place(this.schedule.centre, this.schedule.direction, (this.ahead?.params ?? this.params).distance + this.depthPad);
            }
            if (canSlice && (this.ahead !== null || interval <= STATIC_SLICE_FAST_INTERVAL_MS || this.lastStaticMs > STATIC_WHOLE_SLICE_COST_MS)) {
              const sc = this.staticLight.shadow.camera;
              s.resetSpareSlice();
              const wholePlan = planWholeSlices(this.staticSize.mapSize, this.staticSize.halfExtent, sc.near, sc.far, sc.matrixWorldInverse, WHOLE_STATIC_SLICES);
              const pending: PendingStaticSlice = {
                kind: 'whole',
                wholePlan,
                nextIndex: 0,
                totalSlices: wholePlan.slices.length,
                prevDrawn: 0,
                drawnTotal: 0,
                startRevision: this.revision.value,
                startChangeCount: this.revision.changeCount,
                elapsedMs: 0,
              };
              this.pendingSlice = pending;
              this.advancePendingSlice(frame, s, d, pending);
            } else {
              perfMark('tl:shadow:static');
              this.reachFrustum = this.staticLight.shadow.getFrustum();
              const t0 = performance.now();
              s.draw(frame);
              this.lastStaticMs = performance.now() - t0;
              this.staticDrawCount += 1;
              this.revision.markDrawnUpdated();
              this.underlay?.setSource(s.shadowMap.depthTexture as THREE.DepthTexture);
              this.revision.mapDrawn();
              this.drawnRevision = this.revision.value;
              this.drawnBy = renderer;
              captureStaticPlacement(this.lastPlacement, this.staticLight.target.position, this.staticLight.position, this.schedule.direction, this.staticSize.mapSize, this.staticLight.shadow.camera);
              this.counts.static += 1;
              this.totals.static += 1;
              this.schedule.drawn(false);
            }
          }
        }
      }
    }
    if (this.unseen) return;
    this.drawDynamic(frame, s, d);
  }

  /** Draw the dynamic map for the view `frame` draws. */
  private drawDynamic(frame: N, s: PassShadowNode, d: PassShadowNode): void {
    const { mapSize, halfExtent, normalBias } = this.params;
    const pad = FOOTPRINT_PAD_M + lookupAsideM() + Math.abs(normalBias) + (FOOTPRINT_PAD_TEXELS * 2 * halfExtent) / mapSize;
    const view = this.footprint !== null && this.footprint.place(frame.camera, this.dynamicLight.shadow.camera as THREE.OrthographicCamera, pad) ? this.footprint : null;
    d.view = view;
    // An empty static map has nothing to copy (a scene with no static casters draws the dynamic map alone).
    const u = this.underlay;
    if (u !== null && s.drawn > 0 && view?.count !== 0) {
      this.alignUnderlay(u);
      u.cover(view);
      d.underlay = u.mesh;
    } else d.underlay = null;
    const os = this.outsideState;
    if (os.rev !== this.revision.value || os.changes !== this.revision.changeCount || os.draws !== this.staticDrawCount) {
      this.staticOutside.clear();
      os.rev = this.revision.value;
      os.changes = this.revision.changeCount;
      os.draws = this.staticDrawCount;
    }
    d.staticOutside = this.pendingSlice === null && this.ahead === null ? this.staticOutside : null;
    // A static caster the map lacks is asked for where the shown map lies, not where the next is being drawn.
    const camera = this.staticLight.shadow.camera as THREE.OrthographicCamera & { reversedDepth?: boolean };
    this.reachFrustum = this.ahead === null ? this.staticLight.shadow.getFrustum() : this.drawnFrustum.setFromProjectionMatrix(this.lastPlacement.viewProjection, camera.coordinateSystem, camera.reversedDepth === true);
    d.draw(frame);
    this.counts.dynamic += 1;
    this.totals.dynamic += 1;
  }

  override dispose(): void {
    this.cancelPendingSlice();
    this.ahead = null;
    this.staticNode?.dispose();
    this.dynamicNode?.dispose();
    this.staticNode = null;
    this.dynamicNode = null;
    this.underlay?.dispose();
    this.underlay = null;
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
    super.dispose();
  }
}
