/**
 * The shadow atlas on the GPU and its frame: ONE depth texture per renderer
 * that every shadowed local light draws its shadow into, a tile for a
 * spot, a tile a face for a point light (six) or an area light (five; six
 * when it lights both sides) (`shadow-atlas.ts` plans which and how
 * large), sampled by the light loop (`cluster-lights.ts`) through the shadow
 * record each light's cluster record names. It replaces a shadow map (and a
 * texture unit, and a program key) per light.
 *
 * - **The texture.** A square `DepthTexture` of the quality level's side,
 *   16-bit (`depth16unorm` / `DEPTH_COMPONENT16`: a spot's depth range is
 *   its reach, so 16 bits hold it), compared in hardware with linear
 *   filtering, in a target with no colour attachment (`depth-only-target.ts`):
 *   8, 32 and 128 MiB at 2,048, 4,096 and 8,192.
 * - **Drawing a tile.** Through three's own shadow pass: the scene drawn with
 *   three's shadow material as the override and three's shadow
 *   render-object function (a stand-in light's `ShadowNode` gives both), so
 *   alpha-masked, see-through, bending and instanced casters draw into a
 *   tile exactly as into a light's own shadow map; a layered light's
 *   shadow-caster mask filters the casters. Each is drawn from its shadow
 *   source (`shadow-source.ts`), as in the key light's maps, so casters
 *   that cast alike share a program. The render target's viewport is
 *   the tile, with no clear (the other tiles stay): the tile's old depth is
 *   wiped by a quad drawn first at the far depth with the depth test off.
 * - **A spot's camera** is three's spot shadow camera (its cone's angle,
 *   near 0.5 m), reaching as far as the light's range (its reach without
 *   one): the depth's range is what the light lights. **A face's camera** is
 *   three's point-light face camera (90°, near 0.5 m; `shadow-cube.ts`) at
 *   the light, an area light's at its rectangle's middle, turned with it.
 * - **Records.** Each tiled light's shadow record (`cluster-pack.ts`
 *   `ClusterShadows`): a spot's world → atlas (the camera's projection and
 *   view, then the tile's place; the depth as its tile stores it, by the
 *   renderer's coordinate system), the tile, the shadow's strength, and its
 *   biases; a light seen through faces its frame, its faces' tiles and the
 *   terms of their stored depth. A spot projecting a cookie has its record
 *   without a tile too (its projection, no strength).
 * - **Redraws**, told to the plan a view at a time: all views when the light
 *   moved or turned (its cameras were placed anew) or the static casters
 *   changed anywhere (their revision); else those that hold a static change
 *   reported where it happened (a voxel chunk meshed again, a static object
 *   listed) or something that came, left or was shown, those a posed one was
 *   drawn in and has left, and how far what moves in each went, as the light
 *   sees it (the frame's movers). A tile drawn before the pipeline of one of
 *   its casters was there is drawn again once it is (`left-out-draws.ts`).
 * - **A wall under fire.** A static change draws all a view holds again, and a
 *   voxel wall that is shot at is meshed again every few frames. So a view
 *   shows the first change at once, and gathers those that follow for a second.
 *   Where it was all reported with its place, and the view is otherwise as it
 *   was drawn, the part of the tile it lies in alone is wiped and drawn again
 *   (`shadow-patch.ts`): a hole in a wall is a few of the hundred casters a view
 *   holds.
 * - **What stands still is kept.** A view that something moves in is drawn
 *   again every few frames, and nearly all it holds has not changed. So the
 *   second time its casters that stand are due unchanged they are drawn into
 *   a texture of their own, at the tile's place; from then on a redraw copies
 *   their depth from there (one quad, in place of the wipe) and draws only
 *   what moves over it. What stands is what is marked static
 *   (`isStaticCaster`) and any placed model that has not moved for a while
 *   (`scene-movers.ts`). One of those not marked static that comes to stand
 *   is drawn over them, by itself; where one is gone, stands no more or wears
 *   something else, its place alone is drawn again (`stood-in-view.ts`): the
 *   pieces of what broke come to rest one after another. All of them are drawn
 *   there again when the light moved, or something changed nobody knows where. A light that
 *   moves all the time, or stands in a place still being built, never comes
 *   to the second time: its casters are drawn at once, as in a view nothing
 *   moves in. The texture, as large as the atlas, is made at the first need.
 * - **Another level of detail waits.** A picture taken on the way through a
 *   place changes the level of something near most of its lamps every few
 *   frames, or which of its neighbours it is drawn together with, and what
 *   stands there casts nearly the same shadow all along: a level's error
 *   grows with the distance it is drawn at, as a tile's texels do. So what the
 *   views near it hold is kept, and drawn again once that has been the same
 *   for a while, a view a frame; a tile of another size is drawn as it then is.
 * - **A light that waits for its turn after it moved** is sampled from where
 *   its tiles were drawn (its record keeps that place): depth drawn from one
 *   place and compared from another shades whole walls for a frame. A spot
 *   projecting a cookie is the exception, its record places the cookie too.
 * - **A view's draws**: the casters are looked up once a frame, and three is
 *   handed those near the light (`pass-draw-list.ts`), not the whole scene
 *   for each view. A caster it drew as it was is drawn past it from then on
 *   (`casters-at-once.ts`).
 *
 * Diagnostics: `renderer.shadowAtlas` (side, lights, tiled, waiting, tiles
 * and texels drawn a frame, the share of the atlas in tiles, MiB).
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import type { TexelRect } from './cached-shadow-shift';
import type { ClusterLights } from './cluster-build';
import type { ClusterGpu } from './cluster-gpu';
import { ClusterShadows } from './cluster-pack';
import type { N } from './effects-tsl';
import { LIGHT_LAYERS_ALL } from '@thirdlight/project-model';

import { INSTANCE_CULLER_KEY } from './attribute-instancing';
import { thingOf, type StandsSince } from './caster-looks';
import { CastersAtOnce } from './casters-at-once';
import type { CopyMergedDraws } from './copy-merged-draws';
import { shadowSeesCutaways } from './cutaway-layer';
import { depthOnlyTarget } from './depth-only-target';
import { DepthQuad, wipeQuad } from './depth-quad';
import { objectLightLayers } from './light-layers';
import { LeftOutDraws, notingLeftOut } from './left-out-draws';
import { buildingAhead } from './node-builds';
import type { InstanceOcclusion } from './occlusion-instances';
import { drawIntoOwnTarget, type OwnTargetRenderer } from './own-target-draw';
import { passCastersOf, type CastersTaken } from './pass-casters';
import { PassDrawList, type CasterPart } from './pass-draw-list';
import type { FrameMovers } from './scene-movers';
import { ShadowAtlasPlan, shadowRank, type AtlasRequest, type AtlasTile, type ShadowAtlasDiagnostics } from './shadow-atlas';
import { AREA_BACK_FACE, CUBE_FACES, cubeDepthTerms, placeCubeFace } from './shadow-cube';
import { BOX_NUMBERS, castsNear, isPreCompiling, isStaticCaster, type LocalShadowChanges } from './shadow-casters';
import { lampPatchesOn, seesPart, ViewPatch } from './shadow-patch';
import { withPlainShadow, withShadowSources, type ShadowRenderObjectFn } from './shadow-source';
import { CastersAlone } from './shadow-warm';
import { CameToStand, StoodInView } from './stood-in-view';

const TSL: N = TSLTyped;
const { ivec2, screenCoordinate, textureLoad } = TSL;

type StateFns = { resetRendererAndSceneState(r: unknown, s: THREE.Scene, state: object): object; restoreRendererAndSceneState(r: unknown, s: THREE.Scene, state: object): void };
/** three's own save, reset and restore of the renderer and scene state around a shadow pass. */
const RendererUtils = (THREE as unknown as { RendererUtils: StateFns }).RendererUtils;

/** A shadow camera's near plane (m): three's spot and point shadow cameras'. */
export const SHADOW_CAMERA_NEAR = 0.5;
/** Depth bias (three's convention: added to the compared depth; toward the light is negative). */
export const ATLAS_DEPTH_BIAS = -0.0002;
/** The receiving point moves along its normal this many of its tile's texels (their size where it is). */
export const ATLAS_NORMAL_BIAS_TEXELS = 1;

/** What a renderer offers the atlas (either backend). */
export interface AtlasRenderer extends OwnTargetRenderer {
  readonly coordinateSystem: number;
  readonly reversedDepthBuffer?: boolean;
  autoClear: boolean;
  render(scene: THREE.Object3D, camera: THREE.Camera): void;
  setRenderObjectFunction(fn: unknown): void;
  getRenderObjectFunction(): unknown;
  shadowMap: { type: number };
}

type RenderObjectFn = (object: THREE.Object3D, scene: THREE.Scene, camera: THREE.Camera, geometry: THREE.BufferGeometry, material: THREE.Material, group: unknown, lightsNode?: unknown, clippingContext?: unknown, passId?: unknown) => void;

type DepthTarget = THREE.RenderTarget & { depthTexture: THREE.DepthTexture };

/** A square target of the atlas's formats (a pipeline is made for those): a 16-bit depth texture and nothing else. */
function atlasTarget(side: number, reversed: boolean): DepthTarget {
  const target = depthOnlyTarget(side, 'ShadowAtlasDepth');
  const depth = target.depthTexture!;
  depth.compareFunction = reversed ? THREE.GreaterEqualCompare : THREE.LessEqualCompare;
  depth.minFilter = THREE.LinearFilter;
  depth.magFilter = THREE.LinearFilter;
  return target as DepthTarget;
}

/** The casters of the views that stand, each view's at its tile's place, and the quad that copies them into the atlas. */
interface StandingLayers {
  readonly target: DepthTarget;
  readonly copy: DepthQuad;
  /** The pipeline the quad waits for (none: it can be drawn). */
  readonly lacks: LeftOutDraws;
}

/** One renderer's atlas: the render target, three's shadow material and render-object function, the wiping quad. */
class AtlasTarget {
  readonly target: THREE.RenderTarget;
  readonly depth: THREE.DepthTexture;
  /** A light that is only a shadow: three's shadow material and render-object function are kept per light. */
  private readonly standIn = new THREE.SpotLight();
  private readonly shadowNode: { getShadowMaterial(): THREE.Material; getShadowRenderObjectFunction(renderer: unknown, shadow?: unknown): RenderObjectFn; dispose(): void };
  private readonly wipe: DepthQuad;
  /** The casters that stand, drawn apart (none yet: null). */
  private layers: StandingLayers | null = null;
  /** Three's own function, it with each caster drawn from its shadow source, and that with the tile's wipe and filter. */
  private three: RenderObjectFn | null = null;
  private sourced: RenderObjectFn | null = null;
  private filtered: RenderObjectFn | null = null;
  /** One texel of the atlas's formats, for the passes that only build programs (made at the first). */
  private warmTarget: DepthTarget | null = null;
  /** The layers casting into the tile drawn now and which of its casters are drawn; its quad, and whether that was drawn yet. */
  private mask = LIGHT_LAYERS_ALL;
  private part: CasterPart = 'all';
  /** The batch whose members are picked now. */
  private batch: THREE.Object3D | null = null;
  private readonly takesMember = (member: THREE.Object3D, slot: number): boolean => this.takes(member, this.batch, slot);
  /** What the tile drawn now takes of a caster: of a batch cast member by member those of the part drawn now. */
  private readonly taken: CastersTaken = {
    allows: (o) => this.mask === LIGHT_LAYERS_ALL || (objectLightLayers(o) & this.mask) !== 0,
    of: (o, isStatic, cast) => {
      this.batch = o;
      if (this.part !== 'all' && cast?.eachMember !== undefined && !isStatic) return this.takesMember;
      return this.takes(o) ? null : 'nothing';
    },
  };
  /** The casters tiles draw past three (undefined: not asked yet; null: none), and those of the tile at hand (null: three draws all). */
  private known: CastersAtOnce | null | undefined;
  private atOnce: CastersAtOnce | null = null;
  private quad: DepthQuad;
  private laid = false;
  /** Active merged copy-row draws while rendering a tile (null when unmerged). */
  private mergedDraws: CopyMergedDraws | null = null;
  /** The frame's casters, looked up once for all its tiles. */
  private readonly list = new PassDrawList();
  /**
   * Not drawn yet: the whole atlas is wiped once first. A depth texture bound
   * before anything was drawn into it fails the draws that read it on WebGL 2
   * (an incomplete texture where a shadow sampler is declared), even where no
   * record points into it.
   */
  needsWipe = true;
  /** The views whose standing casters the last frame that drew drew apart, and those of which it drew the part that changed alone. */
  layersDrawn = 0;
  patchesDrawn = 0;
  /** The part of a tile drawn now, the camera that sees it, and what it was drawn without. */
  private readonly rect = { x: 0, y: 0, width: 0, height: 0 };
  private readonly partCamera = new THREE.PerspectiveCamera();
  private readonly patchLeftOut = new LeftOutDraws();
  /** What came to stand in the view looked at now, and whether the pass at hand is for that alone. */
  private readonly came = new CameToStand();
  private onlyCame = false;

  constructor(
    readonly side: number,
    readonly reversed: boolean,
  ) {
    const target = atlasTarget(side, reversed);
    this.target = target;
    this.depth = target.depthTexture;
    this.shadowNode = new (THREE.ShadowNode as unknown as new (l: THREE.Light, s: THREE.LightShadow) => AtlasTarget['shadowNode'])(this.standIn, this.standIn.shadow);
    this.wipe = this.quad = wipeQuad('shadow atlas wipe', reversed);
  }

  /** Three's shadow render-object function, each caster drawn from its shadow source. */
  private casters(renderer: AtlasRenderer): RenderObjectFn {
    const three = this.shadowNode.getShadowRenderObjectFunction(renderer, this.standIn.shadow);
    if (three !== this.three) {
      this.three = three;
      this.sourced = withShadowSources(three as ShadowRenderObjectFn, renderer) as RenderObjectFn;
      this.filtered = null;
    }
    return this.sourced!;
  }

  /**
   * The programs and pipelines the draws of `scene` (held ones alone) take in a tile, built by a pass over them into
   * one texel of the atlas's formats: no tile is touched.
   */
  warm(renderer: AtlasRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    const state = RendererUtils.resetRendererAndSceneState(renderer, scene, {});
    try {
      scene.overrideMaterial = withPlainShadow(this.shadowNode.getShadowMaterial());
      renderer.setRenderObjectFunction(this.casters(renderer));
      this.standIn.shadow.camera = camera;
      drawIntoOwnTarget(renderer, this.oneTexel(), () => renderer.render(scene, camera));
    } finally {
      RendererUtils.restoreRendererAndSceneState(renderer, scene, state);
    }
  }

  /** Draw the first `count` of `tiles` (their views' cameras placed) of `scene` into the atlas; `standsSince`: which casters stand though they are not marked static. */
  draw(renderer: AtlasRenderer, scene: THREE.Scene, view: THREE.Camera, tiles: readonly Draw[], count: number, standsSince?: StandsSince): void {
    const state = RendererUtils.resetRendererAndSceneState(renderer, scene, {});
    const base = this.casters(renderer);
    if (this.filtered === null) {
      this.filtered = (object, s, camera, geometry, material, group, lightsNode, clippingContext, passId) => {
        this.list.end();
        // What the tile held goes first (the render-object calls come in draw order).
        const quad = this.quad.mesh;
        const { atOnce } = this;
        if (!this.laid) {
          this.laid = true;
          base(quad, s, camera, quad.geometry, quad.material as THREE.Material, null, lightsNode, clippingContext, passId);
          atOnce?.draw(s, camera, (o) => this.filtered!(o, s, camera, (o as THREE.Mesh).geometry, (o as THREE.Mesh).material as THREE.Material, null, lightsNode, clippingContext, passId));
        }
        if (object === quad || !this.taken.allows!(object)) return;
        // A batch draws those of its members this face sees.
        const batch = passCastersOf(object);
        const takes = this.taken.of(object, isStaticCaster(object), batch);
        if (takes === 'nothing' || batch?.pick(camera, null, takes) === 0) return;
        const merged = this.mergedDraws;
        if (merged !== null && merged.mergedPath === 'first-instance') {
          const taken = merged.takeForPass(object, 'other');
          if (taken === 'suppress') return;
          if (taken !== 'none') {
            base(taken.mesh, s, camera, taken.geometry, taken.material, group, lightsNode, clippingContext, passId);
            return;
          }
        }
        atOnce?.drawing();
        base(object, s, camera, geometry, material, group, lightsNode, clippingContext, passId);
        atOnce?.drew(object);
      };
    }
    // The pass's name in GPU timings and captures.
    const name = scene.name;
    scene.name = 'Shadow atlas';
    // The casters are placed by their world matrices: a scene three brings up to date itself is walked by three.
    const listed = count > 0 && !scene.matrixWorldAutoUpdate;
    if (listed) this.list.collectCasters(scene, standsSince);
    try {
      renderer.autoClear = false;
      scene.overrideMaterial = withPlainShadow(this.shadowNode.getShadowMaterial());
      renderer.setRenderObjectFunction(this.filtered);
      const layers = listed ? this.layersFor(renderer, tiles, count) : null;
      this.layersDrawn = this.patchesDrawn = 0;
      if (layers !== null) {
        drawIntoOwnTarget(renderer, layers.target, () => {
          let turn: Draw | null = null;
          for (let i = 0; i < count; i += 1) {
            const d = tiles[i]!;
            const { layer } = d;
            // (Where nothing was reported, and what stands is what it was, nothing more is asked.)
            if (layer === null || (layer.changed.empty && this.holds(layer, d, view)) || this.patched(renderer, scene, view, d, layer, layers.target) || this.holds(layer, d, view)) continue;
            if (!this.holdsAtOtherLevels(layer, d, view)) this.standing(renderer, scene, view, d, layer, layers.target);
            else if (levelsSettled(layer) && (turn === null || layer.waited > turn.layer!.waited)) turn = d;
          }
          if (turn !== null) this.standing(renderer, scene, view, turn, turn.layer!, layers.target);
        });
      }
      drawIntoOwnTarget(renderer, this.target, () => {
        if (this.needsWipe) {
          this.needsWipe = false;
          this.quad = this.wipe;
          this.laid = false;
          renderer.render(this.wipe.scene, view);
        }
        for (let i = 0; i < count; i += 1) {
          const d = tiles[i]!;
          const { shows } = d;
          if (layers !== null && d.layer !== null) this.tile(renderer, scene, view, d, this.target, 'moving', layers.copy, d.leftOut);
          else if (listed && shows.still === d.tile && shows.stillSeen === view.layers.mask) {
            this.patch(renderer, scene, view, d, this.target, 'all', d.leftOut);
            continue;
          } else {
            this.tile(renderer, scene, view, d, this.target, listed ? 'all' : null, this.wipe, d.leftOut);
            shows.changed.clear();
            shows.coming.clear();
            // (The place it has in the layers, if any, was not told of those.)
            shows.tile = null;
          }
          shows.still = d.stirred ? null : d.tile;
          shows.stillSeen = view.layers.mask;
        }
      });
    } finally {
      this.list.clear();
      this.mask = LIGHT_LAYERS_ALL;
      this.part = 'all';
      scene.name = name;
      this.target.viewport.set(0, 0, this.side, this.side);
      this.target.scissor.set(0, 0, this.side, this.side);
      RendererUtils.restoreRendererAndSceneState(renderer, scene, state);
    }
  }

  /** Whether the part drawn now takes `object` (the copy `slot` of `batch`, if one draws it). */
  private takes(object: THREE.Object3D, batch: THREE.Object3D | null = null, slot = 0): boolean {
    if (this.onlyCame) return this.came.things.has(thingOf(object));
    return this.part === 'all' || this.list.stands(object, batch, slot) === (this.part === 'standing');
  }

  /** Which casters of `d`'s view stand and in which levels of detail, as one number. */
  private steady(layer: StandingLayer, d: Draw): number {
    return (this.list.steadyNear(d.reach) + Math.imul(layer.levels, 0x9e3779b1)) | 0;
  }

  /** Whether `layer` holds the casters of `d`'s view that stand as they are now. */
  private holds(layer: StandingLayer, d: Draw, view: THREE.Camera): boolean {
    if (layer.tile !== d.tile || layer.seen !== view.layers.mask || layer.casters !== this.steady(layer, d)) return false;
    layer.settled = layer.waited = 0;
    layer.next = layer.casters;
    return true;
  }

  /**
   * Whether it holds them but for how some are drawn by now, in which level of detail and with which others
   * ({@link PassDrawList.unmarkedNear}); how long that has been so is counted, a frame that draws the view at a time.
   */
  private holdsAtOtherLevels(layer: StandingLayer, d: Draw, view: THREE.Camera): boolean {
    if (layer.tile !== d.tile || layer.seen !== view.layers.mask || layer.unmarked !== this.list.unmarkedNear(d.reach)) return false;
    const casters = this.steady(layer, d);
    layer.settled = layer.next === casters ? layer.settled + 1 : 0;
    layer.next = casters;
    layer.waited += 1;
    return true;
  }

  /**
   * Whether `layer` holds the casters of `d`'s view that stand but for what was reported to have changed, with its
   * place, and for what came to stand there or stands no more: the places of those that changed or are gone are drawn
   * again alone, and what is new is drawn over it.
   */
  private patched(renderer: AtlasRenderer, scene: THREE.Scene, view: THREE.Camera, d: Draw, layer: StandingLayer, target: THREE.RenderTarget): boolean {
    if (layer.tile !== d.tile || layer.seen !== view.layers.mask || !lampPatchesOn()) return false;
    const { came } = this;
    const unmarked = this.list.unmarkedNear(d.reach);
    const others = layer.unmarked !== unmarked;
    if (!others && layer.changed.empty) return false;
    came.clear();
    if (others) {
      layer.unmarked = unmarked;
      layer.stood.compare(this.list, d.reach, d.camera, came, layer.changed);
    }
    this.patch(renderer, scene, view, d, target, 'standing', layer.leftOut);
    if (came.seen) this.over(renderer, scene, view, d, target, layer.leftOut);
    came.clear();
    // (Where levels changed too, the rest of the tile shows the old ones: they still wait to be drawn.)
    if (!layer.relevelled) layer.casters = this.steady(layer, d);
    return true;
  }

  /** What came to stand in `d`'s view, over what its place in `target` holds. */
  private over(renderer: AtlasRenderer, scene: THREE.Scene, view: THREE.Camera, d: Draw, target: THREE.RenderTarget, leftOut: LeftOutDraws): void {
    this.onlyCame = true;
    try {
      this.tile(renderer, scene, view, d, target, 'standing', null, this.patchLeftOut);
    } finally {
      this.onlyCame = false;
    }
    leftOut.take(this.patchLeftOut);
    this.patchesDrawn += 1;
  }

  /** `part` of the casters of `d`'s view into the part of its tile of `target` in which something changed. */
  private patch(renderer: AtlasRenderer, scene: THREE.Scene, view: THREE.Camera, d: Draw, target: THREE.RenderTarget, part: CasterPart, leftOut: LeftOutDraws): void {
    const { changed } = d.shows;
    const some = changed.texels(d.tile.size, this.rect);
    changed.clear();
    if (!some) return;
    this.tile(renderer, scene, view, d, target, part, this.wipe, this.patchLeftOut, this.rect);
    leftOut.take(this.patchLeftOut);
    this.patchesDrawn += 1;
  }

  /** The casters of `d`'s view that stand into its place in the layers. */
  private standing(renderer: AtlasRenderer, scene: THREE.Scene, view: THREE.Camera, d: Draw, layer: StandingLayer, target: THREE.RenderTarget): void {
    this.tile(renderer, scene, view, d, target, 'standing', this.wipe, layer.leftOut);
    layer.tile = d.tile;
    layer.casters = this.steady(layer, d);
    layer.unmarked = this.list.unmarkedNear(d.reach);
    if (lampPatchesOn()) layer.stood.take(this.list, d.reach);
    layer.seen = view.layers.mask;
    layer.relevelled = false;
    layer.settled = layer.waited = 0;
    layer.changed.clear();
    layer.coming.clear();
    this.layersDrawn += 1;
  }

  /**
   * One view into its tile of `target`: `quad` (null: over what is there), then `part` of its casters over it (null:
   * three walks the scene for all of them). What is left out for want of a pipeline goes into `leftOut`. `rect`: only
   * that part of the tile.
   */
  private tile(renderer: AtlasRenderer, scene: THREE.Scene, view: THREE.Camera, d: Draw, target: THREE.RenderTarget, part: CasterPart | null, quad: DepthQuad | null, leftOut: LeftOutDraws, rect: TexelRect | null = null): void {
    const { tile, mask, reach } = d;
    let { camera } = d;
    if (rect === null) {
      target.viewport.set(tile.x, tile.y, tile.size, tile.size);
      target.scissor.set(tile.x, tile.y, tile.size, tile.size);
    } else {
      seesPart(this.partCamera, camera, rect, tile.size);
      camera = this.partCamera;
      target.viewport.set(tile.x + rect.x, tile.y + rect.y, rect.width, rect.height);
      target.scissor.set(tile.x + rect.x, tile.y + rect.y, rect.width, rect.height);
    }
    // The view's layers, and what is drawn off the view (a cut-away roof, a room no portal shows): the shadow
    // cameras see it, as the key light's do.
    camera.layers.mask = view.layers.mask;
    shadowSeesCutaways(camera);
    this.standIn.shadow.camera = camera;
    this.mask = mask;
    this.part = part ?? 'all';
    this.laid = quad === null;
    if (quad !== null) this.quad = quad;
    const host = scene.userData[INSTANCE_CULLER_KEY] as Partial<InstanceOcclusion> | undefined;
    const merged = host?.mergedPath === 'first-instance' && host.mergedDraws !== undefined ? host.mergedDraws : null;
    if (merged !== null) {
      merged.beginPass('other', (row) => row.mesh.castShadow && (mask === LIGHT_LAYERS_ALL || (objectLightLayers(row.mesh) & mask) !== 0) && this.takes(row.mesh) && castsNear(row.mesh, reach));
      this.mergedDraws = merged;
    }
    leftOut.clear();
    if (this.onlyCame) this.list.beginThese(this.came.draws);
    else if (part !== null) {
      // (They go over the quad, which every tile but one drawn over what is there begins with.)
      if (this.known === undefined) this.known = CastersAtOnce.for(renderer);
      if (quad !== null && this.known?.begin(camera, this.taken, null, quad.mesh) === true) this.atOnce = this.known;
      this.list.beginCastersNear(reach, part, this.atOnce);
    }
    try {
      notingLeftOut(renderer, leftOut, () => {
        renderer.render(scene, camera);
        // Nothing in the tile's view to draw: the quad alone.
        if (quad !== null && !this.laid) renderer.render(quad.scene, camera);
      });
    } finally {
      this.list.end();
      this.mergedDraws = null;
      this.atOnce?.end();
      this.atOnce = null;
    }
  }

  /**
   * The layers, when one of the first `count` of `tiles` is drawn over its own: made at the first need, and used once
   * the quad that copies them can be drawn (a tile it is left out of would keep what it held).
   */
  private layersFor(renderer: AtlasRenderer, tiles: readonly Draw[], count: number): StandingLayers | null {
    let asked = false;
    for (let i = 0; i < count && !asked; i += 1) asked = tiles[i]!.layer !== null;
    if (!asked) return null;
    if (this.layers === null) {
      const target = depthOnlyTarget(this.side, 'ShadowAtlasStanding') as DepthTarget;
      const copy = new DepthQuad('shadow atlas standing', textureLoad(target.depthTexture, ivec2(screenCoordinate.xy.floor())));
      this.layers = { target, copy, lacks: new LeftOutDraws() };
      this.quad = this.wipe;
      this.laid = false;
      drawIntoOwnTarget(renderer, target, () => renderer.render(this.wipe.scene, tiles[0]!.camera));
      this.quad = copy;
      this.laid = false;
      drawIntoOwnTarget(renderer, this.oneTexel(), () => notingLeftOut(renderer, this.layers!.lacks, () => renderer.render(copy.scene, tiles[0]!.camera)));
    }
    const { lacks } = this.layers;
    return !lacks.any() || lacks.ready() ? this.layers : null;
  }

  /** The texels of the atlas and, once made, of the layers. */
  get texels(): number {
    return this.side * this.side * (this.layers === null ? 1 : 2);
  }

  private oneTexel(): DepthTarget {
    return (this.warmTarget ??= atlasTarget(1, this.reversed));
  }

  dispose(): void {
    this.target.dispose();
    this.depth.dispose();
    this.warmTarget?.depthTexture.dispose();
    this.warmTarget?.dispose();
    this.shadowNode.dispose();
    this.known?.dispose();
    this.wipe.dispose();
    this.layers?.target.depthTexture.dispose();
    this.layers?.target.dispose();
    this.layers?.copy.dispose();
  }
}

/**
 * A light the clusters list with a shadow or a cookie: its slot in the
 * frame's lights, the object it stays (`key`), and how it is seen.
 */
export interface AtlasLight {
  readonly slot: number;
  readonly key: object;
  /** A spot (one view, its cone), a point light (six faces round it) or an area light (five or six faces from its centre). */
  readonly kind: 'spot' | 'point' | 'area';
  /** A spot's three light (its cone and target). */
  readonly spot: THREE.SpotLight | null;
  /** Where it is (world) and, for an area light, how it is turned. */
  readonly position: THREE.Vector3;
  readonly turn: THREE.Quaternion | null;
  /** Its reach (m) and its range (0: none; its shadow then reaches its reach). */
  readonly reach: number;
  readonly range: number;
  /** On and in a room that is seen (the caller's test), its room's key for the rest. */
  readonly seen: boolean;
  /** The layers whose objects cast its shadow. */
  readonly casterMask: number;
  /** It casts a shadow (asks for tiles); a spot projecting a cookie gets its record (its projection) either way. */
  readonly shadowed: boolean;
  readonly cookie: boolean;
  /** An area light lighting both sides: its sixth face too. */
  readonly twoSided: boolean;
}

export interface AtlasFrameDeps {
  /** What moves near `lamps` (x, y, z, r each), and whether it moved this frame. */
  movers(lamps: ArrayLike<number>): FrameMovers;
  /** The static casters' revision (a change draws every tile again). */
  staticRevision(): number;
  /**
   * The static casters' changes reported where they happened since the last frame (a chunk of a voxel world meshed
   * again, a static object listed): the views that one reaches are drawn again; `all`: every view. Where one is only
   * drawn in another level of detail they wait until the levels have settled.
   */
  staticChanges?(): LocalShadowChanges | null;
  /** Since when a caster that is no static one stands where it is (0, or absent: it moves). */
  readonly standsSince?: StandsSince;
}

interface Kept {
  /** One camera a view, by face: a spot's one, a light seen through faces six. What each sees, and the sphere they reach. */
  readonly cameras: readonly THREE.PerspectiveCamera[];
  readonly frusta: readonly THREE.Frustum[];
  readonly reach: THREE.Sphere;
  /** What each view's tile was drawn without (its caster's pipeline was not there yet). */
  readonly leftOut: readonly LeftOutDraws[];
  /** Each view's casters that stand, drawn apart, and the views (bits) that something which is no static caster is in, or was when it changed. */
  readonly layers: readonly StandingLayer[];
  stirred: number;
  /** The views (bits) whose tile shows something that stands in another level of detail than it is drawn in now, and the frame that last changed one. */
  relevelled: number;
  relevelledAt: number;
  /** The views (bits) with static changes the plan was not told of yet, and when it was last told of one in each (ms, the page's clock). */
  unbuilt: number;
  readonly builtAt: Float64Array;
  /** The static revision its views were told to the plan at, and the layers casting then. */
  revision: number;
  mask: number;
  /** What its cameras were placed from (`poseOf`): unchanged, they are not placed again. */
  readonly pose: Float64Array;
  /** Its wish this frame (kept, rewritten each frame). */
  readonly request: { -readonly [K in keyof AtlasRequest]-?: AtlasRequest[K] } & { readonly strayed: Float64Array };
  /** Where the tiles it samples were drawn from, and whether that is where it is now. */
  readonly from: DrawnFrom;
  here: boolean;
}

/** What a light's shadow record says of the place its tiles were drawn from. */
interface DrawnFrom {
  /** The world as a spot's camera projects it, or in the frame of a light seen through faces. */
  readonly matrix: THREE.Matrix4;
  near: number;
  far: number;
  /** A tile's width a metre from the light (m). */
  across: number;
  /** The terms of a face's stored depth ({@link cubeDepthTerms}). */
  depth: [number, number];
}

/** Numbers a light's cameras are placed from: its place, a spot's target or a turn, its cone, its far, the renderer's depth conventions. */
const POSE_NUMBERS = 10;
const POSE_FAR = 7;
const _pose = new Float64Array(POSE_NUMBERS);

/**
 * How much further than its reach the shadow of a light without a range is drawn. Its reach follows its brightness, and
 * its views are drawn again when it leaves this room (or halves): a flame that flickers draws none.
 */
const UNBOUNDED_ROOM = 1.25;

/** The draws of a view for which the levels of detail near it have been the same before what stands in it is drawn at them, and those it waits for at most. */
const LEVELS_SETTLE_DRAWS = 10;
const LEVELS_WAIT_DRAWS = 90;
/** The frames for which they have been before a view nothing moves in is drawn again. */
const LEVELS_SETTLE_FRAMES = 30;
/** How long (ms) a view that was told of a static change gathers the next ones. */
const BUILT_PAUSE_MS = 1000;

/** A view's casters that stand in the layers, or on the way there. */
interface StandingLayer {
  /** The tile whose place holds them as they were last reported (null: none does). */
  tile: AtlasTile | null;
  /** Which they were and what they wore ({@link PassDrawList.steadyNear}), those of them not marked static ({@link PassDrawList.unmarkedNear}), and the layers of objects they were drawn through. */
  casters: number;
  unmarked: number;
  seen: number;
  /** How often a static caster in the view was told to be drawn in another level of detail (what is merged is one caster at every level of it). */
  levels: number;
  /** The same things drawn otherwise: as which casters by now, for how many of the view's draws they have been those, and how many there were since they were others. */
  next: number;
  settled: number;
  waited: number;
  /** What they were drawn without. */
  readonly leftOut: LeftOutDraws;
  /** The tile the view was drawn into with all its casters since they last changed: the next redraw draws them apart (null: none, all are drawn at once again). */
  whole: AtlasTile | null;
  /** The tile of the atlas that holds all of the view, nothing in it having moved since, but for `changed` and `coming` (null: none does), and the layers of objects it was drawn through. */
  still: AtlasTile | null;
  stillSeen: number;
  /** Whether something in the view is drawn in another level of detail since `tile` was drawn whole. */
  relevelled: boolean;
  /** Those of them that are not marked static, one by one. */
  readonly stood: StoodInView;
  /** Where static casters changed since the view was drawn: what its next drawing takes in, and what is gathered for a later one. */
  readonly changed: ViewPatch;
  readonly coming: ViewPatch;
}

/** A view's camera moved, or it is not told of what changes in it. */
function forgetLayer(l: StandingLayer): void {
  l.tile = l.whole = l.still = null;
  l.stood.clear();
  l.changed.clear();
  l.coming.clear();
}

/** Whether those of `l` have been at their other levels long enough to be drawn at them. */
const levelsSettled = (l: StandingLayer): boolean => l.settled >= LEVELS_SETTLE_DRAWS || l.waited >= LEVELS_WAIT_DRAWS;

/** A tile drawn this frame: the view's camera, the sphere its casters reach into, their layers, where what it lacks is noted, and the layer of what stands when only what moves is drawn (null: all is). */
interface Draw {
  tile: AtlasTile;
  camera: THREE.PerspectiveCamera;
  reach: THREE.Sphere;
  mask: number;
  leftOut: LeftOutDraws;
  layer: StandingLayer | null;
  /** What the view shows, and whether something that is no static caster is in it, or was. */
  shows: StandingLayer;
  stirred: boolean;
}

/** What each picture's camera sees (scratch). */
const _frusta: THREE.Frustum[] = [];
const _pv = new THREE.Matrix4();
const _sphere = new THREE.Sphere();
const _box = new THREE.Box3();
const _one = { sphere: [0, 0, 0, 0], box: [0, 0, 0, 0, 0, 0] };
const _target = new THREE.Vector3();
const _toTile = new THREE.Matrix4();
/** A spot record's tile rectangle, and a face record's corners (one a face), rewritten per light. */
const _rect: [number, number, number] = [0, 0, 1];
const _corners: ([number, number] | null)[] = [null, null, null, null, null, null];
const _cornerStore: [number, number][] = Array.from({ length: 6 }, () => [0, 0]);
/** The faces of a light seen all round, of a one-sided area light (no face behind its emitter) and of a spot (its one view). */
const ALL_FACES = [0, 1, 2, 3, 4, 5];
const AREA_FACES = ALL_FACES.filter((f) => f !== AREA_BACK_FACE);
const SPOT_FACES = [0];

/** The atlas's plan and records for each frame, and its texture on the renderer drawn. */
export class AdapterShadowAtlas {
  private plan: ShadowAtlasPlan;
  private gpu: AtlasTarget | null = null;
  private gpuRenderer: unknown = null;
  private readonly kept = new WeakMap<object, Kept>();
  readonly shadows = new ClusterShadows();
  private readonly requests: Kept['request'][] = [];
  /** The spheres (x, y, z, r) of the lights whose views can need drawing: near which movers are asked for. */
  private readonly near: number[] = [];
  /** The tiles to draw this frame (entries kept from frame to frame: `drawCount` of them are this frame's). */
  private readonly draws: Draw[] = [];
  private drawCount = 0;
  private lastAt = -1;
  /** The frames planned so far, and whether a light in view gathers static changes. */
  private frame = 0;
  private gathers = false;
  /** The held draws' warm passes and the camera they are drawn through (none yet: null). */
  private castersAlone: CastersAlone | null = null;
  private warmCamera: THREE.PerspectiveCamera | null = null;

  constructor(
    private readonly d: AtlasFrameDeps,
    side: number,
  ) {
    this.plan = new ShadowAtlasPlan(side);
  }

  /** The quality level's side (texels): every tile is drawn again in a new atlas. */
  setSide(side: number): void {
    if (side === this.plan.side) return;
    this.dropGpu();
    this.plan.reset(side);
  }

  /**
   * Plan the frame for its pictures' `cameras`: tiles for the shadowed
   * `lights` (best on some screen first), their shadow records written (and a cookie spot's
   * projection) and each light's `shadow` set in `input`; the tiles to draw
   * kept for `draw`.
   */
  prepare(renderer: AtlasRenderer, gpu: ClusterGpu, cameras: readonly THREE.Camera[], lights: readonly AtlasLight[], input: ClusterLights): void {
    this.shadows.clear();
    this.drawCount = 0;
    const now = performance.now();
    const dt = this.lastAt < 0 ? 0 : (now - this.lastAt) / 1000;
    this.lastAt = now;
    if (lights.length === 0 && this.gpu === null) return;
    if (this.gpuRenderer !== renderer) this.dropGpu();
    const reversed = renderer.reversedDepthBuffer === true;
    if (this.gpu === null || this.gpu.reversed !== reversed) {
      this.gpu?.dispose();
      this.gpu = new AtlasTarget(this.plan.side, reversed);
      this.gpuRenderer = renderer;
    }
    gpu.setAtlas(this.gpu.depth);
    cameras.forEach((camera, i) => (_frusta[i] ??= new THREE.Frustum()).setFromProjectionMatrix(_pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem));
    const requests = this.requests;
    const near = this.near;
    requests.length = 0;
    near.length = 0;
    for (const a of lights) {
      const k = this.keptFor(a);
      const placed = !Number.isNaN(k.pose[0]!);
      // A light that stands still keeps its cameras (placing six faces a frame for every shadowed light is main-thread time).
      const moved = poseOf(a, renderer, _pose, k.pose);
      if (moved) {
        placeViews(k, a, renderer);
        k.here = false;
      }
      if (!a.shadowed) continue;
      const p = a.position;
      _sphere.set(p, a.reach);
      let rank = 0;
      let fade = 0;
      for (let i = 0; i < cameras.length; i += 1) {
        const eye = cameras[i]!.matrixWorld.elements;
        const own = shadowRank(a.reach, Math.hypot(p.x - eye[12]!, p.y - eye[13]!, p.z - eye[14]!), a.seen && _frusta[i]!.intersectsSphere(_sphere));
        rank = Math.max(rank, own.rank);
        fade = Math.max(fade, own.fade);
      }
      const r = k.request;
      const faces = facesOf(a);
      // A light seen through faces ranks at half weight: its faces cost six views.
      r.rank = faces.length > 1 ? rank / 2 : rank;
      r.fade = fade;
      r.faces = faces.length;
      r.moved = moved && placed;
      requests.push(r);
      if (this.asked(r)) near.push(k.reach.center.x, k.reach.center.y, k.reach.center.z, k.reach.radius);
    }
    this.noteChanges(lights);
    const grants = this.plan.update(requests, dt);
    const side = this.plan.side;
    const webgl = renderer.coordinateSystem === THREE.WebGLCoordinateSystem;
    // Clip z over w → the depth a tile stores.
    const zs = webgl && !reversed ? 0.5 : 1;
    const zo = webgl && !reversed ? 0.5 : 0;
    for (const a of lights) {
      const g = grants.get(a.key);
      if (g === undefined && !a.cookie) continue;
      const k = this.keptFor(a);
      const faces = facesOf(a);
      if (g !== undefined && g.draw !== null) {
        for (let i = 0; i < faces.length; i += 1) {
          const bit = 1 << i;
          if ((g.views & bit) === 0) continue;
          const all = this.addDraw(g.draw[i]!, k, faces[i]!, a.casterMask, (k.stirred & bit) !== 0);
          k.relevelled = all ? k.relevelled & ~bit : k.relevelled | (k.layers[faces[i]!]!.relevelled ? bit : 0);
        }
      }
      if (!k.here && (g === undefined || g.inPlace || a.cookie)) drawnFromHere(k, a, zs, zo);
      const tiles = g !== undefined && g.tiles !== null && g.intensity > 0 ? g.tiles : null;
      const from = k.from;
      if (a.kind === 'spot') {
        // A cookie's projection needs the record even without a shadow: the whole of [0, 1]², no strength.
        if (tiles === null && !a.cookie) continue;
        const t = tiles?.[0];
        const rect = _rect;
        rect[0] = t === undefined ? 0 : t.x / side;
        rect[1] = t === undefined ? 0 : t.y / side;
        rect[2] = t === undefined ? 1 : t.size / side;
        const s = rect[2];
        // Clip → the tile's texture coordinates (from the top left) and the depth its texture stores.
        const toTile = _toTile.set(0.5 * s, 0, 0, rect[0] + 0.5 * s, 0, -0.5 * s, 0, rect[1] + 0.5 * s, 0, 0, zs, zo, 0, 0, 0, 1);
        toTile.multiply(from.matrix);
        const texelPerMetre = t === undefined ? 0 : from.across / t.size;
        input.shadow[a.slot] = this.shadows.add({ matrix: toTile.elements, rect, intensity: tiles === null ? 0 : g!.intensity, near: from.near, far: from.far, bias: ATLAS_DEPTH_BIAS, normalBias: texelPerMetre * ATLAS_NORMAL_BIAS_TEXELS });
        continue;
      }
      if (tiles === null) continue;
      const corners = _corners;
      corners.fill(null);
      for (let i = 0; i < faces.length; i += 1) {
        const c = _cornerStore[i]!;
        c[0] = tiles[i]!.x / side;
        c[1] = tiles[i]!.y / side;
        corners[faces[i]!] = c;
      }
      input.shadow[a.slot] = this.shadows.addCube({
        matrix: from.matrix.elements,
        near: from.near,
        far: from.far,
        bias: ATLAS_DEPTH_BIAS,
        normalBias: (from.across / tiles[0]!.size) * ATLAS_NORMAL_BIAS_TEXELS,
        depth: from.depth,
        intensity: g!.intensity,
        size: tiles[0]!.size / side,
        faces: corners,
      });
    }
  }

  /** Whether a light's views can need drawing: it is in view, or holds tiles for when it is again. */
  private asked(r: AtlasRequest): boolean {
    return r.rank > 0 || this.plan.holds(r.key);
  }

  /** What changed in each light's views since the last frame, into its request; a layer whose static casters did is drawn anew. */
  private noteChanges(lights: readonly AtlasLight[]): void {
    const { changed, changedBy, shown, moved, movedBy, still, relevelled } = this.d.movers(this.near);
    const revision = this.d.staticRevision();
    const statics = this.d.staticChanges?.() ?? null;
    this.frame += 1;
    this.gathers = false;
    let turn: Kept | null = null;
    let turnFaces: readonly number[] = ALL_FACES;
    for (const a of lights) {
      if (!a.shadowed) continue;
      const k = this.keptFor(a);
      const r = k.request;
      r.dirty = 0;
      r.moving = 0;
      if (!this.asked(r)) {
        // Nothing of it is drawn, and what happens there meanwhile is not told.
        k.layers.forEach(forgetLayer);
        k.relevelled = k.unbuilt = 0;
        continue;
      }
      const faces = facesOf(a);
      const all = (1 << faces.length) - 1;
      r.strayed.fill(0);
      r.anew = 0;
      const movers = strayedIn(k, faces, moved, movedBy, r.strayed);
      const came = strayedIn(k, faces, changed, changedBy, r.strayed);
      r.moving = movers.all | viewsHolding(k, faces, still);
      k.stirred = r.moving | came.all;
      const anywhere = k.revision !== revision || statics?.all === true || k.mask !== a.casterMask;
      // The views to be drawn again whole, and those in which only what was reported with its place changed.
      const late = lateViews(k, faces);
      const whole = anywhere || !lampPatchesOn() ? all : viewsHolding(k, faces, shown) | late;
      let built = anywhere ? all : viewsHolding(k, faces, shown);
      if (!anywhere && statics !== null) k.unbuilt |= changedIn(k, faces, statics);
      for (let i = 0; i < faces.length; i += 1) {
        const bit = 1 << i;
        const l = k.layers[faces[i]!]!;
        const lacked = l.tile !== null && l.leftOut.ready();
        if (((whole | k.stirred) & bit) !== 0) l.still = null;
        if ((k.unbuilt & bit) !== 0 && this.lastAt - k.builtAt[i]! >= BUILT_PAUSE_MS) built |= bit;
        if (lacked) built |= bit;
        if ((built & bit) === 0) continue;
        k.builtAt[i] = this.lastAt;
        l.changed.take(l.coming);
        // (One something moves in is drawn again soon: then what stands is drawn apart at once, as it was.)
        if (lacked || (whole & bit) !== 0) l.tile = null;
      }
      k.unbuilt &= ~built;
      this.gathers ||= k.unbuilt !== 0 && r.rank > 0;
      r.dirty = movers.unknown | came.unknown | built | late;
      for (let i = 0; i < faces.length; i += 1) {
        const l = k.layers[faces[i]!]!;
        if (l.tile === null || !l.changed.empty) r.anew |= 1 << i;
      }
      k.revision = revision;
      k.mask = a.casterMask;
      const fixed = statics?.levels === undefined ? 0 : viewsHolding(k, faces, statics.levels);
      for (let i = 0; fixed >> i !== 0; i += 1) if ((fixed & (1 << i)) !== 0) k.layers[faces[i]!]!.levels += 1;
      const levels = fixed | viewsHolding(k, faces, relevelled);
      if (levels !== 0) k.relevelledAt = this.frame;
      for (let i = 0; levels >> i !== 0; i += 1) if ((levels & (1 << i)) !== 0) k.layers[faces[i]!]!.relevelled = true;
      k.relevelled |= levels;
      // (What is drawn over a layer takes its turn there.)
      if ((k.relevelled & ~k.stirred) !== 0 && r.rank > 0 && this.frame - k.relevelledAt >= LEVELS_SETTLE_FRAMES && (turn === null || k.relevelledAt < turn.relevelledAt)) {
        turn = k;
        turnFaces = faces;
      }
    }
    if (turn !== null) {
      const views = turn.relevelled & ~turn.stirred;
      const view = views & -views;
      turn.request.dirty |= view;
      // Nothing moves over it any more: all of it is drawn at once.
      forgetLayer(turn.layers[turnFaces[31 - Math.clz32(view)]!]!);
    }
  }

  /** Draw the planned tiles (before the frame's own render). */
  draw(renderer: AtlasRenderer, scene: THREE.Scene, view: THREE.Camera): void {
    if (this.gpu === null || (this.drawCount === 0 && !this.gpu.needsWipe) || isPreCompiling(renderer)) return;
    this.gpu.draw(renderer, scene, view, this.draws, this.drawCount, this.d.standsSince);
    this.drawCount = 0;
  }

  /**
   * Build the programs `objects` (held draws of `frameScene`) take in the atlas's tiles before a frame draws them
   * there, as the key light's maps do ({@link CachedShadowNode.warmCasters}). Returns the passes drawn (0: no light has
   * a tile, so there is nothing to match).
   */
  warmCasters(renderer: AtlasRenderer, frameScene: THREE.Scene, objects: readonly THREE.Object3D[], pipelines: Promise<void>[] | null = null): number {
    const gpu = this.gpu;
    if (gpu === null || this.gpuRenderer !== renderer || objects.length === 0) return 0;
    const view = (this.warmCamera ??= new THREE.PerspectiveCamera(90, 1, SHADOW_CAMERA_NEAR, 500));
    view.layers.enableAll();
    (this.castersAlone ??= new CastersAlone()).draw(frameScene, objects, (scene) => buildingAhead(() => gpu.warm(renderer, scene, view), pipelines));
    return 1;
  }

  /** Whether the next frames draw something else (a host drawing on demand must draw them). */
  moving(): boolean {
    return this.gathers || this.plan.moving();
  }

  /** The plan's, the memory of its textures, and the views whose standing casters were drawn apart by the last frame that drew. */
  diagnostics(): (ShadowAtlasDiagnostics & { mib: number; layersDrawn: number; patchesDrawn: number }) | null {
    if (this.gpu === null) return null;
    // Two bytes a texel: 16-bit depth.
    return { ...this.plan.diagnostics(), mib: (this.gpu.texels * 2) / (1024 * 1024), layersDrawn: this.gpu.layersDrawn, patchesDrawn: this.gpu.patchesDrawn };
  }

  dispose(): void {
    this.dropGpu();
  }

  /** A view to draw into `tile` (`stirred`: something that is no static caster is in it, or was); false: only the part of it that changed, and the rest may show other levels of detail than it is drawn in now. */
  private addDraw(tile: AtlasTile, k: Kept, face: number, mask: number, stirred: boolean): boolean {
    const camera = k.cameras[face]!;
    const leftOut = k.leftOut[face]!;
    const { reach } = k;
    const l = k.layers[face]!;
    const layer = l.tile === tile || (stirred && l.whole === tile) ? l : null;
    if (layer === null) l.whole = tile;
    const d = this.draws[this.drawCount];
    if (d === undefined) this.draws.push({ tile, camera, reach, mask, leftOut, layer, shows: l, stirred });
    else {
      d.tile = tile;
      d.camera = camera;
      d.reach = reach;
      d.mask = mask;
      d.leftOut = leftOut;
      d.layer = layer;
      d.shows = l;
      d.stirred = stirred;
    }
    this.drawCount += 1;
    return layer === null ? l.still !== tile : l.changed.empty || !l.relevelled;
  }

  private keptFor(a: AtlasLight): Kept {
    let k = this.kept.get(a.key);
    const views = a.kind === 'spot' ? 1 : CUBE_FACES;
    if (k === undefined || k.cameras.length !== views) {
      const cameras = Array.from({ length: views }, () => {
        const camera = new THREE.PerspectiveCamera(a.kind === 'spot' ? 50 : 90, 1, SHADOW_CAMERA_NEAR, 500);
        // What a block layer cuts away from the view still casts.
        shadowSeesCutaways(camera);
        return camera;
      });
      k = {
        cameras,
        frusta: cameras.map(() => new THREE.Frustum()),
        reach: new THREE.Sphere(),
        leftOut: cameras.map(() => new LeftOutDraws()),
        layers: cameras.map(() => ({ tile: null, casters: 0, unmarked: 0, seen: 0, levels: 0, next: 0, settled: 0, waited: 0, leftOut: new LeftOutDraws(), whole: null, still: null, stillSeen: 0, relevelled: false, stood: new StoodInView(), changed: new ViewPatch(), coming: new ViewPatch() })),
        stirred: 0,
        relevelled: 0,
        relevelledAt: 0,
        unbuilt: 0,
        builtAt: new Float64Array(views).fill(Number.NEGATIVE_INFINITY),
        mask: a.casterMask,
        revision: -1,
        pose: new Float64Array(POSE_NUMBERS).fill(Number.NaN),
        request: { key: a.key, rank: 0, fade: 0, faces: views, dirty: 0, strayed: new Float64Array(views), anew: 0, moving: 0, moved: false },
        from: { matrix: new THREE.Matrix4(), near: 0, far: 0, across: 0, depth: [0, 0] },
        here: false,
      };
      this.kept.set(a.key, k);
    }
    return k;
  }

  /** A new renderer or side: the old one's texture goes (every tile is drawn again). */
  private dropGpu(): void {
    this.gpu?.dispose();
    this.gpu = null;
    this.gpuRenderer = null;
    this.plan.reset(this.plan.side);
  }
}

/** `camera`'s projection for `renderer`'s depth conventions, `fov` degrees, reaching `far` (made again only when one changed). */
function project(camera: THREE.PerspectiveCamera, fov: number, far: number, renderer: Pick<AtlasRenderer, 'coordinateSystem' | 'reversedDepthBuffer'>): void {
  const reversed = renderer.reversedDepthBuffer === true;
  const c = camera as THREE.PerspectiveCamera & { _reversedDepth?: boolean };
  if (camera.fov === fov && camera.far === far && camera.coordinateSystem === renderer.coordinateSystem && (c._reversedDepth === true) === reversed) return;
  camera.fov = fov;
  camera.aspect = 1;
  camera.near = SHADOW_CAMERA_NEAR;
  camera.far = far;
  camera.coordinateSystem = renderer.coordinateSystem as THREE.CoordinateSystem;
  c._reversedDepth = reversed;
  camera.updateProjectionMatrix();
}

/** The faces a light draws, in its tiles' order. */
function facesOf(a: AtlasLight): readonly number[] {
  if (a.kind === 'spot') return SPOT_FACES;
  return a.kind === 'area' && !a.twoSided ? AREA_FACES : ALL_FACES;
}

/**
 * What `a`'s cameras are placed from, into `out`; whether it differs from
 * `last` (then `last` takes it). A spot: its place, its target's, its cone
 * and its far; a light seen through faces: its place, its turn and its far;
 * both: the renderer's depth conventions.
 */
function poseOf(a: AtlasLight, renderer: Pick<AtlasRenderer, 'coordinateSystem' | 'reversedDepthBuffer'>, out: Float64Array, last: Float64Array): boolean {
  if (a.kind === 'spot') {
    const l = a.spot!;
    const w = l.matrixWorld.elements;
    const t = l.target.matrixWorld.elements;
    out[0] = w[12]!;
    out[1] = w[13]!;
    out[2] = w[14]!;
    out[3] = t[12]!;
    out[4] = t[13]!;
    out[5] = t[14]!;
    out[6] = l.angle;
  } else {
    out[0] = a.position.x;
    out[1] = a.position.y;
    out[2] = a.position.z;
    out[3] = a.turn?.x ?? 0;
    out[4] = a.turn?.y ?? 0;
    out[5] = a.turn?.z ?? 0;
    out[6] = a.turn?.w ?? 1;
  }
  out[POSE_FAR] = a.range > 0 ? a.range : unboundedFar(a.reach, last[POSE_FAR]!);
  out[8] = renderer.coordinateSystem as number;
  out[9] = renderer.reversedDepthBuffer === true ? 1 : 0;
  let changed = false;
  for (let i = 0; i < POSE_NUMBERS; i += 1) {
    if (out[i] !== last[i]) {
      changed = true;
      last[i] = out[i]!;
    }
  }
  return changed;
}

/** How far the shadow of a light without a range is drawn: as far as it was (`last`; NaN: it never was) while that suits its `reach`. */
function unboundedFar(reach: number, last: number): number {
  return last >= reach && last <= 2 * UNBOUNDED_ROOM * reach ? last : UNBOUNDED_ROOM * reach;
}

/** Place a light's cameras, and what they see, where it is now (its `pose`). */
function placeViews(k: Kept, a: AtlasLight, renderer: Pick<AtlasRenderer, 'coordinateSystem' | 'reversedDepthBuffer'>): void {
  const far = Math.max(SHADOW_CAMERA_NEAR * 2, k.pose[POSE_FAR]!);
  for (let f = 0; f < k.cameras.length; f += 1) {
    const c = k.cameras[f]!;
    if (a.kind === 'spot') placeSpotCamera(c, a.spot!, far, renderer);
    else {
      // Face `f` of a light seen through faces: 90° at its place, turned with it.
      project(c, 90, far, renderer);
      placeCubeFace(c, f, a.position, a.turn);
    }
    k.frusta[f]!.setFromProjectionMatrix(_pv.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse), c.coordinateSystem, c.reversedDepth);
    forgetLayer(k.layers[f]!);
  }
  k.reach.set(a.position, far);
}

/** The tiles a light samples show it where it is now: its records say so from here on (`zs`, `zo`: clip z over w → the depth stored). */
function drawnFromHere(k: Kept, a: AtlasLight, zs: number, zo: number): void {
  const c = k.cameras[0]!;
  const { from } = k;
  k.here = true;
  from.near = c.near;
  from.far = c.far;
  if (a.kind === 'spot') {
    from.matrix.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse);
    from.across = 2 * Math.tan(a.spot!.angle);
    return;
  }
  // World → the light's frame (its faces' axes): its turn undone, from its place.
  from.matrix.identity();
  if (a.turn !== null) from.matrix.makeRotationFromQuaternion(a.turn);
  from.matrix.setPosition(a.position).invert();
  // A face is 90° across.
  from.across = 2;
  from.depth = cubeDepthTerms(c.projectionMatrix.elements, zs, zo);
}

/** The views (bits, in the order of `faces`) of a light whose tiles lack a caster that can be drawn now. */
function lateViews(k: Kept, faces: readonly number[]): number {
  let bits = 0;
  for (let i = 0; i < faces.length; i += 1) if (k.leftOut[faces[i]!]!.ready()) bits |= 1 << i;
  return bits;
}

/** The views (bits, in the order of `faces`) of a light that hold one of `spheres` (x, y, z, r each), and the part of it in its box where `boxes` has one (`LocalShadowChanges`). */
export function viewsHolding(light: { readonly frusta: readonly THREE.Frustum[]; readonly reach: THREE.Sphere }, faces: readonly number[], spheres: ArrayLike<number>, boxes?: ArrayLike<number>): number {
  const { center, radius } = light.reach;
  const all = (1 << faces.length) - 1;
  let bits = 0;
  for (let m = 0; m + 3 < spheres.length && bits !== all; m += 4) {
    const r = spheres[m + 3]!;
    const at = _sphere.center.set(spheres[m]!, spheres[m + 1]!, spheres[m + 2]!);
    if (at.distanceToSquared(center) >= (radius + r) ** 2) continue;
    _sphere.radius = r;
    const b = (m / 4) * BOX_NUMBERS;
    const boxed = boxes !== undefined && !Number.isNaN(boxes[b]!);
    if (boxed) {
      _box.min.set(boxes[b]!, boxes[b + 1]!, boxes[b + 2]!);
      _box.max.set(boxes[b + 3]!, boxes[b + 4]!, boxes[b + 5]!);
      if (!_box.intersectsSphere(light.reach)) continue;
    }
    for (let i = 0; i < faces.length; i += 1) {
      const sees = light.frusta[faces[i]!]!;
      if ((bits & (1 << i)) === 0 && sees.intersectsSphere(_sphere) && (!boxed || sees.intersectsBox(_box))) bits |= 1 << i;
    }
  }
  return bits;
}

/** The views (as {@link viewsHolding}) that hold one of the static changes `at`; where in each they are goes with those gathered for it. */
function changedIn(k: Kept, faces: readonly number[], at: LocalShadowChanges): number {
  const { spheres, boxes } = at;
  if (!lampPatchesOn()) return viewsHolding(k, faces, spheres, boxes);
  let bits = 0;
  const one = _one;
  for (let m = 0; m + 3 < spheres.length; m += 4) {
    for (let n = 0; n < 4; n += 1) one.sphere[n] = spheres[m + n]!;
    const b = (m / 4) * BOX_NUMBERS;
    const boxed = boxes !== undefined && !Number.isNaN(boxes[b]!);
    if (boxed) for (let n = 0; n < BOX_NUMBERS; n += 1) one.box[n] = boxes[b + n]!;
    const holding = viewsHolding(k, faces, one.sphere, boxed ? one.box : undefined);
    if (holding === 0) continue;
    bits |= holding;
    const [x, y, z, r] = one.sphere as [number, number, number, number];
    if (boxed) {
      _box.min.fromArray(one.box);
      _box.max.fromArray(one.box, 3);
    } else {
      _box.min.set(x - r, y - r, z - r);
      _box.max.set(x + r, y + r, z + r);
    }
    for (let i = 0; i < faces.length; i += 1) if ((holding & (1 << i)) !== 0) k.layers[faces[i]!]!.coming.add(k.cameras[faces[i]!]!, _box.min, _box.max);
  }
  return bits;
}

/** The views (bits) of a light that hold something which moved, and those with one nobody knows how far it went (it came, or left). */
interface StrayedViews {
  all: number;
  unknown: number;
}

/**
 * The views (as {@link viewsHolding}) that hold one of `spheres`, each of which went `by` metres; how far the one that
 * went the furthest in each did as the light sees it, metres a metre from it, into `strayed` where that is more.
 */
export function strayedIn(light: { readonly frusta: readonly THREE.Frustum[]; readonly reach: THREE.Sphere }, faces: readonly number[], spheres: ArrayLike<number>, by: ArrayLike<number>, strayed: Float64Array): StrayedViews {
  const { center, radius } = light.reach;
  const views: StrayedViews = { all: 0, unknown: 0 };
  for (let m = 0; m + 3 < spheres.length; m += 4) {
    const r = spheres[m + 3]!;
    const at = _sphere.center.set(spheres[m]!, spheres[m + 1]!, spheres[m + 2]!);
    const d = at.distanceToSquared(center);
    if (d >= (radius + r) ** 2) continue;
    _sphere.radius = r;
    const went = by[m / 4] ?? Number.POSITIVE_INFINITY;
    const known = went < Number.POSITIVE_INFINITY;
    const seen = went / Math.max(Math.sqrt(d), SHADOW_CAMERA_NEAR);
    for (let i = 0; i < faces.length; i += 1) {
      const bit = 1 << i;
      if (((known ? views.all : views.unknown) & bit) !== 0 && !(known && seen > strayed[i]!)) continue;
      if (!light.frusta[faces[i]!]!.intersectsSphere(_sphere)) continue;
      views.all |= bit;
      if (known) strayed[i] = Math.max(strayed[i]!, seen);
      else views.unknown |= bit;
    }
  }
  return views;
}

/** `camera` as three's spot shadow camera for `light` (its cone, near 0.5 m) reaching `far` metres, in `renderer`'s depth conventions. */
function placeSpotCamera(camera: THREE.PerspectiveCamera, light: THREE.SpotLight, far: number, renderer: Pick<AtlasRenderer, 'coordinateSystem' | 'reversedDepthBuffer'>): void {
  project(camera, THREE.MathUtils.RAD2DEG * 2 * light.angle, far, renderer);
  const w = light.matrixWorld.elements;
  _target.setFromMatrixPosition(light.target.matrixWorld);
  // As three's spot shadow: at the light, looking at its target (lookAt reads the world matrix it brings up to date).
  camera.position.set(w[12]!, w[13]!, w[14]!);
  camera.lookAt(_target);
  camera.updateMatrixWorld(true);
}
