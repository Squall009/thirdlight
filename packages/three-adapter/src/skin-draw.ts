/**
 * How a skinned batch draws from the palette pool (skin-palettes.ts): the
 * pool's nodes as each draw binds them, a bone's matrix read in the vertex
 * stage, and the same arithmetic in JS for the tests. Kept apart from the pool
 * so the instancing hook (attribute-instancing.ts) reads it without the pool's
 * allocator.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { StorageBufferAttribute } from 'three/webgpu';

import type { MorphTable } from './batch-morphs';
import type { N } from './effects-tsl';
import type { SkinPalettes } from './skin-palettes';

const TSL: N = TSLTyped;

/** Floats in one bone matrix (a `mat4`). */
export const MATRIX_FLOATS = 16;

/** The pool's nodes, for a skinned draw's program. */
export interface SkinPaletteNodes {
  /** The buffer as `vec4`s: matrix `m` of a half is elements `4m` to `4m + 3` (columns). */
  readonly palettes: N;
  /** The frame uniform: the matrices a half holds × 2 + the current half (0 or 1). */
  readonly frame: N;
}

/** The first matrix of this frame's half (`previous`: of last frame's). */
export function paletteHalf(nodes: SkinPaletteNodes, previous: boolean): N {
  const half = nodes.frame.bitAnd(1);
  const perHalf = nodes.frame.shiftRight(1);
  return (previous ? TSL.uint(1).sub(half) : half).mul(perHalf);
}

/**
 * Bone `joint` of the character at `base`, this frame's (`previous` false) or last frame's, as a `mat4` (TSL; the
 * vertex stage of a skinned instanced draw). `base` and `joint` are `uint` nodes.
 */
export function paletteMatrix(nodes: SkinPaletteNodes, base: N, joint: N, previous: boolean): N {
  const at = paletteHalf(nodes, previous).add(base).add(joint).mul(4).toVar();
  const col = (k: number): N => nodes.palettes.element(at.add(k));
  return TSL.mat4(col(0), col(1), col(2), col(3));
}

/** `mesh.userData[SKIN_DRAW_KEY]`: a skinned batch's {@link SkinDraw}, read before each of its draws. */
export const SKIN_DRAW_KEY = '__tlSkinDraw';

/**
 * What a skinned batch's draw reads besides its instances: the pool, the bind matrix its members share, and where their
 * geometry's morph targets move its vertices (null: it has none).
 */
export interface SkinDraw {
  readonly pool: SkinPalettes;
  readonly bind: THREE.Matrix4;
  readonly morphs: MorphTable | null;
}

/** Bound where a draw has no pool (never read: such a draw is not drawn from one). */
const NO_PALETTES = new StorageBufferAttribute(new Float32Array(16), 4);
const NO_BIND = new THREE.Matrix4();
const drawPalettes: N = TSL.storage(NO_PALETTES, 'vec4', 1).toReadOnly();
/** The pool's frame value, shared across the render pass (updated before rendering a pool's draws). */
const drawFrame: N = TSL.uniform(0, 'uint').setGroup(TSL.renderGroup);

/** Set the active palette pool's frame value read by skinned batch builds in the current render. */
export function setActiveSkinFrame(frameValue: number): void {
  drawFrame.value = frameValue;
}

/** The pool as a skinned batch's draw reads it (set before each draw from its {@link SkinDraw}). */
export const SKIN_DRAW_NODES: SkinPaletteNodes = { palettes: drawPalettes, frame: drawFrame };

/** The drawn batch's bind matrix (a `mat4` uniform set before each draw), binding the draw's palette buffer on update. */
export const skinDrawBind: N = TSL.uniform(new THREE.Matrix4()).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => {
  const d = object?.userData[SKIN_DRAW_KEY] as SkinDraw | undefined;
  drawPalettes.value = d?.pool.attribute ?? NO_PALETTES;
  return d?.bind ?? NO_BIND;
});

const skinVertex = new THREE.Vector4();
const term = new THREE.Vector4();
const boneMatrix = new THREE.Matrix4();

/**
 * The shader's arithmetic in JS (the proof of the port): vertex `p` of a skinned batch member skinned from the pool's
 * `floats` (the frame value `frame`, the character at `base`, the vertex's joints and weights), into `out`. As three
 * skins: the bind matrix, then each joint's matrix weighted and summed. three then applies the bind matrix inverse and
 * the mesh's world, which cancel for an attached bind: the pool's matrices are world space, so the sum is the world
 * position, and the draw applies neither.
 */
export function skinnedFromPool(floats: Float32Array, frame: number, base: number, joints: ArrayLike<number>, weights: ArrayLike<number>, bind: THREE.Matrix4, p: THREE.Vector3, previous: boolean, out: THREE.Vector3): THREE.Vector3 {
  const half = frame & 1;
  const perHalf = frame >>> 1;
  const which = previous ? 1 - half : half;
  skinVertex.set(p.x, p.y, p.z, 1).applyMatrix4(bind);
  out.set(0, 0, 0);
  for (let k = 0; k < 4; k += 1) {
    const at = (which * perHalf + base + joints[k]!) * MATRIX_FLOATS;
    boneMatrix.fromArray(floats, at);
    term.copy(skinVertex).applyMatrix4(boneMatrix).multiplyScalar(weights[k]!);
    out.x += term.x;
    out.y += term.y;
    out.z += term.z;
  }
  return out;
}

