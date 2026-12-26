/**
 * The draws of the objects held in the view (the runtime's `held-view.ts`).
 *
 * What is held at arm's length would be spoilt by the rules the world is
 * drawn by: it stands about where the camera's near plane cuts, it would
 * vanish in a wall the player walks up to, and a wide view stretches it. So a
 * held object is drawn by rules of its own:
 *
 * - its depth is mapped into the slice right behind the near plane
 *   ({@link HELD_DEPTH}), with a nearest distance of its own: the world, which
 *   lies behind that slice, never covers it and it never cuts into the world,
 *   while its own parts still cover each other by their distance;
 * - its places across the screen are those of its own field of view.
 *
 * Its places in the world stay what they are: it is lit, shadowed and fogged
 * where it stands. Whatever reads the picture's depth finds it right in front
 * of the camera, a little nearer than anything else can be.
 *
 * A held object wears its material's variant (`material-variant.ts`) for
 * this, so one material is drawn in the hands and on the ground.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import { cameraRelativeContext } from './camera-relative';
import type { N } from './effects-tsl';
import { HELD_DRAW, heldAcross, heldSightOf } from './held-sight';
import { MaterialVariants, renderCallOf } from './material-variant';
import { NO_FIXED_NODES_KEY } from './observer-refresh';
import { PartTextureNode, type ScenePicture } from './picture-part';

const TSL: N = TSLTyped;
const { Fn, cameraFar, cameraNear, cameraProjectionMatrix, depth, float, mix, positionView, vec4, viewZToLogarithmicDepth } = TSL;

/**
 * How a held object's depth is mapped: from `near` metres on (a hand's
 * breadth before the eye there is nothing to see) it takes the nearest `share`
 * of the depth range, which the world has for what is within a tenth of the
 * camera's near distance behind its near plane. With 24 bits of depth, parts
 * half a metre away are told apart from 0.02 mm on, 5 m away from 1.5 mm on.
 */
export const HELD_DEPTH = Object.freeze({ near: 0.01, share: 0.1 });

/** Whether each of a picture's depths `d` (one, or a gather's four: `all` makes as many of a number) is a held object's, in the range `renderer` keeps depth in for a camera that sees from `near` to `far`. */
function heldAt(d: N, all: N, near: N, far: N, renderer: N): N {
  if (renderer.reversedDepthBuffer === true) return d.greaterThan(all(1 - HELD_DEPTH.share));
  return d.lessThan(all(renderer.logarithmicDepthBuffer === true ? viewZToLogarithmicDepth(near.div(HELD_DEPTH.share - 1), near, far) : HELD_DEPTH.share));
}

/** Whether something held in the view is what `picture` has at a pixel of `depth`. */
export const isHeldDepth = (depth: N, picture: ScenePicture): N => Fn((_: unknown, builder: N) => heldAt(depth, float, picture._cameraNear, picture._cameraFar, builder.renderer))();

/** A picture's depth with nothing where something is held ({@link worldPicture}), at the places it is read at. */
class WorldDepthNode extends PartTextureNode {
  near: N = null;
  far: N = null;

  override sample(at: N): N {
    return this.world(super.sample(at));
  }

  override load(at: N): N {
    return this.world(super.sample(at).setSampler(false));
  }

  /** `read`, and as deep as nothing is where it is a held object's; four at a time where it is a gather. */
  private world(read: N): N {
    const all = this.gatherNode !== null ? vec4 : float;
    return Fn((_: unknown, builder: N) => {
      const d = all(read).toVar();
      return mix(d, all(builder.renderer.reversedDepthBuffer === true ? 0 : 1), all(heldAt(d, all, this.near, this.far, builder.renderer)));
    })();
  }

  override clone(): N {
    const node = super.clone();
    node.near = this.near;
    node.far = this.far;
    return node;
  }
}

/**
 * `picture` as if nothing were held in the view: for the stages that ask what stands around a surface (its ambient
 * occlusion, the short way to the sun, what it reflects). A held object's depth puts it right before the camera,
 * where it would darken a wall the player stands at.
 */
export function worldPicture(picture: ScenePicture): ScenePicture {
  const own: N = picture.getTextureNode('depth');
  const depth = new WorldDepthNode(own.value);
  // A picture drawn at the screen's size is read from three's own pass: it fills its textures, and draws them itself.
  depth.part = own.part ?? null;
  depth.drawnBy = own.drawnBy ?? own.passNode ?? null;
  depth.near = picture._cameraNear;
  depth.far = picture._cameraFar;
  const node: N = TSL.nodeObject(depth);
  return { getTextureNode: (name) => (name === 'depth' ? node : picture.getTextureNode(name)), getViewZNode: () => picture.getViewZNode(), _cameraNear: picture._cameraNear, _cameraFar: picture._cameraFar };
}

/** A held object's clip position: three's, by its own field of view and depth. */
function heldClip(builder: N): N {
  const clip = cameraProjectionMatrix.mul(vec4(positionView.xy.mul(heldAcross), positionView.z, 1)).toVar('tlHeldClip');
  // 0 at the nearest distance, the share at any far one (each times w, the distance).
  const into = clip.w.sub(HELD_DEPTH.near).mul(HELD_DEPTH.share);
  const { renderer } = builder;
  if (renderer.reversedDepthBuffer === true) return vec4(clip.xy, clip.w.sub(into), clip.w);
  return vec4(clip.xy, renderer.coordinateSystem === THREE.WebGLCoordinateSystem ? into.mul(2).sub(clip.w) : into, clip.w);
}

/** The view depth (negative) whose place in a logarithmic depth range a held object at `positionView` takes: the one the world's mapping above has there. */
const heldViewZ = (): N => cameraNear.div(positionView.z.reciprocal().mul(HELD_DEPTH.near).add(1).mul(HELD_DEPTH.share).oneMinus()).negate();

const setupDepth = (THREE.NodeMaterial.prototype as unknown as { setupDepth(builder: N): void }).setupDepth;

/** What the variant of a held draw has of its own (short functions: three keys a program by their text). */
const MARKS = {
  [HELD_DRAW]: true,
  // Its uniform is refreshed for each object, whatever rule its material is refreshed by.
  [NO_FIXED_NODES_KEY]: true,
  _tlHeldAcross: heldAcross,
  setupModelViewProjection: (builder: N): N => heldClip(builder),
  setupDepth(this: THREE.NodeMaterial, builder: N): void {
    heldDepth(this, builder);
  },
};

function heldDepth(material: THREE.NodeMaterial, builder: N): void {
  if (builder.renderer.logarithmicDepthBuffer === true) depth.assign(viewZToLogarithmicDepth(heldViewZ(), cameraNear, cameraFar)).toStack();
  else setupDepth.call(material, builder);
}

const variants = new MaterialVariants();

/** The variant of `material` a held object is drawn with, its values copied for render call `call` (-1: now). */
export function heldVariant(material: THREE.Material, call = -1): THREE.Material {
  const kept = variants.find(material, 0, null, call);
  if (kept !== null) return kept;
  // Exact by the eye however far from the world's origin, unless its material places itself already.
  const contextNode = (material as { contextNode?: unknown }).contextNode ?? cameraRelativeContext;
  return variants.make(material, 0, null, { ...MARKS, contextNode }, '|tlHeld', call);
}

type RenderObjectFn = (this: unknown, object: THREE.Object3D, scene: THREE.Scene, camera: THREE.Camera, geometry: THREE.BufferGeometry, material: THREE.Material, group?: unknown, lightsNode?: unknown, clippingContext?: unknown, passId?: unknown) => void;

/** Draw what is held in a view with its held variant, in that view alone. */
export function installHeldDraws(renderer: { renderObject: RenderObjectFn }): void {
  const base = renderer.renderObject;
  // Named arguments, not a rest array: this runs for every draw.
  renderer.renderObject = function renderObjectHeld(this: unknown, object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId) {
    const held = heldSightOf(object)?.camera === camera && scene.overrideMaterial === null;
    base.call(this, object, scene, camera, geometry, held ? heldVariant(material, renderCallOf(this)) : material, group, lightsNode, clippingContext, passId);
  };
}
