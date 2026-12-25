/**
 * World transforms over the scene hierarchy, for moves that keep
 * an entity where it is in the world.
 *
 * Folders have no transform (identity). A world-keeping move sets the new
 * local transform to `inverse(newParentWorld) * world`, decomposed back into
 * position / rotation / scale. Like any TRS editor, a parent with rotation
 * and non-uniform scale can produce shear that TRS cannot hold; the
 * decomposition then keeps the closest TRS. Results are rounded to 1e-9 so
 * float noise does not show up in the scene file.
 *
 * Column-major 4x4 matrices (the three.js convention). Pure.
 */

import { compose, decompose, IDENTITY, invert, multiply, worldMatrix, type HierarchyNode, type Mat4, type TransformComponent } from '@thirdlight/project-model';

export { compose, decompose, invert, multiply, worldMatrix, type HierarchyNode };

function isIdentity(m: Mat4): boolean {
  return m.every((v, i) => Math.abs(v - (IDENTITY[i] as number)) < 1e-12);
}

const sameMatrix = (a: Mat4, b: Mat4): boolean => a.every((v, i) => Math.abs(v - (b[i] as number)) < 1e-12);

/**
 * The local transform under `to` of what stands at `local` under `from`
 * (null: the scene root), so that it is where it was in the world, moved
 * there by `offset`. Between parents with the same world matrix (two folders)
 * only the offset changes it. Null: `to` has no inverse (a zero scale).
 */
export function localUnder(
  byId: ReadonlyMap<string, HierarchyNode>,
  local: TransformComponent,
  from: string | null,
  to: string | null,
  offset?: readonly [number, number, number],
): TransformComponent | null {
  const oldParent = worldMatrix(byId, from);
  const newParent = from === to ? oldParent : worldMatrix(byId, to);
  const same = from === to || sameMatrix(oldParent, newParent);
  if (same && offset === undefined) return local;
  const inv = invert(newParent);
  if (inv === null) return null;
  const [x, y, z] = offset ?? [0, 0, 0];
  if (same) {
    // Only moved: its rotation and scale stay exactly as they are.
    const by = [0, 1, 2].map((r) => (inv[r] as number) * x + (inv[4 + r] as number) * y + (inv[8 + r] as number) * z);
    return { ...local, position: local.position.map((v, i) => roundMetres(v + (by[i] as number))) as unknown as TransformComponent['position'] };
  }
  const world = multiply(oldParent, compose(local));
  world[12] = (world[12] as number) + x;
  world[13] = (world[13] as number) + y;
  world[14] = (world[14] as number) + z;
  return decompose(isIdentity(inv) ? world : multiply(inv, world));
}

/** A moved coordinate without the float noise of the addition (never -0). */
function roundMetres(v: number): number {
  const r = Math.round(v * 1e6) / 1e6;
  return r === 0 ? 0 : r;
}

/**
 * The local transform that keeps `id` where it is in the world under
 * `newParentId`. Returns the current local transform unchanged when both
 * parents have the same world matrix (for example moving between folders),
 * and null for a folder (no transform) or a singular new parent.
 */
export function worldKeepingLocal(
  byId: ReadonlyMap<string, HierarchyNode>,
  id: string,
  newParentId: string | null,
): TransformComponent | null {
  const e = byId.get(id);
  const local = e?.components.transform;
  return e === undefined || local === undefined ? null : localUnder(byId, local, e.parentId ?? null, newParentId);
}
