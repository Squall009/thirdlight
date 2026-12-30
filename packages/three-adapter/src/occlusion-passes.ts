/**
 * The frame in two passes on WebGPU (occlusion culling's depth pyramid path):
 * the environment renderer's scene pass draws its one render as
 *
 * 1. the first pass: the opaque draws that fill the depth (every occluder
 *    role but `none`) and the `_OCC` stand-ins, which record into the
 *    pyramid only (occlusion-pyramid.ts), never into the scene's depth;
 * 2. the depth pyramid, reduced from the first pass's depth by compute;
 * 3. the second pass into the same targets without clearing: the opaque
 *    draws that do not count as occluders (cut-out, double-sided and
 *    opted-out surfaces, a model whose stand-ins speak for it) and every
 *    transparent draw.
 *
 * Instanced draws are culled copy by copy on the GPU (occlusion-instances.ts):
 * before the first pass a dispatch lists every copy but those the frame before
 * tested hidden, which the first pass draws; after the pyramid another tests
 * every copy in view and lists those visible now that the first pass left out.
 * Rows tested as boxes (terrain nodes, large surfaces) draw that list in the
 * second pass (drawn in both passes, each time its own list); every other
 * row's late copies are drawn by the next frame's first pass, so the second
 * render hides those rows from three's walk (`?lateCopies=same` draws them in
 * the second pass, as boxes are). Block and architecture chunks, merged cells and models drawn
 * alone are culled whole (occlusion-whole.ts): each is encoded in one pass,
 * the first when it fills the depth and was seen at the last answer, else the
 * second, where its indirect draw draws it only if this frame's pyramid shows
 * it.
 *
 * Each draw is drawn once, in one of the passes, with what it reads in the
 * one-pass frame: the depth it tests against is the opaque depth in front of
 * it either way (opaque draws are order-independent under the depth test),
 * and transparent draws come after every opaque one in both. So the picture
 * is the one-pass picture, but for copies a corner or a door uncovers, which
 * show a frame late.
 *
 * A split screen draws its pictures one after another, each in these two
 * passes with the pyramid reduced from its own depth in between, from one
 * table of what may be culled and through one set of programs.
 *
 * The pyramid's and the tests' programs are built beside the frames: until all
 * a frame takes are there, it is drawn in the same two passes with nothing
 * tested and every copy in view drawn.
 *
 * Which pass draws what is three's render-object function, set for the two
 * renders only (a nested render, a shadow map's, sets its own and puts this
 * one back; another camera's draws pass through). The scene pass's clear,
 * its targets and outputs are three's `PassNode` render's: the second
 * render only turns the clear off and leaves the targets as they are.
 */
import type * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { threadProfiler as P } from '@thirdlight/shared';

import { DrawPacks, isRecorded } from './draw-packs';
import { drawnAsTransparent, PassDrawList } from './pass-draw-list';
import { RestingChildren, type PassedBy } from './resting-draws';
import type { N } from './effects-tsl';
import { frameDepthCopies } from './frame-copy';
import { frameParts } from './frame-parts';
import { renderCallOf } from './material-variant';
import type { Occludee, OccludeeRegistry } from './occludees';
import { InstanceOcclusion } from './occlusion-instances';
import { DepthPyramid, type PyramidSource } from './occlusion-pyramid';
import { WholeOcclusion } from './occlusion-whole';
import { transparentRunsOf } from './transparent-runs';

/**
 * `object.userData[AFTER_PYRAMID_KEY] = true`: a draw below the scene's drawables (so no occludee) that hides
 * nothing the pyramid needs and costs most per pixel (the far field's ray-marched boxes): drawn in the second
 * pass only, so its copies are tested against this frame's pyramid of everything drawn before it.
 */
export const AFTER_PYRAMID_KEY = '__tlAfterPyramid';

/**
 * The two-pass frame's parts as spans of the page's thread (inside the frame's draw submit, so in its category):
 * what the page pays for the path is read by part, the second render's walk apart from the first's.
 */
const FIRST_RENDER_SPAN = P.span('two-pass first render', 'render');
const PYRAMID_SPAN = P.span('two-pass pyramid and lists', 'render');
const SECOND_RENDER_SPAN = P.span('two-pass second render', 'render');

/** `scene.userData[PYRAMID_WANTED_KEY]`: when (ms, `performance.now()`) a draw last asked for the pyramid path, and the scene's two-pass frames then. */
const PYRAMID_WANTED_KEY = '__tlPyramidWanted';
/** `scene.userData[PYRAMID_DRAWS_KEY]`: how many frames of the scene were drawn in two passes. */
const PYRAMID_DRAWS_KEY = '__tlPyramidDraws';
/** How long a draw's ask holds after its last draw (a hidden far field gives the path back after it). */
const PYRAMID_WANTED_MS = 2000;
/**
 * How many two-pass frames an ask holds for at least, however long they take: frames not drawn (a present held for
 * programs, one long frame) never give the path back, which would rebuild the post stack, and with its new scene pass
 * every program, twice.
 */
export const PYRAMID_WANTED_DRAWS = 30;

const pyramidDrawsOf = (scene: THREE.Object3D): number => (scene.userData[PYRAMID_DRAWS_KEY] as number | undefined) ?? 0;

/** A frame of `scene` is drawn in two passes (counted against the pyramid path's ask). */
export function twoPassFrameDrawn(scene: THREE.Object3D): void {
  scene.userData[PYRAMID_DRAWS_KEY] = pyramidDrawsOf(scene) + 1;
}

/** Right before its draw: `scene` draws something the pyramid path saves pixels on (occlusion `auto` turns it on). */
export function wantPyramidPath(scene: THREE.Object3D): void {
  scene.userData[PYRAMID_WANTED_KEY] = { at: performance.now(), draws: pyramidDrawsOf(scene) };
}

/** Whether a draw of `scene` asked for the pyramid path lately: within PYRAMID_WANTED_MS or PYRAMID_WANTED_DRAWS two-pass frames. */
export function pyramidPathWanted(scene: THREE.Object3D): boolean {
  const t = scene.userData[PYRAMID_WANTED_KEY] as { at: number; draws: number } | undefined;
  return t !== undefined && (performance.now() - t.at < PYRAMID_WANTED_MS || pyramidDrawsOf(scene) - t.draws < PYRAMID_WANTED_DRAWS);
}

/** What the environment renderer's scene pass asks of a frame drawn in two passes. */
export interface ScenePasses {
  /**
   * Draw the scene pass's render (`render`: the renderer's own, the pass's
   * target, outputs and clear already set) as two passes with the pyramid
   * between them. `target` is the pass's render target (its depth is the pyramid's source).
   */
  draw(render: (scene: THREE.Object3D, camera: THREE.Camera) => void, scene: THREE.Object3D, camera: THREE.Camera, target: THREE.RenderTarget): void;
  /** The pyramid drawn over the frame instead of the picture (`?occlusion=pyramid`); null: the picture. `key` changes when the node must be built again. */
  view(): { readonly key: string; node(camera: { near: N; far: N }): N } | null;
}

type RenderObjectFunction = (object: THREE.Object3D, scene: THREE.Scene, camera: THREE.Camera, geometry: THREE.BufferGeometry, material: THREE.Material, group: unknown, lightsNode: unknown, clippingContext: unknown, passId: unknown) => void;

interface PassRenderer {
  autoClear: boolean;
  getRenderObjectFunction(): RenderObjectFunction | null;
  setRenderObjectFunction(fn: RenderObjectFunction | null): void;
  renderObject: RenderObjectFunction;
}

function hasTransparentMaterial(o: THREE.Object3D): boolean {
  const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
  if (m === undefined) return false;
  if (!Array.isArray(m)) return drawnAsTransparent(m);
  for (let i = 0; i < m.length; i += 1) {
    if (drawnAsTransparent(m[i]!)) return true;
  }
  return false;
}

/**
 * Whether the second render may hide `o` while three walks the scene for it: a draw the first pass drew whole
 * (an occluder, not drawn by the second pass too nor moved to it) with nothing below it. Hiding hides a subtree:
 * a child of an animated model's mesh (its glass, a part that hides nothing, a light) is the second pass's to
 * draw or to light with, so a draw with children is walked.
 */
export function liftedForSecondPass(o: Occludee, bothPasses: boolean, second: boolean): boolean {
  return o.role !== 'none' && o.object.visible && o.object.children.length === 0 && !bothPasses && !second;
}

export class TwoPassFrame implements ScenePasses {
  readonly pyramid: DepthPyramid;
  /** The instanced copies culled against the pyramid. */
  readonly instances: InstanceOcclusion;
  /** The draws culled whole against it. */
  readonly wholes: WholeOcclusion;
  /** The table is this frame's own (made by it, disposed with it). */
  private readonly ownsInstances: boolean;
  /** The pass drawing now (0: neither): the stand-ins draw in the first only. */
  drawing: 0 | 1 | 2 = 0;
  /** The pyramid level shown over the frame (null: the picture). */
  shown: number | null = null;
  /** Frames drawn in two passes (all pictures of a split screen: one), and the table's stamp in the last. */
  frames = 0;
  /** The first pass's recordings (null: none are made). */
  get packs(): DrawPacks | null {
    return this.recorded ?? null;
  }
  private counted = 0;
  private camera: THREE.Camera | null = null;
  private scene: THREE.Object3D | null = null;
  private readonly r: PassRenderer;
  /** The first pass's draws that stay as they are, recorded (undefined: not asked yet; null: none are). */
  private recorded: DrawPacks | null | undefined;
  /** The second pass's, of what does not fill the depth. */
  private recordedSecond: DrawPacks | null = null;
  /** The children of the scene the walk for both passes need not come to. */
  private children: RestingChildren | null = null;
  /** Each render's draws, handed to three in place of the whole scene. */
  private readonly list = new PassDrawList();
  /** The first pass's draws, hidden while the second render looks for its draws (and shown before it draws anything). */
  private readonly lifted: THREE.Object3D[] = [];
  /** The rows whose late copies wait for the next frame (reused). */
  private readonly deferred: THREE.Object3D[] = [];

  constructor(
    renderer: WebGPURenderer,
    private readonly registry: OccludeeRegistry,
    /** The culled-instance table (the occlusion culler's: it outlives the path, for the copy sets' rows; absent: one of its own). */
    instances?: InstanceOcclusion,
  ) {
    const frame = this as TwoPassFrame;
    this.pyramid = new DepthPyramid(renderer);
    this.ownsInstances = instances === undefined;
    this.instances = instances ?? new InstanceOcclusion(renderer, { get drawing() { return frame.drawing; }, firstPass: (o) => !this.secondPass(o) });
    this.wholes = new WholeOcclusion(this.instances);
    this.r = renderer as unknown as PassRenderer;
  }

  /** Whether `object` draws in the second pass: one marked to draw after the pyramid, an occludee that is no occluder (its role is `none`), or a draw culled whole that was hidden at its last answer. */
  secondPass(object: THREE.Object3D): boolean {
    return object.userData[AFTER_PYRAMID_KEY] === true || this.registry.get(object)?.role === 'none' || this.wholes.second(object);
  }

  /** Whether a draw is the pass's: a render one of its draws starts, of a scene of its own or for another camera, is not. */
  private own(scene: THREE.Object3D, camera: THREE.Camera): boolean {
    return camera === this.camera && scene === this.scene;
  }

  private readonly first: RenderObjectFunction = (object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId) => {
    this.list.end();
    if (this.lifted.length > 0) this.showLifted();
    if (!this.own(scene, camera)) {
      this.drawObject(object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId);
      return;
    }
    const packs = this.recorded;
    const transparent = drawnAsTransparent(material);
    const later = !transparent && this.secondPass(object);
    packs?.first(object, scene, camera, material, (lightsNode ?? null) as never, this.drawAlone, !later);
    if (transparent || later) return;
    if (this.instances.mergedPath === 'first-instance') {
      const taken = this.instances.mergedDraws.takeForPass(object, 'first');
      if (taken === 'suppress') return;
      if (taken !== 'none') {
        packs?.drawing();
        this.drawObject(taken.mesh, scene, camera, taken.geometry, taken.material, group, lightsNode, clippingContext, passId);
        // (One drawn in both passes is drawn otherwise in each.)
        if (taken.keyParts.occlusionRole === 'first') packs?.drew(taken.mesh, taken.material);
        return;
      }
    }
    packs?.drawing();
    this.drawObject(object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId);
    if (!this.instances.bothPasses(object) && !this.instances.isCopyRow(object)) packs?.drew(object, material);
  };

  /** Whether the first pass has the draw of a merged group out of a recording. */
  private readonly recordedMerged = (mesh: THREE.Mesh): boolean => this.recorded?.takeBeside(mesh) === true;

  /** A draw that was to come out of a recording and does not. */
  private readonly drawAlone: RenderObjectFunction = (...draw) => this.drawObject(...draw);

  private readonly second: RenderObjectFunction = (object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId) => {
    this.list.end();
    if (this.lifted.length > 0) this.showLifted();
    if (!this.own(scene, camera)) {
      this.drawObject(object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId);
      return;
    }
    // The opaque list again: only what the first pass left (three's background mesh, drawn first, is not drawn twice),
    // and the culled instanced occluders' copies it left out.
    if (!drawnAsTransparent(material) && !this.secondPass(object) && !this.instances.bothPasses(object)) return;
    const packs = this.recordedSecond;
    packs?.first(object, scene, camera, material, (lightsNode ?? null) as never, this.drawAlone);
    if (this.wholes.second(object)) {
      this.wholes.drawSecond(object, geometry, () => this.drawObject(object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId));
      return;
    }
    if (this.instances.mergedPath === 'first-instance') {
      const taken = this.instances.mergedDraws.takeForPass(object, 'second');
      if (taken === 'suppress') return;
      if (taken !== 'none') {
        this.drawObject(taken.mesh, scene, camera, taken.geometry, taken.material, group, lightsNode, clippingContext, passId);
        return;
      }
    }
    if (drawnAsTransparent(material)) {
      this.drawObject(object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId);
      return;
    }
    packs?.drawing();
    this.drawObject(object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId);
    if (!this.instances.bothPasses(object) && !this.instances.isCopyRow(object)) packs?.drew(object, material);
  };

  /** The pass's render-object function, counted and timed on a page that measures the frame's parts. */
  private readonly measured = { 1: this.measuredPass(1, this.first), 2: this.measuredPass(2, this.second) };

  private measuredPass(pass: 1 | 2, fn: RenderObjectFunction): RenderObjectFunction {
    return (object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId) => {
      if (this.own(scene, camera)) frameParts.listed(pass, drawnAsTransparent(material));
      const nested = frameParts.nestedMsNow();
      const at = performance.now();
      try {
        fn(object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId);
      } finally {
        frameParts.recordTimed(pass, performance.now() - at, nested);
      }
    };
  }

  /** Hand a draw on to three (counted by pass where the frame's parts are measured). */
  private drawObject(
    object: THREE.Object3D,
    scene: THREE.Scene,
    camera: THREE.Camera,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    group: unknown,
    lightsNode: unknown,
    clippingContext: unknown,
    passId: unknown,
  ): void {
    if (frameParts.on && this.drawing !== 0) frameParts.drew(this.drawing);
    this.r.renderObject(object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId);
    if (this.drawing === 2 && material.depthWrite) frameDepthCopies.wrote();
  }

  /** The frame a picture is drawn in counts once, however many it has (a table never updated: each draw is a frame). */
  private count(scene: THREE.Object3D): void {
    const { stamp } = this.instances.lateCopies;
    if (stamp !== 0 && stamp === this.counted) return;
    this.counted = stamp;
    this.frames += 1;
    twoPassFrameDrawn(scene);
  }

  draw(render: (scene: THREE.Object3D, camera: THREE.Camera) => void, scene: THREE.Object3D, camera: THREE.Camera, target: THREE.RenderTarget): void {
    const r = this.r;
    const measure = frameParts.on;
    const s = scene as THREE.Scene;
    const saved = { autoClear: r.autoClear, fn: r.getRenderObjectFunction(), background: s.background, matrixWorldAutoUpdate: s.matrixWorldAutoUpdate };
    this.camera = camera;
    this.scene = scene;
    this.count(scene);
    // Three brings the matrices up to date by walking the scene, which needs the scene whole.
    const listed = !s.matrixWorldAutoUpdate;
    try {
      P.begin(FIRST_RENDER_SPAN);
      if (this.recorded === undefined) {
        this.children = new RestingChildren(isRecorded);
        this.recorded = DrawPacks.for(this.r, this.children);
        this.recordedSecond = DrawPacks.for(this.r, this.children);
      }
      const depth: PyramidSource | null = target.depthTexture === null ? null : { depth: target.depthTexture, width: target.width, height: target.height, samples: target.samples };
      const pyramid = depth !== null && this.pyramid.ready(depth);
      const tests = depth !== null && this.instances.begin(this.pyramid, camera, pyramid);
      if (tests) this.instances.runEarly(camera);
      // (Which draws both passes draw is known from here on.)
      if (listed) {
        this.recorded?.begin(scene, camera, this.testedByCard);
        this.recordedSecond?.begin(scene, camera, this.testedByCard);
        this.list.collect(scene, camera, this);
      }
      if (this.instances.mergedPath === 'first-instance') {
        this.instances.mergedDraws.beginPass('first');
        this.instances.mergedDraws.hideSuppressedForPass('first', this.lifted, listed ? this.recordedMerged : null);
      }
      this.drawing = 1;
      r.setRenderObjectFunction(measure ? this.measured[1] : this.first);
      if (measure) frameParts.passRendered(1);
      if (listed) this.list.beginView(this.inFirst, false);
      render(scene, camera);
      this.list.end();
      if (listed) this.recorded?.end();
      if (this.lifted.length > 0) this.showLifted();
      this.drawing = 0;
      P.end(FIRST_RENDER_SPAN);
      P.begin(PYRAMID_SPAN);
      if (pyramid) this.pyramid.build(depth, () => (tests ? this.instances.lateNode(this.pyramid, camera) : null));
      if (tests) this.instances.runFresh();
      this.drawing = 2;
      // No clear: three clears without autoClear only for a colour background, so it is lifted for this render.
      // (The flags `autoClearColor` / `Depth` stay: a shadow map drawn inside this render sets autoClear for its
      // own target and must clear it. For the same reason nothing here uses the renderer's opaque / transparent
      // switches: a nested shadow render keeps them and would leave transparent casters out.)
      r.autoClear = false;
      if ((s.background as THREE.Color | null)?.isColor === true) s.background = null;
      r.setRenderObjectFunction(measure ? this.measured[2] : this.second);
      if (measure) frameParts.passRendered(2);
      // The second render finds its few draws among every object of the scene: the first pass's are hidden while
      // three walks the scene, and shown again at its first draw (before anything it draws can render a shadow
      // map, which must see every caster).
      if (!listed) for (const o of this.registry.values()) {
        if (o.role !== 'none' && o.object.visible && o.object.children.length === 0 && !this.instances.bothPasses(o.object) && !this.wholes.second(o.object)) {
          o.object.visible = false;
          this.lifted.push(o.object);
        }
      }
      // The rows whose late copies the next frame draws (most of them below a set's group, not the registry's).
      this.instances.lateCopies.leftToNextFrame(this.deferred);
      for (const o of this.deferred) {
        if (!o.visible || o.children.length > 0 || hasTransparentMaterial(o)) continue;
        o.visible = false;
        this.lifted.push(o);
      }
      this.deferred.length = 0;
      P.end(PYRAMID_SPAN);
      P.begin(SECOND_RENDER_SPAN);
      s.matrixWorldAutoUpdate = false;
      if (this.instances.mergedPath === 'first-instance') {
        this.instances.mergedDraws.beginPass('second');
        this.instances.mergedDraws.hideSuppressedForPass('second', this.lifted);
      }
      if (listed) {
        // Those of a material drawn together, as far as each still comes after what lies behind it.
        transparentRunsOf(scene)?.arrange(this.list.transparent, this.list.whole, camera, renderCallOf(r));
        this.list.beginView(this.inSecond, true);
      }
      // (Its recordings are drawn before all else; what is drawn after them goes through `drawObject`.)
      frameDepthCopies.during(() => render(scene, camera));
      this.list.end();
      if (listed) this.recordedSecond?.end();
      P.end(SECOND_RENDER_SPAN);
    } finally {
      this.list.clear();
      this.showLifted();
      this.drawing = 0;
      this.camera = null;
      this.scene = null;
      r.autoClear = saved.autoClear;
      s.background = saved.background;
      s.matrixWorldAutoUpdate = saved.matrixWorldAutoUpdate;
      r.setRenderObjectFunction(saved.fn);
    }
  }

  /** What each render's object function may draw of what is not only see-through (an object with several materials: by each, so it is asked there). */
  /** Whether `o`, in view, comes out of a recording of either pass (the draw list asks). */
  take(o: THREE.Object3D): boolean {
    return this.recorded?.take(o) === true || this.recordedSecond?.take(o) === true;
  }

  passedBy(): PassedBy | null {
    return this.recorded?.passedBy() ?? this.recordedSecond?.passedBy() ?? null;
  }

  walked(listed: THREE.Object3D[]): void {
    this.recorded?.walked(listed);
    this.recordedSecond?.walked(listed);
  }

  private readonly inFirst = (o: THREE.Object3D): boolean => !this.secondPass(o);
  /** (A recorded draw was one pass's: only the card's test of it, or of its copies, makes it another's too with nothing about it changed.) */
  private readonly testedByCard = (o: THREE.Object3D): boolean => this.wholes.second(o) || this.instances.bothPasses(o);
  private readonly inSecond = (o: THREE.Object3D): boolean => hasTransparentMaterial(o) || this.secondPass(o) || this.instances.bothPasses(o);

  private showLifted(): void {
    for (const o of this.lifted) o.visible = true;
    this.lifted.length = 0;
  }

  view(): { readonly key: string; node(camera: { near: N; far: N }): N } | null {
    const level = this.shown;
    if (level === null) return null;
    const pyramid = this.pyramid;
    const logarithmic = (this.r as unknown as { logarithmicDepthBuffer?: boolean }).logarithmicDepthBuffer === true;
    // The node reads the buffer it was built with: a new buffer (a larger size) or a first one rebuilds it.
    return { key: `pyramid:${level}:${pyramid.generation}:${pyramid.layout() === null ? 0 : 1}`, node: (camera) => pyramid.viewNode(level, camera, logarithmic) };
  }

  dispose(): void {
    this.recorded?.dispose();
    this.recordedSecond?.dispose();
    this.children?.quiet.clear();
    this.wholes.clear();
    if (this.ownsInstances) this.instances.dispose();
    this.pyramid.dispose();
  }
}
