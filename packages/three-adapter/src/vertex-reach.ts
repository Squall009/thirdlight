/**
 * How far a draw's vertices may move past its geometry when it is drawn:
 * what occlusion culling must grow a draw's bounds by before it may say the
 * draw is hidden. A skinned or morphed mesh poses its vertices anywhere its
 * bones or targets take them; a material's position node (wind, a graph's
 * vertex offset or displacement, a billboard) moves them as its code says.
 * None of that is in the geometry's bounds.
 *
 * A material whose owner knows the most its position node moves a vertex
 * declares it here (the foliage shader's wind: from the wind's strength
 * now). Anything else that moves its vertices has no bound and is never
 * culled; terrain pages place their vertices from heights their owner's
 * bounds already hold, and are not asked.
 *
 * Kept beside the materials, not in `userData`, which a clone copies as JSON:
 * a cloned material has no declared reach and is never culled.
 */
import type * as THREE from 'three';

import { SKIN_DRAW_KEY } from './skin-draw';

/**
 * A material's reach for a draw: `mesh` the draw, `copyScale` the largest scale its copies are drawn at (1 for a
 * draw that is not a set of copies): a node that sizes its vertices by the copy's scale (an impostor's quad) moves
 * them farther on a larger copy.
 */
export type VertexReach = (mesh?: THREE.Mesh, copyScale?: number) => number;

/** `object.userData[DRAWN_WITHIN_KEY]`: the world box a draw keeps within whose geometry does not say where it is (a `Box3`, kept up to date by its owner). */
export const DRAWN_WITHIN_KEY = '__tlDrawnWithin';

const reaches = new WeakMap<THREE.Material, VertexReach>();

/**
 * Another number whenever something many reaches go by changed (the wind, what presses on the plants): who holds
 * answers and asks for them in turns asks for all of them then.
 */
export const reachNews = { count: 0 };

/** Say that `material`'s position node moves a vertex of `mesh` at most `reach(mesh, copyScale)` metres (in the world, now). */
export function declareVertexReach(material: THREE.Material, reach: VertexReach): void {
  reaches.set(material, reach);
}

/**
 * How far (world metres) `mesh`'s vertices may lie past its geometry's
 * bounds when drawn (a set of copies: past its largest copy's, `copyScale`):
 * 0 when nothing moves them; null when nothing bounds it (skinned, by itself
 * or from the palette pool: its geometry's bounds are the bind pose's;
 * morphed; or a position node with no declared reach).
 */
export function vertexReachOf(mesh: THREE.Mesh, copyScale = 1): number | null {
  if ((mesh as THREE.SkinnedMesh).isSkinnedMesh === true || mesh.userData[SKIN_DRAW_KEY] !== undefined) return null;
  const morphs = mesh.geometry?.morphAttributes;
  if (morphs !== undefined && ((morphs['position']?.length ?? 0) > 0 || (morphs['normal']?.length ?? 0) > 0)) return null;
  const mat = mesh.material;
  if (!Array.isArray(mat)) {
    const node = (mat as { positionNode?: unknown } | undefined)?.positionNode;
    if (node === null || node === undefined) return 0;
    const declared = reaches.get(mat);
    if (declared === undefined) return null;
    const r = declared(mesh, copyScale);
    return r >= 0 ? r : null;
  }
  let reach = 0;
  for (let i = 0; i < mat.length; i += 1) {
    const m = mat[i]!;
    const node = (m as { positionNode?: unknown } | undefined)?.positionNode;
    if (node === null || node === undefined) continue;
    const declared = reaches.get(m);
    if (declared === undefined) return null;
    const r = declared(mesh, copyScale);
    if (!(r >= 0)) return null;
    reach = Math.max(reach, r);
  }
  return reach;
}
