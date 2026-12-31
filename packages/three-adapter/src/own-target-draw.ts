/**
 * The one way a draw into a render target of its own is made: the renderer's target (with its cube face or array
 * layer and mip level) and its outputs (MRT) are put aside for the draw and put back after it.
 *
 * Why the outputs too: three builds a material's fragment outputs from the renderer's MRT, keeping only the outputs
 * whose names the current target's textures carry. A scene pass sets its outputs (`output`, `velocity`) on the
 * renderer while it draws, and a precompile holds them across an async compile between frames; a draw into a
 * target of its own made meanwhile finds no texture of those names, builds a program with an empty output struct,
 * fails, and the render context's command buffer is dropped. The draw is given the outputs that match its own
 * target (none: its one colour texture; or its own MRT), and whatever was set before is set again after, so a held
 * compile or a pass in progress goes on as it was.
 *
 * Synchronous: everything `draw` encodes is encoded before the renderer's state is put back. A read-back is
 * awaited after this returns.
 */
import type * as THREE from 'three/webgpu';
import { Color } from 'three';

/** What the helper reads and sets on the renderer (three's WebGPURenderer; tests give a recording stand-in). */
export interface OwnTargetRenderer {
  getRenderTarget(): THREE.RenderTarget | null;
  setRenderTarget(target: THREE.RenderTarget | null, face?: number, level?: number): void;
  getActiveCubeFace?(): number;
  getActiveMipmapLevel?(): number;
  getMRT?(): unknown;
  setMRT?(mrt: unknown): void;
}

export interface OwnTargetOptions {
  /** The cube face or array layer drawn into (default 0). */
  readonly face?: number;
  /** The mip level drawn into (default 0). */
  readonly level?: number;
  /** The draw's own outputs, named as `target`'s textures (default none: the target's one colour texture). */
  readonly mrt?: unknown;
}

/** Draw into `target` with the renderer's target and outputs put aside, and put back after (also when `draw` throws). */
export function drawIntoOwnTarget<T>(renderer: OwnTargetRenderer, target: THREE.RenderTarget | null, draw: () => T, options: OwnTargetOptions = {}): T {
  const target0 = renderer.getRenderTarget();
  const face0 = renderer.getActiveCubeFace?.() ?? 0;
  const level0 = renderer.getActiveMipmapLevel?.() ?? 0;
  const mrt0 = renderer.getMRT?.() ?? null;
  renderer.setRenderTarget(target, options.face ?? 0, options.level ?? 0);
  renderer.setMRT?.(options.mrt ?? null);
  try {
    return draw();
  } finally {
    renderer.setRenderTarget(target0, face0, level0);
    renderer.setMRT?.(mrt0);
  }
}

/** `object.userData[OWN_PASS_KEY]`: the pass of its own ({@link OwnPass}) `object` draws from its `onBeforeRender`. */
export const OWN_PASS_KEY = '__tlOwnPass';

/**
 * A pass an object of the frame draws into a target of its own right before it is drawn itself, and reads. Its draws
 * are of another scene and another target than the frame's, and their programs with them: whoever builds the object's
 * program ahead builds theirs too, for that scene and target, so that the object never waits for them in a frame.
 */
export interface OwnPass {
  readonly scene: THREE.Scene;
  readonly target: THREE.RenderTarget;
  /** Its draws, one a program, as the next frame of `frame` (the scene the object is in) will draw them. */
  draws(frame: THREE.Object3D): readonly THREE.Object3D[];
}

/** The pass of its own `object` draws (null: none). */
export function ownPassOf(object: THREE.Object3D): OwnPass | null {
  return (object.userData[OWN_PASS_KEY] as OwnPass | undefined) ?? null;
}

/** What a frame sets on the renderer beside its target and outputs, and three puts back only when nothing throws. */
interface FrameRenderer extends OwnTargetRenderer {
  toneMapping?: unknown;
  outputColorSpace?: unknown;
  contextNode?: unknown;
  /** How a pass draws its objects (a shadow pass has its own way). */
  getRenderObjectFunction?(): unknown;
  setRenderObjectFunction?(fn: unknown): void;
  getClearColor?(into: THREE.Color): THREE.Color;
  getClearAlpha?(): number;
  setClearColor?(color: THREE.Color, alpha: number): void;
}

/** What a shadow pass sets on the scene it draws: every object in its one black material, no background, its own name. */
type FrameScene = Pick<THREE.Scene, 'name' | 'background' | 'overrideMaterial'> & { backgroundNode?: unknown };

const clear0 = new Color();

/**
 * Run a frame's `draw` of `scene`; when it throws, the renderer and the scene are put back as they were before it.
 * Three's passes put back what they set after their render and not when it throws: every later frame would draw its
 * picture into the scene pass's target, without tone mapping, or everything in a shadow pass's black, and one bad draw
 * would end the game's picture for good.
 */
export function putBackOnThrow<T>(renderer: FrameRenderer, scene: FrameScene, draw: () => T): T {
  const target0 = renderer.getRenderTarget();
  const face0 = renderer.getActiveCubeFace?.() ?? 0;
  const level0 = renderer.getActiveMipmapLevel?.() ?? 0;
  const mrt0 = renderer.getMRT?.() ?? null;
  const drawn0 = renderer.getRenderObjectFunction?.() ?? null;
  renderer.getClearColor?.(clear0);
  const alpha0 = renderer.getClearAlpha?.() ?? 1;
  const { toneMapping, outputColorSpace, contextNode } = renderer;
  const { name, background, backgroundNode, overrideMaterial } = scene;
  try {
    return draw();
  } catch (e) {
    renderer.setRenderTarget(target0, face0, level0);
    renderer.setMRT?.(mrt0);
    renderer.setRenderObjectFunction?.(drawn0);
    renderer.setClearColor?.(clear0, alpha0);
    Object.assign(renderer, { toneMapping, outputColorSpace, contextNode });
    Object.assign(scene, { name, background, overrideMaterial, ...(backgroundNode !== undefined ? { backgroundNode } : {}) });
    throw e;
  }
}

/**
 * Run `draw` with the renderer's outputs (MRT) put aside and back, its target left to `draw`: for three's own helpers
 * that set their targets themselves and keep whatever outputs are set (the PMREM generator's cube camera and blur).
 * They put the target back only when nothing throws, so it is put back here when something does.
 */
export function withOutputsAside<T>(renderer: OwnTargetRenderer, draw: () => T): T {
  const target0 = renderer.getRenderTarget();
  const face0 = renderer.getActiveCubeFace?.() ?? 0;
  const level0 = renderer.getActiveMipmapLevel?.() ?? 0;
  const mrt0 = renderer.getMRT?.() ?? null;
  renderer.setMRT?.(null);
  try {
    return draw();
  } catch (e) {
    renderer.setRenderTarget(target0, face0, level0);
    throw e;
  } finally {
    renderer.setMRT?.(mrt0);
  }
}

/** What the environment asks of three's PMREM generator. */
export interface PmremLike {
  fromScene(scene: THREE.Scene, sigma?: number, near?: number, far?: number, options?: { renderTarget?: unknown; size?: number }): { texture: THREE.Texture; dispose(): void };
  fromEquirectangular(texture: THREE.Texture, target?: unknown): { texture: THREE.Texture; dispose(): void };
  fromCubemap(texture: THREE.CubeTexture, target?: unknown): { texture: THREE.Texture; dispose(): void };
  dispose(): void;
}
