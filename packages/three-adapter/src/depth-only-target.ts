/**
 * Render targets of depth alone, for shadow maps: three gives a shadow map a colour buffer for coloured shadows,
 * which nothing here draws or reads, as large as the depth; without one a map takes less than half the memory, a
 * draw writes no colour, and a caster with no cut-out runs no pixel program.
 *
 * In 16 bits, a light's depth range being tens of metres: millimetres a step, far below any shadow bias.
 */
import * as THREE from 'three/webgpu';

/** A square target of `side` texels holding only a 16-bit depth texture named `name` (nothing compared, linear filtering: the caller's to set). */
export function depthOnlyTarget(side: number, name: string): THREE.RenderTarget {
  const depth = new THREE.DepthTexture(side, side, THREE.UnsignedShortType);
  depth.name = name;
  return new THREE.RenderTarget(side, side, { count: 0, depthBuffer: true, depthTexture: depth });
}

/** Make a depth-only target `side` texels square: three sizes one by its depth texture, which `setSize` alone leaves as it was. */
export function sizeDepthOnly(target: THREE.RenderTarget, side: number): void {
  const depth = target.depthTexture;
  if (depth !== null && (depth.image.width !== side || depth.image.height !== side)) {
    depth.image.width = side;
    depth.image.height = side;
    depth.needsUpdate = true;
  }
  target.setSize(side, side);
}
