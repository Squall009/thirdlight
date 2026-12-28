/**
 * The passes of the key light's two shadow maps (`cached-shadow.ts`): three's own shadow pass drawing only the static
 * casters or only the others, the quad that copies the static map's depths under the moving ones, and the stand-in
 * lights the maps are drawn by.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { threadProfiler } from '@thirdlight/shared';

import { INSTANCE_CULLER_KEY, withEmptyInstanceDraws } from './attribute-instancing';
import { targetDepthBytes, worldBoxOf, type StaticShiftPlan, type StaticWholeSlicePlan } from './cached-shadow-shift';
import type { CopyMergedDraws, CopyMergedPass } from './copy-merged-draws';
import { shadowSeesCutaways } from './cutaway-layer';
import { depthOnlyTarget, sizeDepthOnly } from './depth-only-target';
import type { N } from './effects-tsl';
import { frameParts } from './frame-parts';
import { LeftOutDraws, notingLeftOut } from './left-out-draws';
import type { InstanceOcclusion } from './occlusion-instances';
import { drawIntoOwnTarget, type OwnTargetRenderer } from './own-target-draw';
import { passCastersOf } from './pass-casters';
import { passDrawListOf, type PassDrawList } from './pass-draw-list';
import { casterMeetsRegion, casterSphereOf, DrawnCasters, isStaticCaster, type CasterRegionTest } from './shadow-casters';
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

/** A part of the static map drawn on its own: a slice of a whole drawing, or a strip a shift uncovers. */
export type StaticSliceJob =
  | { readonly kind: 'whole'; readonly plan: StaticWholeSlicePlan; readonly sliceIndex: number; readonly clear: boolean }
  | { readonly kind: 'shift'; readonly plan: StaticShiftPlan; readonly underlay: ShadowUnderlay; readonly stripIndex: number; readonly drawOverlap: boolean };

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
  /** Casters drawn into the map by its last pass. */
  drawn = 0;
  /** Drawn before the first caster of each pass (the dynamic map's copy of the static one); null: none. */
  underlay: THREE.Mesh | null = null;
  /** The dynamic pass: what the views that read the map read of it (a moving caster that can shade none of that is left out); null: all of it. */
  views: readonly ViewFootprint[] | null = null;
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
  private readonly meetsView = (sp: THREE.Sphere): boolean => {
    for (const v of this.views!) if (v.meetsSphere(sp)) return true;
    return false;
  };
  /** What the drawing at hand asks of the parts of a draw cast part by part: the strip or slice drawn, or what the views read (null: the whole map); one function a drawing. */
  private meetsPart: CasterRegionTest | null = null;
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
        // A draw cast part by part draws what this map takes of it (none of it now: the map is not without it).
        if (passCastersOf(object)?.pick(rest[1] as THREE.Camera, this.meetsPart) === 0) {
          if (want && !this.checkPass) this.recordDrawn(object);
          return;
        }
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
  /** Whether a moving caster's shadow may fall where a view reads the map (its bounds not known: yes). */
  private shadesView(o: THREE.Object3D): boolean {
    if (this.views === null) return true;
    const region = casterMeetsRegion(o, this.meetsView, this.viewSphere);
    if (region !== null) return region;
    if (casterSphereOf(o, this.viewSphere) !== null) return this.meetsView(this.viewSphere);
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
    return this.meetsView(this.viewSphere.copy(sphere!).applyMatrix4(m.matrixWorld));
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
    list?.beginCasters(this.views === null ? null : this.walked);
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
        this.meetsPart = testStrip;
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
      this.meetsPart = this.mergedDraws = null;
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
      this.meetsPart = testSphere;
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
      this.meetsPart = this.mergedDraws = null;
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
    this.meetsPart = this.views === null ? null : (sp) => this.meetsView(sp);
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
 * each view reads (or the whole map), each texel reading the static texel at
 * the same place (`offset` texels away) and writing its depth moved into the
 * dynamic range (`depth × scale + shift`). Texels where the static map holds nothing, or a
 * caster outside the dynamic map's depth range (the single map would have
 * clipped it), are left as they are.
 */
export class ShadowUnderlay {
  readonly mesh: THREE.Mesh;
  readonly offset = uniform(new THREE.Vector2());
  readonly scale = uniform(1);
  readonly shift = uniform(0);
  /** The polygons' corners in the map's clip space, and whether they are the whole map's. */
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
