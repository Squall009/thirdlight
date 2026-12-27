/**
 * Motion vectors: where each pixel's surface was on the last frame's screen,
 * written by the scene pass beside its colour (an MRT `velocity` target) for
 * the temporal upscale (`post-taau.ts`).
 *
 * three works out a draw's motion from its model matrix and the camera's
 * last frame, and follows skinned, instanced and batched meshes' previous
 * vertex places itself (`positionPrevious`, whenever the target holds
 * `velocity`). What it does not know is what morph targets and a material's
 * own vertex stage (`positionNode`) do: the previous place is the geometry's
 * vertex, so a smile, a terrain page, a billboard or a bent plant would report
 * the whole displacement as motion. The vertex stage is given its previous
 * place here:
 *
 * - a morphed vertex was where its weights of now put it (one drawn from the
 *   palette pool where those of the last frame did: `batch-morphs.ts`);
 * - by default the displacement is taken as steady: last frame's vertex is
 *   this frame's moved by the same offset (a terrain page, an impostor, a
 *   mesh decal's push);
 * - a material whose displacement moves by itself (the wind) says so with
 *   {@link OWN_PREVIOUS_POSITION_KEY} and assigns `positionPrevious` in its
 *   own vertex stage (the offset at the last frame's clock).
 *
 * The motion itself is this module's ({@link objectMotion}), not three's
 * `velocity` node: three's multiplies the model, view and projection
 * matrices together for every pixel, now and for the last frame (the village
 * class's scene pass took 1.3 ms longer at 1080p on the Iris Xe). Here the
 * camera's matrices are render-group uniforms set once a picture's frame (unjittered:
 * the temporal upscale's sub-pixel jitter is not motion), each object keeps
 * its last world matrix, and both clip positions are worked out per vertex
 * from the vertex stage's final places.
 *
 * What is held in the view moves with the camera, a few centimetres from it:
 * its places are taken in the camera's axes, not the world's (which, far from
 * its origin, are too coarse for that), and across the screen by its own field
 * of view ({@link heldMotion}).
 *
 * Beside its motion a draw may say that it is a picture and how new it is
 * ({@link OWN_FRESHNESS_KEY}): a surface that changed what it shows where it
 * stands has no motion that tells of it. A character's draw says that it is
 * one ({@link isCharacter}): what it walks away from has no motion either.
 *
 * A blended draw (glass, particles, decals) writes no motion of its own: it
 * outputs the one value its blend leaves the target unchanged with, so the
 * surface behind it keeps its motion (Unreal's default for translucency). A
 * moving transparent thing therefore smears a little in the history; the
 * upscale's neighbourhood clamp keeps that short.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';
import { heldAcross, heldAcrossWas, isHeldDraw } from './held-sight';
import { SKIN_DRAW_KEY } from './skin-draw';

const TSL: N = TSLTyped;
const { abs, max, modelWorldMatrix, morphReference, positionLocal, positionPrevious, positionView, renderGroup, select, subBuild, uniform, varying, vec4 } = TSL;

/**
 * `material.userData[OWN_PREVIOUS_POSITION_KEY] = true`: the material's
 * `positionNode` assigns `positionPrevious` itself (when the build needs
 * previous data), so the steady-offset default is not applied.
 */
export const OWN_PREVIOUS_POSITION_KEY = '__tlOwnPreviousPosition';

/** The name of the scene pass's motion target (three's velocity MRT name: its skinning and instancing look for it). */
export const MOTION_TARGET = 'velocity';

/** Seconds between the last two frames drawn with motion vectors (one write a frame): what a moving particle's last place is worked out with. */
export const motionFrameSeconds: N = uniform(1 / 60).setGroup(renderGroup);

/**
 * How much of a drawn pixel one of the screen is (across): under 1 while the temporal upscale puts the picture together
 * from several frames of fewer pixels, 1 without it. A surface that filters its own picture is no softer than this.
 */
export const shownPixel: N = uniform(1).setGroup(renderGroup);

/** The camera's view-projection this frame and the last (unjittered; set before each picture's frame by its {@link MotionCamera}). */
const viewProjection: N = uniform(new THREE.Matrix4()).setGroup(renderGroup);
const lastViewProjection: N = uniform(new THREE.Matrix4()).setGroup(renderGroup);
/** Its projection alone, this frame and the last, and its last view (kept in doubles: what a held object's last place is brought into). */
const projectionNow: N = uniform(new THREE.Matrix4()).setGroup(renderGroup);
const projectionLast: N = uniform(new THREE.Matrix4()).setGroup(renderGroup);
const lastView = new THREE.Matrix4();
/** The last frame's camera's right and up in the world: how a picture that turns to the view stood then. */
export const lastCameraRight: N = uniform(new THREE.Vector3(1, 0, 0)).setGroup(renderGroup);
export const lastCameraUp: N = uniform(new THREE.Vector3(0, 1, 0)).setGroup(renderGroup);

/**
 * The camera a picture is seen through, from frame to frame. Every picture has its own: a split screen draws several in
 * one frame, and what one's motion is measured from is its own last frame.
 */
export class MotionCamera {
  private readonly projection = new THREE.Matrix4();
  private readonly view = new THREE.Matrix4();
  private seen = false;

  /** Before a frame of the picture drawn with motion vectors: its camera's unjittered projection and view (the last frame's are kept). */
  frame(projection: THREE.Matrix4, view: THREE.Matrix4): void {
    if (!this.seen) {
      this.projection.copy(projection);
      this.view.copy(view);
      this.seen = true;
    }
    (lastViewProjection.value as THREE.Matrix4).multiplyMatrices(this.projection, this.view);
    (projectionLast.value as THREE.Matrix4).copy(this.projection);
    lastView.copy(this.view);
    // A view matrix is a camera's turned back: its rows are the camera's axes.
    const e = this.view.elements;
    (lastCameraRight.value as THREE.Vector3).set(e[0]!, e[4]!, e[8]!);
    (lastCameraUp.value as THREE.Vector3).set(e[1]!, e[5]!, e[9]!);
    (viewProjection.value as THREE.Matrix4).multiplyMatrices(projection, view);
    (projectionNow.value as THREE.Matrix4).copy(projection);
    this.projection.copy(projection);
    this.view.copy(view);
  }
}

/** Where a world place is on this frame's screen and on the last frame's (clip space), and the motion between the two (NDC). */
export const clipNow = (world: N): N => viewProjection.mul(vec4(world, 1));
export const clipLast = (world: N): N => lastViewProjection.mul(vec4(world, 1));
export const clipMotion = (now: N, was: N): N => now.xy.div(now.w).sub(was.xy.div(was.w));

/**
 * The frame drawn now, by number. A frame draws an object more than once (a picture's two passes, the pictures of a split
 * screen): what is kept of it from frame to frame rolls over with the first of them only.
 */
let frameNow = 0;

/** A frame begins (before its first picture). */
export function motionFrameBegins(): void {
  frameNow += 1;
}

/** The number of the frame drawn now: the same for all of its pictures. */
export const motionFrame = (): number => frameNow;

/** Each drawn object's world matrix as it is drawn on this frame, and as it was on the last that drew it. */
interface DrawnAt {
  frame: number;
  readonly now: THREE.Matrix4;
  readonly last: THREE.Matrix4;
}
const drawnAt = new WeakMap<THREE.Object3D, DrawnAt>();
/** What goes with whichever camera draws it (a sky round the eye), so that it stands elsewhere in each picture of a frame: where each had it. */
const drawnFor = new WeakMap<THREE.Object3D, WeakMap<object, DrawnAt>>();

function lastWorldOf(object: THREE.Object3D, camera: object): THREE.Matrix4 {
  const each = drawnFor.get(object);
  if (each !== undefined) return keptIn(each, camera, object.matrixWorld).last;
  const at = keptIn(drawnAt, object, object.matrixWorld);
  if (at.now.equals(object.matrixWorld)) return at.last;
  const own = new WeakMap<object, DrawnAt>();
  drawnFor.set(object, own);
  return keptIn(own, camera, object.matrixWorld).last;
}

/** What `kept` holds for `key` in this frame, drawn at `world`. */
function keptIn<K extends object>(kept: WeakMap<K, DrawnAt>, key: K, world: THREE.Matrix4): DrawnAt {
  let at = kept.get(key);
  if (at === undefined) kept.set(key, (at = { frame: frameNow, now: world.clone(), last: world.clone() }));
  else if (at.frame !== frameNow) {
    at.frame = frameNow;
    at.last.copy(at.now);
    at.now.copy(world);
  }
  return at;
}

/** Whether three gives a mesh's last places in its frame of now: its bones place it in the world, and it is brought back from there by its matrix of now. */
const lastPlacesNow = (o: THREE.Object3D): boolean => (o as THREE.SkinnedMesh).isSkinnedMesh === true && (o as THREE.SkinnedMesh).bindMode === THREE.AttachedBindMode;

/**
 * A draw's motion on screen (NDC, this frame's place minus the last's): the
 * vertex now and as it was (its object's last matrix, its own last place),
 * each through its frame's view-projection, per vertex.
 */
class ObjectMotionNode extends (THREE.Node as unknown as new (type: string) => { [k: string]: unknown; updateType: string }) {
  static get type(): string {
    return 'ObjectMotionNode';
  }

  /** What takes the drawn object's last places to the world, or held in the view to the last frame's view (the object's own uniform). */
  readonly lastModel: N = uniform(new THREE.Matrix4());

  constructor(private readonly held = false) {
    super('vec2');
    this.updateType = TSL.NodeUpdateType.OBJECT;
  }

  update({ object, camera }: { object: THREE.Object3D; camera: THREE.Camera }): void {
    const last = lastWorldOf(object, camera);
    const from = lastPlacesNow(object) ? object.matrixWorld : last;
    const to = this.lastModel.value as THREE.Matrix4;
    if (this.held) to.multiplyMatrices(lastView, from);
    else to.copy(from);
  }

  setup(): N {
    const last = this.lastModel.mul(vec4(positionPrevious, 1));
    if (!this.held) return clipMotion(varying(viewProjection.mul(modelWorldMatrix.mul(vec4(positionLocal, 1)))), varying(lastViewProjection.mul(last)));
    const now = varying(projectionNow.mul(vec4(positionView, 1)));
    const was = varying(projectionLast.mul(last));
    return now.xy.div(now.w).mul(heldAcross).sub(was.xy.div(was.w).mul(heldAcrossWas));
  }
}

/** The motion of the draw being built, and of one held in the view. */
export const objectMotion: N = TSL.nodeObject(new ObjectMotionNode());
export const heldMotion: N = TSL.nodeObject(new ObjectMotionNode(true));

/** The node of `nodes` that keeps the drawn object's last matrix: run once a refresh, or that matrix is this frame's (undefined: none). */
export function motionNodeOf(nodes: readonly unknown[]): { readonly lastModel: N } | undefined {
  return nodes.find((n): n is ObjectMotionNode => n instanceof ObjectMotionNode);
}

/**
 * `material.userData[OWN_MOTION_KEY] = node`: the material knows each pixel's motion itself (a vec2, NDC, this frame's
 * place minus the last's), where its vertices are not its surface (a full-screen draw shading hits it read from a
 * target): the motion target takes it in place of the vertices' motion.
 */
export const OWN_MOTION_KEY = '__tlOwnMotion';

/** A point's motion on screen (NDC, this frame's place minus the last's) from its world place now and as it was on the last frame (fragment or vertex stage). */
export function worldMotion(now: N, was: N): N {
  return clipMotion(clipNow(now), clipLast(was));
}

/**
 * `material.userData[OWN_FRESHNESS_KEY] = node`: the surface is a picture that changes what it shows without moving (a
 * sprite), and how new it is: the least share of it the temporal upscale takes from this frame. 1 forgets all it held
 * there; 1, 1/2, 1/3 … over the frames after a change is the mean of the frames since. 0: as old as any other surface.
 */
export const OWN_FRESHNESS_KEY = '__tlOwnFreshness';

/** What the target's third channel holds more of for a picture, whatever its age, and for one that moves over the screen. */
const PICTURE = 1 / 1024;
const PICTURE_MOVES = 2;
/** Motion (NDC) up to which a picture stands: a hundredth of a pixel on a large screen. */
const STANDS = 5e-6;

/** The third channel for a picture `fresh` new that moved by `x`, `y` (NDC). */
export const pictureMark = (fresh: N, x: N, y: N): N => fresh.add(PICTURE).add(select(max(abs(x), abs(y)).greaterThan(STANDS), PICTURE_MOVES, 0));
/** What a mark says: a picture is drawn there; it moves; how new it is. */
export const isPicture = (mark: N): N => mark.greaterThan(PICTURE / 2);
export const pictureMoves = (mark: N): N => mark.greaterThan(PICTURE_MOVES - 0.5);
export const pictureFreshness = (mark: N): N => mark.sub(select(pictureMoves(mark), PICTURE_MOVES, PICTURE));

/** What the target's third channel holds for a character (a person, an animal: what its bones move). */
const CHARACTER = -1;
/** What a mark says: a character is drawn there. */
export const isCharacter = (mark: N): N => mark.lessThan(CHARACTER / 2);
/** Whether a draw is a character's: a mesh on its own bones, or a batch of them. */
const drawsCharacter = (o: THREE.Object3D | null | undefined): boolean => (o as THREE.SkinnedMesh | null | undefined)?.isSkinnedMesh === true || o?.userData[SKIN_DRAW_KEY] !== undefined;

/** Whether a build draws into a target holding motion vectors (three's own test: its MRT has `velocity`). */
export function needsPreviousPlace(builder: unknown): boolean {
  return (builder as { needsPreviousData?: () => boolean }).needsPreviousData?.() === true;
}

/** Whether a material's colour is blended over the target (three's WebGPU pipeline rule). */
export function blendsOver(m: Pick<THREE.Material, 'blending' | 'transparent'>): boolean {
  return m.blending !== THREE.NoBlending && (m.blending !== THREE.NormalBlending || m.transparent);
}

/**
 * The value a blended draw writes into the motion target so its blend leaves
 * the target as it was: 0 for every blend three makes (normal, additive,
 * subtractive and multiply weigh the source by its alpha or add it), 1 for a
 * custom blend that multiplies the target by the source colour (a stain).
 */
export function keepValueOf(m: Pick<THREE.Material, 'blending' | 'blendDst'>): 0 | 1 {
  return m.blending === THREE.CustomBlending && m.blendDst === THREE.SrcColorFactor ? 1 : 0;
}

/** The motion target's value for the draw being built: its motion (NDC, this frame minus last) and its mark as a picture or a character (alpha 1), or the value its blend keeps the target with. */
class MotionVectorNode extends (THREE.Node as unknown as new (type?: string) => { [k: string]: unknown }) {
  static get type(): string {
    return 'MotionVectorNode';
  }

  constructor() {
    super('vec4');
  }

  setup(builder: N): N {
    const m = builder.material as THREE.Material | null;
    if (m !== null && blendsOver(m)) return vec4(keepValueOf(m));
    const moved = (m?.userData[OWN_MOTION_KEY] as N | undefined) ?? (isHeldDraw(m) ? heldMotion : objectMotion);
    const fresh = m?.userData[OWN_FRESHNESS_KEY] as N | undefined;
    const mark = fresh !== undefined ? pictureMark(fresh, moved.x, moved.y) : drawsCharacter(builder.object as THREE.Object3D | null | undefined) ? CHARACTER : 0;
    return vec4(moved, mark, 1);
  }
}

/** The scene pass's MRT entry for motion vectors. */
export function motionVectorOutput(): N {
  return TSL.nodeObject(new MotionVectorNode());
}

let installed = false;

/** Whether a picture of this page is, or was, drawn with motion vectors: what keeps the last places of things asks it first. */
export const motionVectorsInstalled = (): boolean => installed;

/** The draws whose last refresh was full, by the frame it was in: they get one more (see {@link motionRefresh}). */
const refreshedIn = new WeakMap<object, number>();

/**
 * A draw's refresh under a target holding motion vectors. three refreshes
 * every draw fully on every frame there (`NodeMaterialObserver.needsVelocity`):
 * all its object-group uniforms, bindings and attributes, which cost the
 * village's main thread ~1.7 ms a frame for draws that never move. What a full
 * refresh does for motion is roll the last frame's data over (the object's last
 * matrix here, three's previous instance and batch matrices after the draw), and
 * that data is only out of date for the one frame after it last changed. So a
 * draw gets three's refresh as if no motion were drawn (full when its object,
 * instances, geometry or material changed), plus one more full refresh on the
 * frame after a full one: then the last frame's data equals this frame's again
 * and stays so until the next change.
 */
export function motionRefresh(drawn: object, ownRefresh: number, full: number): number {
  if (ownRefresh === full) {
    refreshedIn.set(drawn, frameNow);
    return full;
  }
  const at = refreshedIn.get(drawn);
  // Drawn again in the same frame, it has this frame's data already.
  if (at === undefined || at === frameNow) return ownRefresh;
  refreshedIn.delete(drawn);
  return full;
}

/** While set, three's observer is asked for a draw's refresh as if no motion were drawn. */
let askingOwnRefresh = false;

function installMotionRefresh(): void {
  type Observer = { needsRefresh(renderObject: object, frame: { renderer: unknown; renderId?: number }): number; needsVelocity(renderer: unknown): boolean };
  const proto = (THREE as unknown as { NodeMaterialObserver: { prototype: Observer } }).NodeMaterialObserver.prototype;
  const baseRefresh = proto.needsRefresh;
  const baseVelocity = proto.needsVelocity;
  const full = (THREE as unknown as { RenderObjectRefreshType: { FULL: number } }).RenderObjectRefreshType.FULL;
  let cachedRenderId = Number.NaN;
  let cachedRenderer: unknown = null;
  let cachedVelocity = false;
  proto.needsVelocity = function needsVelocityOnChange(this: Observer, renderer: unknown): boolean {
    return askingOwnRefresh ? false : baseVelocity.call(this, renderer);
  };
  proto.needsRefresh = function needsRefreshWithMotion(this: Observer, renderObject: object, frame: { renderer: unknown; renderId?: number }): number {
    const renderId = frame.renderId;
    let velocityOn: boolean;
    if (renderId !== undefined) {
      if (renderId !== cachedRenderId || frame.renderer !== cachedRenderer) {
        cachedRenderId = renderId;
        cachedRenderer = frame.renderer;
        cachedVelocity = baseVelocity.call(this, frame.renderer);
      }
      velocityOn = cachedVelocity;
    } else {
      velocityOn = baseVelocity.call(this, frame.renderer);
    }
    askingOwnRefresh = true;
    let own: number;
    try {
      own = baseRefresh.call(this, renderObject, frame);
    } finally {
      askingOwnRefresh = false;
    }
    return velocityOn ? motionRefresh(renderObject, own, full) : own;
  };
}

/**
 * three's setup of a vertex's place and its last one (`setup`), the last one morphed as well: morphed here, before
 * three moves both on, its own step passed over (it asks the build's geometry for targets).
 */
function withMorphedPlaces(builder: { geometry: THREE.BufferGeometry; readonly object: THREE.Object3D }, setup: () => void): void {
  const { geometry } = builder;
  if (!Object.values(geometry.morphAttributes).some((targets) => targets.length > 0)) return setup();
  morphReference(builder.object);
  positionPrevious.assign(positionLocal);
  builder.geometry = Object.create(geometry, { morphAttributes: { value: {} } }) as THREE.BufferGeometry;
  try {
    setup();
  } finally {
    builder.geometry = geometry;
  }
}

/**
 * Teach every node material's vertex stage its previous place under morph
 * targets and its own `positionNode` (idempotent). Only builds whose target
 * holds motion vectors change; every other build is three's own.
 */
export function installMotionVectors(): void {
  if (installed) return;
  installed = true;
  installMotionRefresh();
  const proto = THREE.NodeMaterial.prototype as unknown as { setupPosition(builder: unknown): unknown };
  const base = proto.setupPosition;
  proto.setupPosition = function setupPositionWithMotion(this: { positionNode: N; userData: Record<string, unknown> }, builder: unknown): unknown {
    if (!needsPreviousPlace(builder)) return base.call(this, builder);
    const own = this.positionNode;
    const places = (): void => withMorphedPlaces(builder as Parameters<typeof withMorphedPlaces>[0], () => void base.call(this, builder));
    if (own === null || own === undefined) {
      places();
      return positionLocal;
    }
    // Three's setup (skinning, morphs, instancing and their previous places) without the material's own stage, which
    // follows here with the vertex before it kept.
    this.positionNode = null;
    try {
      places();
    } finally {
      this.positionNode = own;
    }
    const before = positionLocal.toVar();
    positionLocal.assign(subBuild(own, 'POSITION', 'vec3'));
    if (this.userData[OWN_PREVIOUS_POSITION_KEY] !== true) positionPrevious.assign(positionPrevious.add(positionLocal.sub(before)));
    return positionLocal;
  };
}
