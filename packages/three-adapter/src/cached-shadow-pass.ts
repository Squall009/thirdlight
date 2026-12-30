/**
 * The passes of the key light's two shadow maps (`cached-shadow.ts`): three's own shadow pass drawing only the static
 * casters or only the others, the quad that copies the static map's depths under the moving ones, and the stand-in
 * lights the maps are drawn by.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { threadProfiler } from '@thirdlight/shared';

import { INSTANCE_CULLER_KEY, withEmptyInstanceDraws } from './attribute-instancing';
import { MapCasters } from './cached-shadow-casters';
import type { StaticPatchPlan } from './cached-shadow-patch';
import { casterReaches, targetDepthBytes, type StaticShiftPlan, type StaticWholeSlicePlan, type TexelRect } from './cached-shadow-shift';
import { CasterPacks } from './caster-packs';
import { CastersAtOnce } from './casters-at-once';
import type { CopyMergedDraws, CopyMergedPass } from './copy-merged-draws';
import { shadowSeesCutaways } from './cutaway-layer';
import { depthOnlyTarget, sizeDepthOnly } from './depth-only-target';
import type { DepthQuad } from './depth-quad';
import type { N } from './effects-tsl';
import { frameParts } from './frame-parts';
import { LeftOutDraws, notingLeftOut } from './left-out-draws';
import type { InstanceOcclusion } from './occlusion-instances';
import { buildingAhead } from './node-builds';
import { drawIntoOwnTarget, type OwnTargetRenderer } from './own-target-draw';
import { passCastersOf } from './pass-casters';
import { passDrawListOf, type PassDrawList } from './pass-draw-list';
import { DrawnCasters, isStaticCaster, type CasterRegionTest } from './shadow-casters';
import { withPlainShadow, withShadowSources } from './shadow-source';
import { FOOTPRINT_MAX_CORNERS, type ViewFootprint } from './shadow-view-footprint';
import { MOST_VIEWS, STATIC_SHADOW_CAMERA_KEY } from './view-cull';

/** TSL untyped: three's typings lag the node API used here. */
const TSL: N = TSLTyped;
const { Fn, If, Discard, float, int, ivec2, positionGeometry, screenCoordinate, textureLoad, uniform, vec4, NodeUpdateType } = TSL;

/**
 * Each map's draw as a span of the page's thread (inside the frame's draw submit, so in its category): three's walk
 * of the scene for the map's camera, the filter, and the casters' submission.
 */
const STATIC_MAP_SPAN = threadProfiler.span('key light static shadow map', 'render');
const DYNAMIC_MAP_SPAN = threadProfiler.span('key light dynamic shadow map', 'render');

/** A part of the static map drawn on its own: a slice of a whole drawing, a strip a shift uncovers, or a rectangle of the map as it is that is wiped and drawn again. */
export type StaticSliceJob =
  | { readonly kind: 'whole'; readonly plan: StaticWholeSlicePlan; readonly sliceIndex: number; readonly clear: boolean }
  | { readonly kind: 'shift'; readonly plan: StaticShiftPlan; readonly underlay: ShadowUnderlay; readonly stripIndex: number; readonly drawOverlap: boolean }
  | { readonly kind: 'patch'; readonly plan: StaticPatchPlan; readonly wipe: DepthQuad }
  | { readonly kind: 'added'; readonly casters: ReadonlySet<THREE.Object3D> };

/** What a capture calls the pass that draws one. */
const PART_NAMES: Readonly<Record<StaticSliceJob['kind'], string>> = { whole: 'Slice', shift: 'Shift', patch: 'Patch', added: 'Added' };

/** A rectangle of the static map and what meets it, by its bounds. */
interface MapRegion {
  readonly rect: TexelRect;
  readonly sphere: CasterRegionTest;
  box(box: THREE.Box3): boolean;
}

/** Strip `i` of `plan`. */
const stripOf = (plan: StaticShiftPlan, i: number): MapRegion => ({ rect: plan.strips[i]!, sphere: (sp) => plan.sphereMeetsStrip(sp, i), box: (b) => plan.boxMeetsStrip(b, i) });

/** The part of the map `job` draws. */
function regionOf(job: Exclude<StaticSliceJob, { kind: 'added' }>): MapRegion {
  if (job.kind === 'shift') return stripOf(job.plan, job.stripIndex);
  if (job.kind === 'whole') {
    const { plan, sliceIndex: i } = job;
    return { rect: plan.slices[i]!, sphere: (sp) => plan.sphereMeetsSlice(sp, i), box: (b) => plan.boxMeetsSlice(b, i) };
  }
  const { plan } = job;
  return { rect: plan.rect, sphere: (sp) => plan.sphereMeets(sp), box: (b) => plan.boxMeets(b) };
}

/** What a pass over a part of the map uses of three's frame. */
interface PartFrame {
  readonly renderer: {
    autoClear: boolean;
    render(s: THREE.Object3D, c: THREE.Camera): void;
    getRenderObjectFunction(): RenderObjectFn | null;
    setRenderObjectFunction(fn: RenderObjectFn | null): void;
  };
  scene: THREE.Scene;
  camera?: THREE.Camera;
}

/** What three's shadow pass hands a render-object function. */
type RenderObjectFn = (object: THREE.Object3D, ...rest: unknown[]) => void;

export interface ShadowNodeLike {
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
export class PassShadowNode extends ShadowNodeBase {
  /** Three's own function, and it with each caster's material swapped for its shadow source ({@link withShadowSources}). */
  private three: RenderObjectFn | null = null;
  private sourced: RenderObjectFn | null = null;
  private base: RenderObjectFn | null = null;
  private filtered: RenderObjectFn | null = null;
  /** Which casters it takes. */
  readonly casters: MapCasters;
  /** Casters drawn into the map by its last pass. */
  drawn = 0;
  /** Drawn before the first caster of each pass (the dynamic map's copy of the static one); null: none. */
  underlay: THREE.Mesh | null = null;
  /** The frame's list whose casters three looks through for this pass (null: the scene). */
  private list: PassDrawList | null = null;
  private underlaid = false;
  /** The dynamic pass: its recordings (undefined: not asked for yet; null: there are none), and those of the drawing at hand (null: it draws each caster by itself). */
  private recordings: CasterPacks | null | undefined = undefined;
  /** The static pass: who draws past three what of a part of its map it was drawn with before (undefined: not asked for yet; null: nobody). */
  private atOnce: CastersAtOnce | null | undefined = undefined;
  private packs: CasterPacks | CastersAtOnce | null = null;
  /** The static pass: what each caster was drawn with (a change made in place draws the map again). */
  drawnWith = new DrawnCasters();
  /** The dynamic pass: the casters drawn into the static map. */
  staticDrawnWith: DrawnCasters | null = null;
  private readonly hiddenScratch: THREE.Object3D[] = [];
  /** What stands for now and lies in a strip of the last shift in part, but was not in the map before: a part of it is there, and it is to be drawn whole. */
  readonly partly: THREE.Object3D[] = [];
  /** What the map lacks and is to be drawn into it whole (null: nobody says). */
  awaited: ReadonlySet<THREE.Object3D> | null = null;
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
  /** The casters of the part of the map drawn now ({@link drawPart}). */
  private partCasters: THREE.Object3D[] | null = null;
  /** Active shift state during one `updateShadow` call (null for whole draws). */
  private activeShift: { readonly plan: StaticShiftPlan; readonly underlay: ShadowUnderlay } | null = null;
  private activeSliceJob: StaticSliceJob | null = null;
  /** Reusable scene holding only the shift overlap quad during the first render of a shift. */
  private shiftScene: THREE.Scene | null = null;
  /** What the drawing at hand asks of the parts of a draw cast part by part: the strip or slice drawn, or what the views read (null: the whole map); one function a drawing. */
  private meetsPart: CasterRegionTest | null = null;
  /** Scratch bounds for per-strip reach tests during a shift, and of what leaves. */
  private readonly shiftSphere = new THREE.Sphere();
  private readonly leftAt = new THREE.Sphere();
  private readonly shiftBox = new THREE.Box3();
  /** When true (bench-only whole comparison), skip mutating `drawnWith` and `drawn`. */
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
    this.casters = new MapCasters(staticPass);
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
          // (They go over it as all others do.)
          if (this.packs !== null) this.drawn += this.packs.draw(rest[0] as THREE.Scene, rest[1] as THREE.Camera, (o) => this.filtered!(o, rest[0], rest[1], (o as THREE.Mesh).geometry, (o as THREE.Mesh).material, null, ...rest.slice(5)));
        }
        if (object === u) return;
        const { casters, packs } = this;
        // A caster outside the light's shadow caster mask is in neither map.
        if (casters.allows !== null && !casters.allows(object)) return;
        const isStatic = isStaticCaster(object);
        const cast = passCastersOf(object);
        const takes = casters.of(object, isStatic, cast);
        if (takes === 'nothing') return;
        // A draw cast part by part draws what this map takes of it (none of it now: the map is not without it).
        if (cast?.pick(rest[1] as THREE.Camera, this.meetsPart, takes) === 0) {
          if (takes === null) this.holds(object, isStatic);
          return;
        }
        const merged = this.mergedDraws;
        if (merged !== null && merged.mergedPath === 'first-instance' && (isStatic || !want)) {
          this.holds(object, isStatic);
          const pass: CopyMergedPass = want ? 'static' : 'other';
          const taken = merged.takeForPass(object, pass);
          if (taken === 'suppress') return;
          if (taken !== 'none') {
            if (!this.checkPass) this.drawn += 1;
            base(taken.mesh, rest[0], rest[1], taken.geometry, taken.material, ...rest.slice(4));
            return;
          }
        }
        this.holds(object, isStatic);
        if (!this.checkPass) this.drawn += 1;
        packs?.drawing();
        base(object, ...rest);
        packs?.drew(object);
      };
    }
    return this.filtered!;
  }

  /** The static map holds what it was drawn with of `object`: all of it, or what of it stands where it is not marked static. */
  private readonly holds = (object: THREE.Object3D, isStatic: boolean): void => {
    if (!this.staticPass || this.checkPass) return;
    if (isStatic) this.recordDrawn(object);
    else for (const o of this.casters.standing) this.recordDrawn(o);
  };

  private recordDrawn(object: THREE.Object3D): void {
    if (this.partCasters !== null) this.partCasters.push(object);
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
    const list = passDrawListOf((frame as { scene: THREE.Object3D }).scene);
    const { casters } = this;
    if (list === null) this.hideHeld(this.staticDrawnWith);
    else if (casters.holding === null) list.beginCasters(casters.walked);
    else {
      this.packs = this.packsOf((frame as PartFrame).renderer);
      list.beginCastersOver(casters, this.packs);
    }
    this.list = list;
    try {
      super.renderShadow(frame);
      list?.end();
      // If every caster was hidden, the object filter never ran to emit the underlay; copy the static depths now.
      if (!this.underlaid && this.underlay !== null) {
        this.underlaid = true;
        const nodeFrame = frame as PartFrame;
        const { renderer, scene, camera } = nodeFrame;
        const quadScene = (this.shiftScene ??= new THREE.Scene());
        quadScene.matrixWorldAutoUpdate = false;
        quadScene.overrideMaterial = null;
        (quadScene as unknown as { children: THREE.Object3D[] }).children = [this.underlay];
        try {
          this.drawPlain(renderer, quadScene);
        } finally {
          (quadScene as unknown as { children: THREE.Object3D[] }).children = [];
          nodeFrame.scene = scene;
          if (camera !== undefined) nodeFrame.camera = camera;
        }
      }
    } finally {
      list?.end();
      this.list = null;
      this.packs?.end();
      this.packs = null;
      const hidden = this.hiddenScratch;
      for (let i = 0; i < hidden.length; i += 1) hidden[i]!.visible = true;
      hidden.length = 0;
    }
  }

  /** The recordings the dynamic map about to be drawn is drawn out of (null: none; they go over the static map's depths). */
  private packsOf(renderer: object): CasterPacks | null {
    const { underlay } = this;
    if (this.recordings === undefined) this.recordings = CasterPacks.for(renderer);
    if (this.recordings === null || underlay === null) return null;
    // (What a caster is chosen by is this drawing's camera, which three places as it begins.)
    this.shadow.updateMatrices(this.light as unknown as THREE.Light);
    return this.recordings.begin(this.shadow.camera, this.casters, this.meetsPart, underlay) ? this.recordings : null;
  }

  /** Where three walks the scene itself for the dynamic map: hide what is in the static map, and the static casters found out of its reach, so that it passes them by. */
  private hideHeld(held: DrawnCasters): void {
    const hide = (o: THREE.Object3D): void => {
      if (!o.visible || o.children.length > 0) return;
      o.visible = false;
      this.hiddenScratch.push(o);
    };
    const hideStatic = (o: THREE.Object3D): void => {
      if (isStaticCaster(o)) hide(o);
    };
    held.forEachObject(hideStatic);
    if (this.casters.stands !== null) held.forEachStanding(hide);
    this.casters.outside?.forEach(hideStatic);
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
    let stripDrawn = 0;
    this.renderParts(frame as PartFrame, 'Shift', (f) => {
      this.drawOverlap(f, plan, underlay);
      // Keep the copied overlap (autoClear off) and rasterize each uncovered strip with the map's own camera.
      f.renderer.autoClear = false;
      for (let i = 0; i < plan.strips.length; i += 1) {
        this.drawRegion(f, stripOf(plan, i));
        stripDrawn += this.drawn;
      }
    });
    this.shiftCasters = stripDrawn;
  }

  private renderSlice(frame: unknown, job: StaticSliceJob): void {
    this.renderParts(frame as PartFrame, PART_NAMES[job.kind], (f) => {
      if (job.kind === 'added') {
        const { width, height } = this.shadowMap!;
        f.renderer.autoClear = false;
        this.casters.adding = job.casters;
        try {
          this.drawCasters(f, { x: 0, y: 0, width, height }, (o) => job.casters.has(o), null);
        } finally {
          this.casters.adding = null;
        }
        return;
      }
      if (job.kind === 'shift' && job.drawOverlap) this.drawOverlap(f, job.plan, job.underlay);
      f.renderer.autoClear = job.kind === 'whole' && job.clear;
      this.drawRegion(f, regionOf(job));
      // Nothing stands there now: what the patch held goes all the same.
      if (job.kind === 'patch' && !this.underlaid) this.drawPlain(f.renderer, job.wipe.scene);
    });
  }

  /** Run `draw`, which draws parts of the map, with the map placed; the renderer, the frame and the map are as they were after it. */
  private renderParts(nodeFrame: PartFrame, name: string, draw: (frame: PartFrame) => void): void {
    const { shadow, shadowMap, light } = this;
    if (shadowMap === null) return;
    const { renderer, scene, camera } = nodeFrame;
    shadow.updateMatrices(light as unknown as THREE.Light);
    shadowMap.setSize(shadow.mapSize.width, shadow.mapSize.height, shadowMap.depth);
    const prevAutoClear = renderer.autoClear;
    const prevScissor = shadowMap.scissor.clone();
    const prevScissorTest = shadowMap.scissorTest;
    const prevSceneName = scene.name;
    const prevRoFn = renderer.getRenderObjectFunction();
    shadowMap.scissorTest = true;
    scene.name = `Shadow Map ${name} [ ${light.name || 'ID: ' + light.id} ]`;
    try {
      draw(nodeFrame);
    } finally {
      nodeFrame.scene = scene;
      if (camera !== undefined) nodeFrame.camera = camera;
      scene.name = prevSceneName;
      renderer.setRenderObjectFunction(prevRoFn);
      renderer.autoClear = prevAutoClear;
      shadowMap.scissor.copy(prevScissor);
      shadowMap.scissorTest = prevScissorTest;
    }
  }

  /** Clear the entire destination target (WebGPU loadOp clear ignores scissor) and copy the texels a shift keeps. */
  private drawOverlap({ renderer }: PartFrame, plan: StaticShiftPlan, underlay: ShadowUnderlay): void {
    const { dst } = plan.overlap;
    const quadScene = (this.shiftScene ??= new THREE.Scene());
    quadScene.matrixWorldAutoUpdate = false;
    quadScene.overrideMaterial = null;
    (quadScene as unknown as { children: THREE.Object3D[] }).children = [underlay.mesh];
    this.shadowMap!.scissor.set(dst.x, dst.y, dst.width, dst.height);
    renderer.autoClear = true;
    this.drawPlain(renderer, quadScene);
    (quadScene as unknown as { children: THREE.Object3D[] }).children = [];
  }

  /** Draw a quad's own scene with the map's camera, as three draws any (the pass's filter has no say in it). */
  private drawPlain(renderer: PartFrame['renderer'], quad: THREE.Scene): void {
    const roFn = renderer.getRenderObjectFunction();
    renderer.setRenderObjectFunction(null);
    try {
      renderer.render(quad, this.shadow.camera);
    } finally {
      renderer.setRenderObjectFunction(roFn);
    }
  }

  /** Whether a static caster meets a part of the map (its bounds not known: yes). */
  private meetsRegion(o: THREE.Object3D, { sphere, box }: MapRegion): boolean {
    return casterReaches(o, sphere, box, this.shiftSphere, this.shiftBox, true);
  }

  /** Draw the static casters that meet `region` into its rectangle, over what is there; `drawn` counts them. */
  private drawRegion(frame: PartFrame, region: MapRegion): void {
    this.drawCasters(frame, region.rect, (o) => this.meetsRegion(o, region), region.sphere);
  }

  /** Draw the static casters `takes` says into `rect`, over what is there (`meets`: the parts of those that are cast part by part; null: all); `drawn` counts them. */
  private drawCasters({ renderer, scene }: PartFrame, rect: TexelRect, takes: (o: THREE.Object3D) => boolean, meets: CasterRegionTest | null): void {
    const host = scene.userData[INSTANCE_CULLER_KEY] as Partial<InstanceOcclusion> | undefined;
    const merged = host?.mergedPath === 'first-instance' && host.mergedDraws !== undefined ? host.mergedDraws : null;
    const { casters } = this;
    const baseReach = casters.reach;
    let asked: THREE.Object3D | null = null;
    let reached = false;
    // (What is drawn is mostly a small part of what the map reaches. One that is handed on is asked about twice in a row.)
    const reach = (o: THREE.Object3D): boolean => {
      if (o !== asked) reached = takes(o) && (baseReach === null || baseReach(o));
      asked = o;
      return reached;
    };
    this.shadowMap!.scissor.set(rect.x, rect.y, rect.width, rect.height);
    casters.reach = reach;
    this.meetsPart = meets;
    this.drawn = 0;
    const list = passDrawListOf(scene);
    try {
      withEmptyInstanceDraws((shown) => {
        if (merged !== null) {
          merged.beginPass('static', (row) =>
            row.mesh.visible &&
            row.mesh.castShadow &&
            isStaticCaster(row.mesh) &&
            (casters.allows === null || casters.allows(row.mesh)) &&
            reach(row.mesh),
          );
          this.mergedDraws = merged;
        }
        const stands = (o: THREE.Object3D): boolean => casters.mayStand(o, reach);
        if (casters.adding !== null) list?.beginAdded(casters.adding, stands, shown);
        else list?.beginCasters(stands, shown, meets, (this.packs = this.pastThree(renderer, meets)));
        this.list = list;
        renderer.render(scene, this.shadow.camera);
      }, reach);
    } finally {
      list?.end();
      this.packs?.end();
      this.packs = this.list = this.mergedDraws = null;
      casters.reach = baseReach;
      this.meetsPart = null;
    }
  }

  /** Who draws casters of the part of the map at hand past three, over what is drawn before the first of them (null: nobody, or nothing is). */
  private pastThree(renderer: object, meets: CasterRegionTest | null): CastersAtOnce | null {
    if (this.underlay === null || !this.staticPass || this.checkPass) return null;
    if (this.atOnce === undefined) this.atOnce = CastersAtOnce.forKept(renderer);
    const { atOnce } = this;
    return atOnce?.begin(this.shadow.camera, this.casters, meets, this.underlay, this.holds) === true ? atOnce : null;
  }

  /**
   * Draw the rectangle of `plan` again in the map as it is: what it held goes (`wipe` writes the far depth), and the
   * static casters that meet it are drawn. What met it before and is none of them is in the map no more. Returns
   * those the map held nothing of before: it holds a part of each.
   */
  drawPatch(frame: unknown, plan: StaticPatchPlan, wipe: DepthQuad): readonly THREE.Object3D[] {
    const { underlay } = this;
    const job = { kind: 'patch', plan, wipe } as const;
    this.underlay = wipe.mesh;
    let casters: readonly THREE.Object3D[];
    try {
      casters = this.drawPart(frame, job);
    } finally {
      this.underlay = underlay;
    }
    this.leftOut.take(this.spareLeftOut);
    const region = regionOf(job);
    return this.drawnWith.drawnAgain(casters, (o) => this.meetsRegion(o, region), region.sphere);
  }

  /**
   * Draw `casters`, which the map lacks, over what is in it: it holds them from now on, unless one of them cannot be drawn
   * yet. What of them does not stand any more is left out. Of what only stands for now a map holds a thing with levels of
   * detail or it does not: all meshes it is drawn with now go in together.
   */
  drawAdded(frame: unknown, casters: ReadonlySet<THREE.Object3D>): void {
    const added = new Set(casters);
    for (const o of casters) if (!isStaticCaster(o)) for (const level of this.casters.levelsOf(o)) added.add(level);
    const drawn = this.drawPart(frame, { kind: 'added', casters: added });
    if (this.spareLeftOut.any()) this.spareLeftOut.clear();
    else for (const o of drawn) this.drawnWith.add(o);
  }

  /** Draw a part of the map as it is, by itself. Returns the casters drawn (what cannot be drawn yet is noted in `spareLeftOut`). */
  private drawPart(frame: unknown, job: StaticSliceJob): readonly THREE.Object3D[] {
    const before = this.drawn;
    const casters: THREE.Object3D[] = (this.partCasters = []);
    this.underlaid = false;
    threadProfiler.begin(STATIC_MAP_SPAN);
    const at = frameParts.on ? performance.now() : 0;
    this.activeSliceJob = job;
    try {
      this.updateShadow(frame);
    } finally {
      this.activeSliceJob = null;
      this.partCasters = null;
      this.underlaid = false;
      threadProfiler.end(STATIC_MAP_SPAN);
      if (frameParts.on) frameParts.nested(performance.now() - at);
    }
    this.drawn += before;
    return casters;
  }

  /** What the map was drawn with and does not reach where it is now is let go. */
  private letGo(): void {
    const { reach } = this.casters;
    if (reach !== null) this.drawnWith.drop((o) => !reach(o));
  }

  /**
   * What the strips of `plan` were drawn with is in the map from now on. One that only stands for now, was not in the
   * map before and lies in the part of it that is kept as well is not whole there: it is still to be drawn ({@link partly}).
   * Nor is a static one that waited to be drawn into the map ({@link awaited}): it goes on waiting.
   */
  private takeStrips(plan: StaticShiftPlan): void {
    const strips = this.spareDrawnWith;
    strips.forEachObject((o) => {
      if (this.awaited?.has(o) !== true) this.drawnWith.add(o);
    });
    strips.forEachStanding((o, at) => {
      if (this.drawnWith.has(o) || plan.changeWhollyInStrips(at, null)) this.drawnWith.add(o);
      else this.partly.push(o);
    });
    strips.clear();
  }

  /** `o`, which stood, is not where or as it was drawn: the map is without it from now on, and so is one being drawn beside it ({@link DrawnCasters.leaves}). */
  leaves(o: THREE.Object3D, out: THREE.Sphere): boolean {
    const held = this.drawnWith.leaves(o, out);
    if (!this.spareDrawnWith.leaves(o, this.leftAt)) return held;
    if (held) out.union(this.leftAt);
    else out.copy(this.leftAt);
    return true;
  }

  /** Have what `quad` takes to be drawn in this map made, the pipeline by the driver meanwhile: it is drawn into one texel of the map's formats. What it lacks until then is noted in `lacks`. */
  warmQuad(renderer: object, quad: DepthQuad, lacks: LeftOutDraws): void {
    this.warmTarget ??= depthOnlyTarget(1, 'ShadowDepthTexture');
    const r = renderer as OwnTargetRenderer & PartFrame['renderer'];
    const target = this.warmTarget;
    buildingAhead(() => drawIntoOwnTarget(r, target, () => notingLeftOut(renderer, lacks, () => this.drawPlain(r, quad.scene))), []);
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
    this.activeDrawnWith = this.spareDrawnWith;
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

  commitShiftSpare(plan: StaticShiftPlan, prevDrawn: number, shiftCasters: number): void {
    const prev = this.shadowMap!;
    this.shadowMap = this.spareTarget!;
    this.spareTarget = prev;
    this.takeStrips(plan);
    // What the map lacked it lacks in the part it keeps.
    this.leftOut.take(this.spareLeftOut);
    this.shiftCasters = shiftCasters;
    this.drawn = prevDrawn + shiftCasters;
    this.underlaid = false;
    this.letGo();
  }

  resetSpareSlice(): void {
    this.spareDrawnWith.clear();
    this.spareLeftOut.clear();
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
    this.activeDrawnWith = this.spareDrawnWith;
    try {
      this.updateShadow(frame);
    } finally {
      this.activeShift = null;
      this.activeDrawnWith = null;
      this.mergedDraws = null;
      threadProfiler.end(span);
      if (frameParts.on) frameParts.nested(performance.now() - at);
    }
    this.takeStrips(plan);
    this.drawn = prevDrawn + this.shiftCasters;
    this.letGo();
  }

  /** Bench-only whole draw into the spare target without touching `drawnWith`, `drawn`, or `shadowMap`. */
  drawCheckWhole(frame: unknown): THREE.RenderTarget | null {
    const shifted = this.shadowMap;
    const spare = this.ensureSpareTarget();
    if (shifted === null) return null;
    const host = (frame as { scene?: THREE.Scene }).scene?.userData[INSTANCE_CULLER_KEY] as Partial<InstanceOcclusion> | undefined;
    const merged = host?.mergedPath === 'first-instance' && host.mergedDraws !== undefined ? host.mergedDraws : null;
    const { allows, reach } = this.casters;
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
            (allows === null || allows(row.mesh)) &&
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
    this.casters.begin();
    this.underlaid = false;
    this.drawnWith.clear();
    this.leftOut.clear();
    this.meetsPart = this.casters.views === null ? null : (sp) => this.casters.meetsView(sp);
    const span = this.staticPass ? STATIC_MAP_SPAN : DYNAMIC_MAP_SPAN;
    threadProfiler.begin(span);
    const at = frameParts.on ? performance.now() : 0;
    const host = (frame as { scene?: THREE.Scene }).scene?.userData[INSTANCE_CULLER_KEY] as Partial<InstanceOcclusion> | undefined;
    const merged = host?.mergedPath === 'first-instance' && host.mergedDraws !== undefined ? host.mergedDraws : null;
    try {
      const { allows, reach, held, outside } = this.casters;
      if (this.staticPass) {
        withEmptyInstanceDraws(() => {
          if (merged !== null) {
            merged.beginPass('static', (row) =>
              row.mesh.visible &&
              row.mesh.castShadow &&
              isStaticCaster(row.mesh) &&
              (allows === null || allows(row.mesh)) &&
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
            (allows === null || allows(row.mesh)) &&
            (!isStaticCaster(row.mesh) || (!(held?.(row.mesh) ?? false) && !(outside?.has(row.mesh) ?? false) && (reach === null || reach(row.mesh)))),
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
    this.recordings?.dispose();
    this.atOnce?.dispose();
    this.recordings = this.atOnce = null;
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
 * each view reads (or the whole map), each texel reading the static texel at
 * the same place (`offset` texels away) and writing its depth moved into the
 * dynamic range (`depth × scale + shift`). Texels where the static map holds
 * nothing, or a caster past that range's far end, are left as they are. The
 * static map begins some metres nearer to the light than the dynamic one: a
 * caster from there is written at the dynamic map's near end (`pressed`). It
 * shades what lies behind it, and what stands right behind it is in neither map
 * but under it. From one static map into the next it is left out, as a whole
 * drawing of that one would clip it.
 */
export class ShadowUnderlay {
  readonly mesh: THREE.Mesh;
  readonly offset = uniform(new THREE.Vector2());
  readonly scale = uniform(1);
  readonly shift = uniform(0);
  /** A depth is written no nearer than this (0: held at the near end; −1: what lies before that is left out). A uniform: the first step of a static map builds no program beside the one each frame draws with. */
  readonly nearest = uniform(-1);
  /** The polygons' corners in the map's clip space, and whether they are the whole map's. */
  private readonly corners: THREE.BufferAttribute;
  private whole = false;
  /** The source depth texture node (swapped on ping-pong target flips with no new program). */
  private readonly source: N;
  /** The static map's last texel (a uniform: a resized map builds no program). */
  private readonly last = uniform(0);
  constructor(staticDepth: THREE.DepthTexture, staticSize: number, reversed: boolean, pressed = false) {
    this.setSize(staticSize);
    if (pressed) this.nearest.value = 0;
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
    const moved = forward.mul(this.scale).add(this.shift).max(this.nearest);
    m.depthNode = Fn(() => {
      const outside = raw.x.lessThan(0).or(raw.y.lessThan(0)).or(raw.x.greaterThan(last)).or(raw.y.greaterThan(last));
      If(outside.or(forward.greaterThanEqual(1)).or(moved.lessThan(0)).or(moved.greaterThanEqual(1)), () => {
        Discard();
      });
      return reversed ? float(1).sub(moved) : moved;
    })();
    // A fan over each convex polygon's corners: its triangles share their edges, so it draws no texel twice or misses one
    // (one that lies in two polygons is written twice, with the same depth).
    this.corners = new THREE.BufferAttribute(new Float32Array(MOST_VIEWS * FOOTPRINT_MAX_CORNERS * 3), 3);
    this.corners.setUsage(THREE.DynamicDrawUsage);
    const fans: number[] = [];
    for (let at = 0; at < MOST_VIEWS * FOOTPRINT_MAX_CORNERS; at += FOOTPRINT_MAX_CORNERS) {
      for (let i = 1; i < FOOTPRINT_MAX_CORNERS - 1; i += 1) fans.push(at, at + i, at + i + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', this.corners);
    g.setIndex(fans);
    this.mesh = new THREE.Mesh(g, m);
    this.cover(null);
    this.mesh.name = 'static shadow underlay';
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
  }
  /** Draw over what each of `views` reads of the map (null: the whole map). */
  cover(views: readonly ViewFootprint[] | null): void {
    if (views === null && this.whole) return;
    this.whole = views === null;
    const out = this.corners.array as Float32Array;
    let fans = 0;
    /** Triangles of the last fan (those before it are drawn to their ends). */
    let last = 0;
    if (views === null) {
      out.set(WHOLE_MAP);
      fans = 1;
      last = WHOLE_MAP.length / 3 - 2;
    } else {
      for (const v of views) {
        if (v.count === 0) continue;
        const at = fans * FOOTPRINT_MAX_CORNERS * 3;
        const end = at + v.clipCorners(out, at) * 3;
        // The corners it has not are its last one's: nothing is drawn between them.
        for (let i = end; i < at + FOOTPRINT_MAX_CORNERS * 3; i += 1) out[i] = out[i - 3]!;
        last = v.count - 2;
        fans += 1;
      }
    }
    this.mesh.geometry.setDrawRange(0, (Math.max(0, fans - 1) * (FOOTPRINT_MAX_CORNERS - 2) + last) * 3);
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
export class ShadowStandIn extends THREE.Object3D {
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
