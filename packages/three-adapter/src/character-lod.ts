/**
 * One level-of-detail switch per character over its rig and its parts.
 *
 * The render graph switches each `THREE.LOD` by its one rule (lod-switch.ts);
 * a character that wears parts gets one over all its skinned meshes, so every
 * part changes level in the frame the body does and the cull size culls them
 * together:
 *
 * - Its level count is the largest of the rig's and the worn parts'; level k
 *   holds each one's level min(k, its levels − 1) (a part of one level stays
 *   at it, drawn by a copy of its mesh at each coarser level).
 * - Switch distances come from the rig's `lod` settings (the object's own over
 *   the asset's) on the character's bind-pose radius, as a model's LOD group
 *   takes them from its LOD0 radius; without settings, a level of the
 *   character is as good as its worst member's (the levels' own errors). A
 *   cull size adds the empty last level.
 * - The rig's skinned meshes are taken out of the LOD groups its file made
 *   (a group left drawing nothing goes, its bones back in its place), so the
 *   rig is switched by this one alone; its meshes without bones keep theirs.
 */
import { lodCullSizeOf, lodScreenSizesFor, type ModelLodSettings } from '@thirdlight/project-model';
import * as THREE from 'three';

import { LOD_CULL_LEVEL_KEY, LOD_LEVEL_KEY, LOD_MODEL_SCALE_KEY } from './lod-switch';
import { addLevels, growByBind, levelErrorIn, takeMorphWeights, type PieceLevel } from './pieces';
import { isDrawable } from './render-graph';

/** The character's one switch's name. */
export const CHARACTER_LOD_NAME = 'character_LOD';

/** One drawn thing of a character; `make` gives its object for one character level. */
export interface CharacterLodMember extends PieceLevel {
  make(): THREE.Object3D;
}

/** A rig instance's skinned mesh and its level in the file's LOD group (0 of 1 outside one). */
export interface RigLodMesh extends PieceLevel {
  readonly mesh: THREE.SkinnedMesh;
}

/**
 * Take a rig instance's skinned meshes out of where its file put them (with
 * their level), and drop the LOD groups that hold nothing drawn or a bone after.
 */
export function takeRigMeshes(glbRoot: THREE.Object3D): RigLodMesh[] {
  const out: RigLodMesh[] = [];
  /** The LOD groups that held one, and the bind bounds of their finest level. */
  const touched = new Map<THREE.LOD, THREE.Box3>();
  glbRoot.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh !== true) return;
    let level = 0;
    let levels = 1;
    let error: number | null = 0;
    let child: THREE.Object3D = o;
    for (let n = o.parent; n !== null && child !== glbRoot; child = n, n = n.parent) {
      const lod = n as THREE.LOD;
      const at = lod.isLOD === true ? lod.levels.findIndex((l) => l.object === child) : -1;
      if (at < 0) continue;
      level = at;
      levels = lod.levels.filter((l) => l.object.userData[LOD_CULL_LEVEL_KEY] !== true).length;
      let finest = touched.get(lod);
      if (finest === undefined) {
        const box = new THREE.Box3();
        lod.levels[0]!.object.traverse((x) => void ((x as THREE.SkinnedMesh).isSkinnedMesh === true && growByBind(box, x as THREE.SkinnedMesh)));
        touched.set(lod, (finest = box));
      }
      error = levelErrorIn(finest, level, child.userData);
      break;
    }
    out.push({ mesh: o as THREE.SkinnedMesh, level, levels, error });
  });
  for (const m of out) m.mesh.removeFromParent();
  for (const lod of touched.keys()) {
    let draws = false;
    lod.traverse((x) => void (x !== lod && isDrawable(x) && (draws = true)));
    if (draws) continue;
    // Nothing drawn is left: what it still holds (a skeleton a whole-model group took in) goes back where the group was.
    const parent = lod.parent;
    for (const l of lod.levels) if (l.object.parent === lod) for (const c of [...l.object.children]) parent?.attach(c);
    lod.removeFromParent();
  }
  return out;
}

/** A copy of a skinned mesh on the same skeleton, geometry, material, bind and morph weights (its look kept: userData copied). */
export function copySkinned(mesh: THREE.SkinnedMesh): THREE.SkinnedMesh {
  const copy = new THREE.SkinnedMesh(mesh.geometry, mesh.material);
  copy.name = mesh.name;
  copy.castShadow = mesh.castShadow;
  copy.receiveShadow = mesh.receiveShadow;
  copy.position.copy(mesh.position);
  copy.quaternion.copy(mesh.quaternion);
  copy.scale.copy(mesh.scale);
  Object.assign(copy.userData, mesh.userData);
  copy.bind(mesh.skeleton, mesh.bindMatrix);
  takeMorphWeights(copy, mesh);
  return copy;
}

/** The character's one LOD (see the module comment): `radius` its bind-pose radius, `lod` the rig's settings. */
export function buildCharacterLod(members: readonly CharacterLodMember[], radius: number, lod: ModelLodSettings | undefined): THREE.LOD {
  const count = Math.max(1, ...members.map((m) => m.levels));
  const groups: THREE.Group[] = [];
  for (let k = 0; k < count; k += 1) {
    const g = new THREE.Group();
    g.name = `LOD${k}`;
    for (const m of members) if (Math.min(k, m.levels - 1) === m.level) g.add(m.make());
    groups.push(g);
  }
  // What each level after the first differs by, as a share of the character's size: its worst member's (null: one does not say).
  const errors = Array.from({ length: count - 1 }, (_, i): number | null => {
    const shown = members.filter((m) => Math.min(i + 1, m.levels - 1) === m.level).map((m) => m.error);
    return radius <= 0 || shown.includes(null) ? null : Math.max(...(shown as number[])) / (2 * radius);
  });
  const group = new THREE.LOD();
  group.name = CHARACTER_LOD_NAME;
  addLevels(group, groups, radius, lodScreenSizesFor(lod, count, errors), lodCullSizeOf(lod));
  // Its radius is measured in the rig instance's frame, with the file's node scales in.
  group.userData[LOD_MODEL_SCALE_KEY] = 1;
  return group;
}

/** Draw calls a mesh makes a pass (a mesh with several materials is a draw each). */
export function drawsOf(mesh: THREE.Mesh): number {
  return Array.isArray(mesh.material) ? Math.max(1, mesh.geometry.groups.length) : 1;
}

/** What a character's one LOD draws now (the level the render graph attached last; level 0 before its first switch). */
export interface CharacterDrawn {
  /** The level drawn (-1: past its cull size, nothing drawn). */
  readonly level: number;
  /** Its skeletons (each updated once a frame by three). */
  readonly skeletons: ReadonlySet<THREE.Skeleton>;
  /** Its skinned meshes drawn, and those that are parts (marked by `partKey`). */
  readonly meshes: number;
  readonly parts: number;
  /** Draw calls a pass (a mesh with several materials is a draw each). */
  readonly draws: number;
}

/** `each`: called with each skinned mesh drawn. */
export function characterDrawn(lod: THREE.LOD, partKey: string, each?: (mesh: THREE.SkinnedMesh) => void): CharacterDrawn {
  const at = lod.userData[LOD_LEVEL_KEY];
  const level = typeof at === 'number' && at >= 0 ? at : 0;
  const group = lod.levels[level]?.object;
  const skeletons = new Set<THREE.Skeleton>();
  if (group === undefined || group.userData[LOD_CULL_LEVEL_KEY] === true) return { level: -1, skeletons, meshes: 0, parts: 0, draws: 0 };
  let meshes = 0;
  let parts = 0;
  let draws = 0;
  group.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (m.isSkinnedMesh !== true) return;
    skeletons.add(m.skeleton);
    meshes += 1;
    if (typeof m.userData[partKey] === 'string') parts += 1;
    draws += drawsOf(m);
    each?.(m);
  });
  return { level, skeletons, meshes, parts, draws };
}
