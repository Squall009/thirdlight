/**
 * One bone palette per character, and parts bound to it.
 *
 * three's `SkeletonUtils.clone` gives every skinned mesh of a model copy its
 * own `Skeleton`, so a character of several meshes computes several palettes
 * of the same bones. A model with the shared skeleton (its `skeleton:
 * 'shared'`, or any model that wears parts) instead gets one `Skeleton` in
 * the rig's palette order, and its meshes are bound to it:
 *
 * - The palette is the union of the rig's skins, skin by skin in the file's
 *   skin order, then joint order. A bone that two skins bind with different
 *   inverse binds gets two entries (each skin's meshes keep the bind they were
 *   authored with). A mesh whose joints are not the palette's in order draws
 *   from a copy of its geometry whose joint indices are moved into palette
 *   order (made once per geometry and palette, freed with the geometry).
 * - A file with bones and no skinned mesh (a skeleton asset) has no
 *   `Skeleton` from three: its palette comes from the file's skins as read at
 *   load (`readModelSkins`: the skin's joints, or every node at rest).
 * - A part (a model asset made for this rig) is prepared once per (part,
 *   rig): its joints found by name in the palette, its joint indices moved
 *   into palette order, and one common transform C solved so that every
 *   joint's inverse bind is the rig's times C; C goes into the part mesh's
 *   `bindMatrix`, so a part exported with its whole bind moved, turned or
 *   scaled still fits. No single C within {@link PART_BIND_TOLERANCE}:
 *   `part_bind_mismatch`, naming the worst bone. A bone the rig lacks:
 *   `part_bones_missing`. A part's own bones are never cloned; a worn part is
 *   one `SkinnedMesh` per primitive sharing the prepared geometry and material.
 */
import { PART_BONES_LISTED, type ModelSkinBones } from '@thirdlight/project-model';
import * as THREE from 'three';

import { lodLevel, pieceBaseName } from './pieces';

/** `mesh.userData[SKIN_INDEX_KEY]`: the file's skin a skinned mesh is bound by (the loader marks it). */
export const SKIN_INDEX_KEY = '__tlSkin';

/**
 * How far a part's inverse bind may be from the rig's times the common
 * transform: the largest element difference over the larger of 1 and the
 * part matrix's largest element. Float32 binds exported by different tools
 * agree to about 1e-6; a joint placed elsewhere differs by centimetres.
 */
export const PART_BIND_TOLERANCE = 1e-3;

/** A rig's bone palette: per entry its bone, its inverse bind and its bone's name. */
export interface RigPalette {
  readonly bones: readonly THREE.Object3D[];
  readonly inverses: readonly THREE.Matrix4[];
  readonly names: readonly string[];
  /** Palette entries by bone name (a bone bound two ways has two). */
  readonly byName: ReadonlyMap<string, readonly number[]>;
}

/** A character's one skeleton and the palette it was built from. */
export interface RigSkeleton {
  readonly skeleton: THREE.Skeleton;
  readonly palette: RigPalette;
}

const rigSkeletons = new WeakMap<THREE.Object3D, RigSkeleton>();

/** The shared skeleton of a model instance's file hierarchy (null: it draws a skeleton copy per mesh). */
export function rigSkeletonOf(glbRoot: THREE.Object3D): RigSkeleton | null {
  return rigSkeletons.get(glbRoot) ?? null;
}

/** The largest element difference of two matrices, over the larger of 1 and `b`'s largest element. */
function bindError(a: THREE.Matrix4, b: THREE.Matrix4): number {
  let diff = 0;
  let size = 1;
  for (let i = 0; i < 16; i += 1) {
    diff = Math.max(diff, Math.abs(a.elements[i]! - b.elements[i]!));
    size = Math.max(size, Math.abs(b.elements[i]!));
  }
  return diff / size;
}

class PaletteBuilder {
  readonly bones: THREE.Object3D[] = [];
  readonly inverses: THREE.Matrix4[] = [];
  readonly names: string[] = [];
  readonly byName = new Map<string, number[]>();

  /** The entry of `bone` bound by `inverse` (added when no entry binds it so). */
  entry(bone: THREE.Object3D, inverse: THREE.Matrix4): number {
    const list = this.byName.get(bone.name) ?? [];
    for (const e of list) if (this.bones[e] === bone && bindError(this.inverses[e]!, inverse) <= PART_BIND_TOLERANCE) return e;
    const at = this.bones.length;
    this.bones.push(bone);
    this.inverses.push(inverse.clone());
    this.names.push(bone.name);
    list.push(at);
    this.byName.set(bone.name, list);
    return at;
  }

  done(): RigPalette {
    return { bones: this.bones, inverses: this.inverses, names: this.names, byName: this.byName };
  }
}

/** Remapped copies of a geometry by joint map (freed when the geometry is). */
const remapped = new WeakMap<THREE.BufferGeometry, Map<string, THREE.BufferGeometry>>();

/** The geometry with its joint indices moved by `map` (the geometry itself when `map` moves nothing). */
function remapJoints(geometry: THREE.BufferGeometry, map: readonly number[]): THREE.BufferGeometry {
  if (map.every((p, j) => p === j)) return geometry;
  const key = map.join(',');
  let byMap = remapped.get(geometry);
  const hit = byMap?.get(key);
  if (hit !== undefined) return hit;
  const source = geometry.getAttribute('skinIndex');
  const copy = new THREE.BufferGeometry();
  copy.name = geometry.name;
  copy.setIndex(geometry.getIndex());
  for (const [name, attr] of Object.entries(geometry.attributes)) copy.setAttribute(name, attr);
  Object.assign(copy.morphAttributes, geometry.morphAttributes);
  copy.morphTargetsRelative = geometry.morphTargetsRelative;
  for (const g of geometry.groups) copy.addGroup(g.start, g.count, g.materialIndex);
  copy.drawRange = { ...geometry.drawRange };
  if (geometry.boundingBox !== null) copy.boundingBox = geometry.boundingBox.clone();
  if (geometry.boundingSphere !== null) copy.boundingSphere = geometry.boundingSphere.clone();
  if (source !== undefined) {
    const out = new Uint16Array(source.count * 4);
    for (let v = 0; v < source.count; v += 1) for (let c = 0; c < 4; c += 1) out[v * 4 + c] = map[source.getComponent(v, c)] ?? 0;
    copy.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(out, 4));
  }
  if (byMap === undefined) {
    const made = new Map<string, THREE.BufferGeometry>();
    byMap = made;
    remapped.set(geometry, made);
    geometry.addEventListener('dispose', () => {
      for (const g of made.values()) g.dispose();
      made.clear();
    });
  }
  byMap.set(key, copy);
  return copy;
}

/** The skinned meshes under `root`, in the file's skin order (then the hierarchy's order). */
function skinnedMeshesOf(root: THREE.Object3D): THREE.SkinnedMesh[] {
  const out: THREE.SkinnedMesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh === true) out.push(o as THREE.SkinnedMesh);
  });
  const skinOf = (m: THREE.SkinnedMesh): number => {
    const s = m.userData[SKIN_INDEX_KEY] as unknown;
    return typeof s === 'number' ? s : 0;
  };
  return out.map((m, i) => ({ m, i })).sort((a, b) => skinOf(a.m) - skinOf(b.m) || a.i - b.i).map((x) => x.m);
}

/**
 * Put every skinned mesh of a model instance's file hierarchy on one
 * skeleton (see the module comment); `fileSkins` are the file's skins as
 * read at load, used when it has no skinned mesh. Null when it has no bones
 * at all. Done once per instance; asked again, it returns the one made.
 */
export function shareRigSkeleton(glbRoot: THREE.Object3D, fileSkins?: readonly ModelSkinBones[] | null): RigSkeleton | null {
  const known = rigSkeletons.get(glbRoot);
  if (known !== undefined) return known;
  const meshes = skinnedMeshesOf(glbRoot);
  const palette = new PaletteBuilder();
  if (meshes.length > 0) {
    const maps = meshes.map((mesh) => mesh.skeleton.bones.map((bone, j) => palette.entry(bone, mesh.skeleton.boneInverses[j] ?? new THREE.Matrix4())));
    const done = palette.done();
    const skeleton = new THREE.Skeleton([...done.bones] as THREE.Bone[], done.inverses.map((m) => m.clone()));
    meshes.forEach((mesh, i) => {
      mesh.geometry = remapJoints(mesh.geometry, maps[i]!);
      mesh.bind(skeleton, mesh.bindMatrix);
    });
    const rig = { skeleton, palette: done };
    rigSkeletons.set(glbRoot, rig);
    return rig;
  }
  if (fileSkins === undefined || fileSkins === null || fileSkins.length === 0) return null;
  // A skeleton file: its bones found by name, bound as the file says (else where they stand at rest).
  glbRoot.updateMatrixWorld(true);
  const toRoot = glbRoot.matrixWorld.clone().invert();
  for (const skin of fileSkins) {
    skin.joints.forEach((name, j) => {
      const bone = name === '' ? undefined : glbRoot.getObjectByName(name);
      if (bone === undefined) return;
      const binds = skin.inverseBinds;
      const inverse = binds !== null ? new THREE.Matrix4().fromArray(binds, j * 16) : new THREE.Matrix4().multiplyMatrices(toRoot, bone.matrixWorld).invert();
      palette.entry(bone, inverse);
    });
  }
  const done = palette.done();
  if (done.bones.length === 0) return null;
  const rig = { skeleton: new THREE.Skeleton([...done.bones] as THREE.Bone[], done.inverses.map((m) => m.clone())), palette: done };
  rigSkeletons.set(glbRoot, rig);
  return rig;
}

/** What a rig's palette is checked against: names and inverse binds (an instance's, or the file's own). */
export type PaletteBinds = Pick<RigPalette, 'inverses' | 'names' | 'byName'>;

/** One primitive of a prepared part. */
export interface PreparedPartMesh {
  readonly name: string;
  /** In palette order (shared by every character wearing it). */
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.Material | THREE.Material[];
  /** The part's bind with the common transform in (C × its own bind matrix). */
  readonly bindMatrix: THREE.Matrix4;
  readonly castShadow: boolean;
  readonly receiveShadow: boolean;
  /** Its level of detail (`<piece>_LOD<n>`; 0 when it has none) and its piece's level count. */
  readonly level: number;
  readonly levels: number;
}

/** A part ready to be worn on one rig. */
export interface PreparedPart {
  readonly meshes: readonly PreparedPartMesh[];
  /** The part's bind-pose bounds in the rig's frame (empty: none). */
  readonly bounds: THREE.Box3;
}

export type PartPrepareResult =
  | { readonly ok: true; readonly part: PreparedPart }
  | { readonly ok: false; readonly code: 'part_bones_missing' | 'part_bind_mismatch' | 'part_not_skinned'; readonly message: string; readonly bone?: string };

/**
 * Prepare a part file (its loaded hierarchy, never cloned) for a rig's
 * palette: joints by name, the common transform per skinned mesh (see the
 * module comment). Meshes of the part that are not skinned are not worn.
 */
export function preparePart(partRoot: THREE.Object3D, palette: PaletteBinds): PartPrepareResult {
  partRoot.updateMatrixWorld(true);
  const meshes = skinnedMeshesOf(partRoot);
  if (meshes.length === 0) return { ok: false, code: 'part_not_skinned', message: 'the part has no skinned mesh: a part is drawn by the rig\'s bones' };
  const missing: string[] = [];
  for (const mesh of meshes) for (const b of mesh.skeleton.bones) if (!palette.byName.has(b.name) && !missing.includes(b.name)) missing.push(b.name);
  if (missing.length > 0) {
    const more = missing.length > PART_BONES_LISTED ? ` and ${missing.length - PART_BONES_LISTED} more` : '';
    return { ok: false, code: 'part_bones_missing', message: `the rig has no bone ${missing.slice(0, PART_BONES_LISTED).map((n) => `'${n}'`).join(', ')}${more} (${missing.length} missing)`, bone: missing[0]! };
  }
  const out: PreparedPartMesh[] = [];
  const bounds = new THREE.Box3();
  const levelOf = (mesh: THREE.Object3D): { level: number; piece: string } => {
    for (let n: THREE.Object3D | null = mesh; n !== null && n !== partRoot; n = n.parent) {
      const level = lodLevel(n.name);
      if (level !== null) return { level, piece: pieceBaseName(n.name) };
    }
    return { level: 0, piece: `#${mesh.id}` };
  };
  const levelsOf = new Map<string, number>();
  for (const mesh of meshes) {
    const { level, piece } = levelOf(mesh);
    levelsOf.set(piece, Math.max(levelsOf.get(piece) ?? 0, level + 1));
  }
  for (const mesh of meshes) {
    const fit = commonTransform(mesh.skeleton, palette);
    if (!fit.ok) return { ok: false, code: 'part_bind_mismatch', message: `no one transform of the rig's binds fits the part's: bone '${fit.bone}' is off by ${fit.error.toExponential(2)} (relative; at most ${PART_BIND_TOLERANCE})`, bone: fit.bone };
    const bindMatrix = new THREE.Matrix4().multiplyMatrices(fit.c, mesh.bindMatrix);
    const geometry = remapJoints(mesh.geometry, fit.map);
    if (geometry.boundingBox === null) geometry.computeBoundingBox();
    const { level, piece } = levelOf(mesh);
    // Bounds of the finest level only (the coarser ones cover the same shape).
    if (level === 0 && geometry.boundingBox !== null) bounds.union(geometry.boundingBox.clone().applyMatrix4(bindMatrix));
    out.push({ name: mesh.name, geometry, material: mesh.material, bindMatrix, castShadow: mesh.castShadow, receiveShadow: mesh.receiveShadow, level, levels: levelsOf.get(piece) ?? 1 });
  }
  return { ok: true, part: { meshes: out, bounds } };
}

/**
 * The one C with part inverse bind = rig inverse bind × C for every joint of
 * `skeleton`, and each joint's palette entry (the one of its name that fits
 * best); else the joint that fits worst.
 */
function commonTransform(skeleton: THREE.Skeleton, palette: PaletteBinds): { ok: true; c: THREE.Matrix4; map: number[] } | { ok: false; bone: string; error: number } {
  const joints = skeleton.bones;
  const inverses = skeleton.boneInverses;
  const fitWith = (c: THREE.Matrix4): { map: number[]; worst: number; worstBone: string } => {
    const map: number[] = [];
    let worst = 0;
    let worstBone = '';
    const m = new THREE.Matrix4();
    joints.forEach((bone, j) => {
      let best = -1;
      let bestErr = Infinity;
      for (const e of palette.byName.get(bone.name) ?? []) {
        const err = bindError(m.multiplyMatrices(palette.inverses[e]!, c), inverses[j]!);
        if (err < bestErr) {
          bestErr = err;
          best = e;
        }
      }
      map.push(Math.max(0, best));
      if (bestErr > worst) {
        worst = bestErr;
        worstBone = bone.name;
      }
    });
    return { map, worst, worstBone };
  };
  // C from the first joint (each of its entries tried), checked on all.
  let bestFit: { c: THREE.Matrix4; map: number[]; worst: number; worstBone: string } | null = null;
  for (const e of palette.byName.get(joints[0]!.name) ?? []) {
    const c = new THREE.Matrix4().copy(palette.inverses[e]!).invert().multiply(inverses[0]!);
    const fit = fitWith(c);
    if (bestFit === null || fit.worst < bestFit.worst) bestFit = { c, ...fit };
  }
  if (bestFit === null) return { ok: false, bone: joints[0]!.name, error: Infinity };
  if (bestFit.worst > PART_BIND_TOLERANCE) return { ok: false, bone: bestFit.worstBone, error: bestFit.worst };
  return { ok: true, c: bestFit.c, map: bestFit.map };
}

/** One primitive of a prepared part as a character wears it: a skinned mesh on the character's skeleton (sharing the geometry; `material` given). */
export function wearPartMesh(p: PreparedPartMesh, rig: RigSkeleton, material: THREE.Material | THREE.Material[]): THREE.SkinnedMesh {
  const mesh = new THREE.SkinnedMesh(p.geometry, material);
  mesh.name = p.name;
  mesh.castShadow = p.castShadow;
  mesh.receiveShadow = p.receiveShadow;
  mesh.bind(rig.skeleton, p.bindMatrix);
  return mesh;
}

/** A prepared part as a character wears it, every level: one skinned mesh per primitive on the character's skeleton. */
export function wearPart(part: PreparedPart, rig: RigSkeleton, name: string): THREE.Group {
  const group = new THREE.Group();
  group.name = name;
  for (const p of part.meshes) group.add(wearPartMesh(p, rig, p.material));
  return group;
}
