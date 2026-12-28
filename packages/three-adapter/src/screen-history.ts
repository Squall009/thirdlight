/**
 * A screen-space result of the last frame that this frame's lit materials
 * read: ambient occlusion (`post-ao.ts`) and contact shadows
 * (`post-contact-shadows.ts`) are known only once the scene pass drew its
 * depth, so each is kept as a history and read on the next frame.
 *
 * - **Where it is kept: a light of the scene.** A light changes only the
 *   lights' program key, once, and costs nothing per object; three's own
 *   route (`builtinAOContext` on the scene pass) marks every material as
 *   holding nodes, so every object's uniforms were written again each frame
 *   (the village class: +0.5 ms on WebGL 2). With the light out of the
 *   scene no lit pixel samples its history.
 * - **How a pixel reads it: reprojected.** A pixel finds where its surface
 *   was on the last frame's screen (the last camera's matrices) and takes
 *   the value stored there if the depth there matches (else the result's
 *   neutral value, 1: a surface just uncovered gets none for a frame). The
 *   alternative, a depth prepass before the scene pass, draws every object
 *   twice: on a CPU-bound integrated-GPU game the draw calls are what the
 *   frame is short of. A moving object's own result lags a frame behind it.
 *
 * Transparent materials take none (three's rule: they write no depth the
 * result was computed from); a mesh decal takes the surface's under it.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import { drawnTexture } from './drawn-texture';
import type { N } from './effects-tsl';
import { isHeldDraw } from './held-sight';
import { decalDrawOf } from './mesh-decals';
import { drawInPart, partTexture, PicturePart, type ScenePicture, type TargetRoom } from './picture-part';
import { inRehearsal } from './stack-rehearsal';

const TSL: N = TSLTyped;
const { abs, float, Fn, int, logarithmicDepthToViewZ, positionView, renderGroup, select, uniform, vec2, vec4 } = TSL;

/**
 * How far a pixel's depth (a share of it, plus a few centimetres) may be
 * from the depth its result was computed at on the last frame and still
 * take it: wide enough for a half-resolution sample on a slanted floor,
 * narrow enough that an object in front of a wall never takes the wall's.
 */
export const HISTORY_DEPTH_TOLERANCE = 0.06;
/** Metres of depth difference always taken (near the camera the tolerance's share is too thin to hold a still sample). */
export const HISTORY_DEPTH_SLACK_M = 0.05;

/** What the frames of one picture leave for its next. */
interface KeptHistory {
  readonly target: THREE.RenderTarget;
  /** The view depth a light's own passes read back (null: it has none). */
  readonly depth: THREE.RenderTarget | null;
  /** The size of the texture, and the picture the last frame drew into it. */
  readonly room: TargetRoom;
  readonly drawn: TargetRoom;
  /** How many times the texture was made: a new one holds no frame. */
  made: number;
}

/**
 * The history's light. Its uniforms are per render: the stack drawing the
 * scene sets them before its scene pass and turns them off after, so any
 * other draw of the scene (a capture, a stack without the result) takes none.
 *
 * Several pictures of the scene (a split screen's) are lit by the one light,
 * so by the same programs. Each has a history of its own, which the light
 * reads while that picture is drawn ({@link ScreenHistoryLight.of}): what
 * three keeps bound for an object it keeps for each camera
 * (`renderer-seats.ts`), so no draw is bound anew for it.
 */
export class ScreenHistoryLight extends THREE.Light {
  /** From this frame's view space to the last frame's view and clip space (the pixel's view position is at hand in every lit material). */
  readonly toLastView: N = uniform(new THREE.Matrix4()).setGroup(renderGroup);
  readonly toLastClip: N = uniform(new THREE.Matrix4()).setGroup(renderGroup);
  /** 1 while a stack with the result draws the scene and the history holds a frame. */
  readonly active: N = uniform(0).setGroup(renderGroup);
  /**
   * The history: the result (x) and view depth (y) of the last frame, and
   * (z) another history's result it carries (`ContactShadowsLight.carrier`:
   * one texture read by both, so a lit program binds one texture for them,
   * not two: `texture-units.ts`). With more than one layer that row is
   * layer 0 and the other layers are the light's own (the reflections'
   * colour). One
   * target for a picture's life, which every stack of it draws into: a texture node
   * whose texture is swapped for another after the lit programs bound it kept
   * reading the first one's destroyed GPU texture on WebGPU; a target's
   * resize is followed by three.
   *
   * Its texture is made at the size the stack's largest scale needs and each
   * frame's picture drawn into part of it (`picture-part.ts`): a step of
   * dynamic resolution binds nothing again in the lit draws, and the frame
   * after it still finds the last one's picture, whatever size that had.
   */
  get historyTarget(): THREE.RenderTarget {
    return this.at.target;
  }
  /** Read without three's texture transform (it would cost every lit draw a uniform and a matrix update). */
  readonly history: N;
  /** Where in the history's texture the last frame's picture is (`ready`). */
  readonly part = new PicturePart(true);
  /** The history of each picture, by its camera; the one read now. */
  private readonly kept = new Map<THREE.Camera, KeptHistory>();
  private at: KeptHistory;
  /**
   * The texture's size, as a shadow map's: a new size is a new
   * GPU texture, and three refreshes the bindings of objects whose materials
   * hold no nodes only when a light's shadow map size changes (lit programs
   * would keep the destroyed texture). No shadow is drawn: the light's node
   * is not an analytic light's.
   */
  readonly shadow = { mapSize: new THREE.Vector2(1, 1) } as unknown as THREE.LightShadow;

  /**
   * `historyLayers`: the history target's layers (the row, then the light's own).
   * `host`: a light whose target keeps this one's row (its layer 0, drawn by
   * this light's stage at the same share), so a lit program reading both
   * binds one texture; this light's own target then stays unused.
   */
  constructor(
    name: string,
    readonly historyLayers = 1,
    readonly host: ScreenHistoryLight | null = null,
  ) {
    super(0xffffff, 1);
    this.castShadow = true;
    this.name = name;
    this.matrixAutoUpdate = false;
    this.matrixWorldAutoUpdate = false;
    this.at = this.make();
    this.history = partTexture(this.at.target.texture, this.part);
  }

  /** How many times the history's texture was made: a new one holds no frame. */
  get made(): number {
    return this.at.made;
  }

  /** From here on it reads and keeps the history of the picture seen through `camera`. */
  of(camera: THREE.Camera): void {
    this.host?.of(camera);
    let kept = this.kept.get(camera);
    // (The first picture's is the one it was made with.)
    if (kept === undefined) this.kept.set(camera, (kept = this.kept.size === 0 ? this.at : this.make()));
    if (kept === this.at) return;
    this.at = kept;
    this.shadow.mapSize.set(kept.room.width, kept.room.height);
    this.read(kept);
  }

  /** The picture seen through `camera` is drawn no more. */
  forget(camera: THREE.Camera): void {
    const kept = this.kept.get(camera);
    if (kept === undefined || this.kept.size === 1) return;
    this.kept.delete(camera);
    if (kept === this.at) this.of(this.kept.keys().next().value!);
    this.free(kept);
  }

  /** Whether it keeps the view depth beside its history ({@link KeptHistory.depth}). */
  protected get keepsDepth(): boolean {
    return false;
  }

  protected get depthTarget(): THREE.RenderTarget | null {
    return this.at.depth;
  }

  /** The nodes that read a history read this one. */
  protected read(kept: { readonly target: THREE.RenderTarget; readonly depth: THREE.RenderTarget | null }): void {
    this.history.value = kept.target.texture;
  }

  private make(): KeptHistory {
    const room: TargetRoom = { width: 0, height: 0 };
    const target = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, depth: this.historyLayers });
    drawInPart(target, room);
    return { target, depth: this.keepsDepth ? new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false }) : null, room, drawn: { width: 1, height: 1 }, made: 0 };
  }

  private free(kept: KeptHistory): void {
    kept.target.dispose();
    kept.depth?.dispose();
  }

  /**
   * Before a frame: the history's texture at `room`'s size, made again when that changed, and read where the last frame
   * drew its picture.
   */
  ready(renderer: THREE.WebGPURenderer, room: Readonly<TargetRoom>): void {
    const { width, height } = room;
    const { at } = this;
    if (at.room.width !== width || at.room.height !== height) {
      at.room.width = width;
      at.room.height = height;
      this.historyTarget.setSize(width, height);
      this.shadow.mapSize.set(width, height);
      // Made as a render target now: a texture first made for sampling (the lit programs bind it before the
      // history pass first draws) is made again as an attachment, and the programs keep the destroyed one.
      renderer.initRenderTarget(this.historyTarget);
      at.made += 1;
    }
    this.part.set(at.drawn.width, at.drawn.height, at.room);
  }

  /** After a frame: the picture it drew is the one the next reads. */
  keep(): void {
    this.at.drawn.width = this.historyTarget.width;
    this.at.drawn.height = this.historyTarget.height;
  }

  override dispose(): void {
    for (const kept of new Set([this.at, ...this.kept.values()])) this.free(kept);
    this.kept.clear();
    super.dispose();
  }
}

/**
 * `material.userData[NO_SCREEN_HISTORY_KEY] = true`: an opaque material that takes no screen history (one surface drawn
 * in part opaque and in part blended, which must be lit alike: a voxel world's far water).
 */
export const NO_SCREEN_HISTORY_KEY = '__tlNoScreenHistory';

/**
 * Whether a build takes a screen history (opaque materials and mesh decals). What is held in the view takes none: its
 * depth is not its distance (held-draws.ts), so what the screen says is around it is not.
 */
export function takesScreenHistory(builder: N): boolean {
  if (builder.material?.userData?.[NO_SCREEN_HISTORY_KEY] === true || isHeldDraw(builder.material)) return false;
  return !(builder.material?.transparent === true && decalDrawOf(builder.material) === null);
}

/** The light whose target keeps `l`'s row. */
export function rowHostOf(l: ScreenHistoryLight): ScreenHistoryLight {
  return l.host !== null ? rowHostOf(l.host) : l;
}

/** `l`'s history row (result, view depth, carried result) at `at`: its host's layer 0, or its own target. */
export function historyRow(l: ScreenHistoryLight, at: N): N {
  const h = rowHostOf(l);
  return h.historyLayers > 1 ? h.history.sample(at).depth(int(0)) : h.history.sample(at);
}

/** The light's last-frame result where this pixel's surface was (1 where none holds); `channel` z: the result it carries. */
export function screenHistoryAt(l: ScreenHistoryLight, channel: 'x' | 'z' = 'x'): N {
  return Fn(() => {
    const p = vec4(positionView, 1);
    const view = l.toLastView.mul(p).xyz.toVar();
    const clip = l.toLastClip.mul(p).toVar();
    const at = clip.xy.div(clip.w).mul(vec2(0.5, -0.5)).add(0.5).toVar();
    const h = historyRow(l, at).toVar();
    const onScreen = at.x.greaterThanEqual(0).and(at.x.lessThanEqual(1)).and(at.y.greaterThanEqual(0)).and(at.y.lessThanEqual(1));
    const same = abs(h.y.sub(view.z)).lessThan(abs(view.z).mul(HISTORY_DEPTH_TOLERANCE).add(HISTORY_DEPTH_SLACK_M));
    return select(onScreen.and(same).and(l.active.greaterThan(0.5)), h[channel], float(1));
  })();
}

/** The scene pass's view depth at each of its pixels (a logarithmic depth buffer's turned back). */
export function scenePassViewZ(scenePass: ScenePicture): N {
  const depth: N = scenePass.getTextureNode('depth');
  return Fn((_: unknown, builder: N) => (builder.renderer.logarithmicDepthBuffer === true ? logarithmicDepthToViewZ(depth, scenePass._cameraNear, scenePass._cameraFar) : scenePass.getViewZNode()))();
}

export interface ScreenHistoryStage {
  /** The node that draws this frame's result into the history (built into the pipeline's output). */
  readonly passes: N;
  readonly target: THREE.RenderTarget;
  /** The history's share of the screen's resolution. */
  setShare(share: number): void;
  /**
   * Before a frame is drawn with `camera` (the one the stage was built for): the light reads the last frame's history, seen from the last frame's camera.
   * `wanted` false: this frame's result would be neutral everywhere, so it is not drawn and the next frame reads none.
   */
  beforeFrame(camera: THREE.Camera, wanted?: boolean): void;
  /** After a frame is drawn with `camera`: its result is the next frame's history. */
  afterFrame(camera: THREE.Camera): void;
  dispose(): void;
}

/**
 * `value` (and the pixel's `viewZ`, and `carried`: another result at the
 * same share, read as channel z), each frame after the scene pass, at
 * `share` of the screen's resolution, into `light`'s history. `room`: the
 * size its texture is made at (null: the picture's own, made again when it
 * changes). It is the history of the picture the light reads as it is built.
 */
export function buildScreenHistory(renderer: THREE.WebGPURenderer, light: ScreenHistoryLight, value: N, viewZ: N, share: number, carried: N | null = null, room: Readonly<TargetRoom> | null = null): ScreenHistoryStage {
  const history: N = drawnTexture(vec4(value, viewZ, carried ?? float(0), 1), { type: THREE.HalfFloatType, resolutionScale: share });
  // It draws into the light's target (see `ScreenHistoryLight.historyTarget`), its host's when it has one (layer 0:
  // three draws a layered target's first layer when none is named).
  const owner = rowHostOf(light);
  const target = owner.historyTarget;
  const own = history.renderTarget as THREE.RenderTarget;
  history.renderTarget = target;
  history.value = target.texture;
  own.dispose();
  const lastView = new THREE.Matrix4();
  const lastViewProjection = new THREE.Matrix4();
  const size = new THREE.Vector2();
  const picture: TargetRoom = { width: 1, height: 1 };
  let drawn = false;
  let made = -1;
  let drawing = true;
  return {
    passes: history,
    target,
    setShare(next) {
      share = next;
      history.setResolutionScale(share);
    },
    beforeFrame(cam, wanted = true) {
      light.of(cam);
      // A rehearsed stack makes the program it draws with once it is wanted.
      history.autoUpdate = drawing = wanted || inRehearsal();
      if (room === null) {
        renderer.getDrawingBufferSize(size);
        picture.width = Math.max(1, Math.floor(size.x * share));
        picture.height = Math.max(1, Math.floor(size.y * share));
      }
      owner.ready(renderer, room ?? picture);
      // Made again (here or by its host's stage): nothing of it is a frame of this result yet.
      if (made !== owner.made) {
        made = owner.made;
        light.shadow.mapSize.copy(owner.shadow.mapSize);
        drawn = false;
      }
      light.toLastView.value.multiplyMatrices(lastView, cam.matrixWorld);
      light.toLastClip.value.multiplyMatrices(lastViewProjection, cam.matrixWorld);
      light.active.value = drawn ? 1 : 0;
    },
    afterFrame(cam) {
      light.active.value = 0;
      owner.keep();
      lastView.copy(cam.matrixWorldInverse);
      lastViewProjection.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      drawn = drawing;
    },
    dispose() {
      light.active.value = 0;
      // The light keeps its target and texture (the next stack draws into them): the node disposes its own.
      history.renderTarget = own;
      history.value = own.texture;
      history.dispose();
    },
  };
}
