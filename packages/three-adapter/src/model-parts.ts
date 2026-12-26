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
 *   scaled still fits (part-binds.ts, the rule the build checks too). No single C within PART_BIND_TOLERANCE:
 *   `part_bind_mismatch`, naming the worst bone. A bone the rig lacks:
 *   `part_bones_missing`. A part's own bones are never cloned; a worn part is
 *   one `SkinnedMesh` per primitive sharing the prepared geometry and material.
 */
import { PART_BIND_TOLERANCE, bindError, partBindMismatchMessage, partBonesMissingMessage, solvePartBind, type ModelSkinBones } from '@thirdlight/project-model';
import * as THREE from 'three';

import { CharacterSkeleton } from './character-skeleton';
import { growByBind, levelErrorIn, lodLevel, pieceBaseName, type PieceLevel } from './pieces';

/** `mesh.userData[SKIN_INDEX_KEY]`: the file's skin a skinned mesh is bound by (the loader marks it). */
export const SKIN_INDEX_KEY = '__tlSkin';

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
  readonly skeleton: CharacterSkeleton;
  readonly palette: RigPalette;
}

const rigSkeletons = new WeakMap<THREE.Object3D, RigSkeleton>();

/** The shared skeleton of a model instance's file hierarchy (null: it draws a skeleton copy per mesh). */
export function rigSkeletonOf(glbRoot: THREE.Object3D): RigSkeleton | null {
  return rigSkeletons.get(glbRoot) ?? null;
}

class PaletteBuilder {
  readonly bones: THREE.Object3D[] = [];
  readonly inverses: THREE.Matrix4[] = [];
  readonly names: string[] = [];
  readonly byName = new Map<string, number[]>();

  /** The entry of `bone` bound by `inverse` (added when no entry binds it so; the matrix is the file's, for all its copies). */
  entry(bone: THREE.Object3D, inverse: THREE.Matrix4): number {
    const list = this.byName.get(bone.name) ?? [];
    for (const e of list) if (this.bones[e] === bone && bindError(this.inverses[e]!.elements, inverse.elements) <= PART_BIND_TOLERANCE) return e;
    const at = this.bones.length;
    this.bones.push(bone);
    this.inverses.push(inverse);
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

/** The inverse binds of a skeleton file's skins, by joint: made for the first copy, the same for all. */
const skinInverses = new WeakMap<ModelSkinBones, THREE.Matrix4[]>();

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
    const skeleton = new CharacterSkeleton([...done.bones] as THREE.Bone[], [...done.inverses]);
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
    let inverses = skinInverses.get(skin);
    if (inverses === undefined) skinInverses.set(skin, (inverses = []));
    skin.joints.forEach((name, j) => {
      const bone = name === '' ? undefined : glbRoot.getObjectByName(name);
      if (bone === undefined) return;
      const binds = skin.inverseBinds;
      palette.entry(bone, (inverses[j] ??= binds !== null ? new THREE.Matrix4().fromArray(binds, j * 16) : new THREE.Matrix4().multiplyMatrices(toRoot, bone.matrixWorld).invert()));
    });
  }
  const done = palette.done();
  if (done.bones.length === 0) return null;
  const rig = { skeleton: new CharacterSkeleton([...done.bones] as THREE.Bone[], [...done.inverses]), palette: done };
  rigSkeletons.set(glbRoot, rig);
  return rig;
}

/** What a rig's palette is checked against: names and inverse binds (an instance's, or the file's own). */
export type PaletteBinds = Pick<RigPalette, 'inverses' | 'names' | 'byName'>;

/** The morph targets of a part's piece (its primitives' and levels' alike): their places in the list by name, and their weights as its file has them. */
export interface PartFace {
  readonly names: Record<string, number>;
  readonly rest: readonly number[];
}

/** One primitive of a prepared part, with its level of detail (`<piece>_LOD<n>`; 0 when it has none). */
export interface PreparedPartMesh extends PieceLevel {
  readonly name: string;
  /** In palette order (shared by every character wearing it). */
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.Material | THREE.Material[];
  /** The part's bind with the common transform in (C × its own bind matrix). */
  readonly bindMatrix: THREE.Matrix4;
  readonly castShadow: boolean;
  readonly receiveShadow: boolean;
  /** Its morph targets (null: it has none). */
  readonly face: PartFace | null;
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
  if (missing.length > 0) return { ok: false, code: 'part_bones_missing', message: partBonesMissingMessage(missing), bone: missing[0]! };
  const levelOf = (mesh: THREE.Object3D): { level: number; piece: string; extras: unknown } => {
    for (let n: THREE.Object3D | null = mesh; n !== null && n !== partRoot; n = n.parent) {
      const level = lodLevel(n.name);
      if (level !== null) return { level, piece: pieceBaseName(n.name), extras: n.userData };
    }
    return { level: 0, piece: `#${mesh.id}`, extras: null };
  };
  /** Each piece: how many levels it has, and its finest level's bounds (the coarser ones cover the same shape). */
  const pieces = new Map<string, { levels: number; finest: THREE.Box3 }>();
  const bound: { mesh: THREE.SkinnedMesh; geometry: THREE.BufferGeometry; bindMatrix: THREE.Matrix4; at: ReturnType<typeof levelOf> }[] = [];
  for (const mesh of meshes) {
    const fit = commonTransform(mesh.skeleton, palette);
    if (!fit.ok) return { ok: false, code: 'part_bind_mismatch', message: partBindMismatchMessage(fit.bone, fit.error), bone: fit.bone };
    const own = { mesh, geometry: remapJoints(mesh.geometry, fit.map), bindMatrix: new THREE.Matrix4().multiplyMatrices(fit.c, mesh.bindMatrix), at: levelOf(mesh) };
    const piece = pieces.get(own.at.piece) ?? { levels: 0, finest: new THREE.Box3() };
    pieces.set(own.at.piece, piece);
    piece.levels = Math.max(piece.levels, own.at.level + 1);
    if (own.at.level === 0) growByBind(piece.finest, own);
    bound.push(own);
  }
  const bounds = new THREE.Box3();
  for (const p of pieces.values()) bounds.union(p.finest);
  const faces = new Map<string, PartFace>();
  const faceOf = (mesh: THREE.SkinnedMesh, piece: string): PartFace | null => {
    const { morphTargetDictionary: names = {}, morphTargetInfluences: rest = [] } = mesh;
    if (rest.length === 0) return null;
    const key = JSON.stringify([piece, Object.entries(names)]);
    let face = faces.get(key);
    if (face === undefined) faces.set(key, (face = { names, rest: [...rest] }));
    return face;
  };
  const out = bound.map(({ mesh, geometry, bindMatrix, at }): PreparedPartMesh => {
    const { levels, finest } = pieces.get(at.piece)!;
    return { name: mesh.name, geometry, material: mesh.material, bindMatrix, castShadow: mesh.castShadow, receiveShadow: mesh.receiveShadow, face: faceOf(mesh, at.piece), level: at.level, levels, error: levelErrorIn(finest, at.level, at.extras) };
  });
  return { ok: true, part: { meshes: out, bounds } };
}

/** The common transform of a skinned mesh's binds on the palette (part-binds.ts), as a three.js matrix. */
function commonTransform(skeleton: THREE.Skeleton, palette: PaletteBinds): { ok: true; c: THREE.Matrix4; map: number[] } | { ok: false; bone: string; error: number } {
  const fit = solvePartBind(skeleton.bones.map((bone, j) => ({ name: bone.name, inverse: skeleton.boneInverses[j]!.elements })), { inverses: palette.inverses.map((m) => m.elements), byName: palette.byName });
  return fit.ok ? { ok: true, c: new THREE.Matrix4().fromArray(fit.c), map: fit.map } : fit;
}

/** The weights of one wearer's morph targets, a list for each face of what it wears. */
export type WornFaces = Map<PartFace, number[]>;

/** One primitive of a prepared part as a character wears it: a skinned mesh on the character's skeleton (sharing the geometry; `material` given), its face one with the piece's others (`faces`). */
export function wearPartMesh(p: PreparedPartMesh, rig: RigSkeleton, material: THREE.Material | THREE.Material[], faces: WornFaces): THREE.SkinnedMesh {
  const mesh = new THREE.SkinnedMesh(p.geometry, material);
  mesh.name = p.name;
  mesh.castShadow = p.castShadow;
  mesh.receiveShadow = p.receiveShadow;
  mesh.bind(rig.skeleton, p.bindMatrix);
  const { face } = p;
  if (face !== null) {
    let weights = faces.get(face);
    if (weights === undefined) faces.set(face, (weights = [...face.rest]));
    mesh.morphTargetDictionary = face.names;
    mesh.morphTargetInfluences = weights;
  }
  return mesh;
}

/** A prepared part as a character wears it, every level: one skinned mesh per primitive on the character's skeleton. */
export function wearPart(part: PreparedPart, rig: RigSkeleton, name: string): THREE.Group {
  const group = new THREE.Group();
  group.name = name;
  const faces: WornFaces = new Map();
  for (const p of part.meshes) group.add(wearPartMesh(p, rig, p.material, faces));
  return group;
}
