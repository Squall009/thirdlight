/**
 * One bone palette per character, and parts bound to it, on real GLB files
 * made in code (`tests/support/skinned-figures.ts`) loaded by the real
 * GLTFLoader port in Node:
 *
 * - The shared skeleton is an option: a rig instance made with it has one
 *   skeleton for its three meshes, one made without keeps a copy per mesh
 *   (as models always drew), both in one scene, posed alike.
 * - A part is bound by bone name: one whose joints are listed in another
 *   order, or whose whole bind was moved, turned and scaled, skins the seam
 *   vertex it shares with the body to the body's place after a posed clip.
 * - A part whose binds no single transform fits is refused naming the bone;
 *   one with bones the rig lacks is refused naming them.
 * - A skeleton-only rig (with a skin, and nodes only) gets its palette from
 *   the file, and parts worn on it pose as on a body.
 */
import * as THREE from 'three';
import { composeMat4, mat4 } from '@thirdlight/shared';
import {
  createModelsRealization,
  preparePart,
  prepareVisualResource,
  rigSkeletonOf,
  shareRigSkeleton,
  suppliedBytes,
  wearPart,
  type PreparedVisualResource,
} from '@thirdlight/three-adapter';
import { createGltfLoaderPort } from '@thirdlight/three-adapter/gltf-loader';
import { describe, expect, it } from 'vitest';

import { skinnedFigureGlb, type SkinnedFigureOptions } from '../../support/skinned-figures';

const JOINTS = 22;
const SIDES = 10;
const RINGS_PER_JOINT = 3;
/** The body ends and the parts start at this joint: the seam ring. */
const SEAM = 10;
const POSE_TIME = 0.7;

let serial = 0;
async function load(bytes: Uint8Array): Promise<PreparedVisualResource> {
  serial += 1;
  const handle = prepareVisualResource(
    suppliedBytes({ assetId: `asset-part-${serial}`, version: 1, sourceDigest: 'ab'.repeat(32), sourceByteLength: bytes.byteLength }, bytes),
    { loader: createGltfLoaderPort() },
  );
  const r = await handle.result;
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.resource;
}

const skinnedOf = (root: THREE.Object3D): THREE.SkinnedMesh[] => {
  const out: THREE.SkinnedMesh[] = [];
  root.traverse((o) => void ((o as THREE.SkinnedMesh).isSkinnedMesh === true && out.push(o as THREE.SkinnedMesh)));
  return out;
};

/** Pose an instance root with the rig's clip at `t` (a mixer, as the animator player drives it). */
function pose(root: THREE.Object3D, clips: readonly THREE.AnimationClip[], t: number): void {
  const mixer = new THREE.AnimationMixer(root);
  mixer.clipAction(clips[0]!).play();
  mixer.setTime(t);
  root.updateMatrixWorld(true);
}

/** A skinned vertex's world position. */
function worldVertex(mesh: THREE.SkinnedMesh, index: number): THREE.Vector3 {
  const v = mesh.getVertexPosition(index, new THREE.Vector3());
  return v.applyMatrix4(mesh.matrixWorld);
}

/** The body's seam ring vertex `c` (its last ring) and a part's (its first). */
const bodySeam = (c: number): number => SEAM * RINGS_PER_JOINT * (SIDES + 1) + c;
const partSeam = (c: number): number => c;

const body = (): Uint8Array => skinnedFigureGlb({ seed: 7, jointCount: JOINTS, sides: SIDES, ringsPerJoint: RINGS_PER_JOINT, from: 0, to: SEAM });
const part = (extra: Partial<SkinnedFigureOptions> = {}): Uint8Array =>
  skinnedFigureGlb({ seed: 99, jointCount: JOINTS, sides: SIDES, ringsPerJoint: RINGS_PER_JOINT, from: SEAM, to: JOINTS, clip: false, materialName: 'chest', ...extra });

/** Wear a part on a shared rig instance, pose it, and give back the largest seam gap and how far the seam moved. */
async function seamGap(rig: PreparedVisualResource, partBytes: Uint8Array): Promise<{ gap: number; moved: number }> {
  const made = rig.createInstance({ skeleton: 'shared' });
  if (!made.ok) throw new Error(made.error.message);
  const inst = made.instance;
  const shared = rigSkeletonOf(inst.glbRoot);
  expect(shared).not.toBeNull();
  const prepared = preparePart((await load(partBytes)).fileRoot(), shared!.palette);
  if (!prepared.ok) throw new Error(`${prepared.code}: ${prepared.message}`);
  const worn = wearPart(prepared.part, shared!, 'chest');
  inst.root.add(worn);
  inst.root.position.set(3, 0, -2);
  inst.root.rotation.y = 0.4;
  const [bodyMesh] = skinnedOf(inst.glbRoot);
  const [partMesh] = skinnedOf(worn);
  expect(partMesh!.skeleton).toBe(shared!.skeleton);
  inst.root.updateMatrixWorld(true);
  const rest = worldVertex(bodyMesh!, bodySeam(3));
  pose(inst.root, rig.animationClips(), POSE_TIME);
  let gap = 0;
  for (let c = 0; c <= SIDES; c += 1) gap = Math.max(gap, worldVertex(bodyMesh!, bodySeam(c)).distanceTo(worldVertex(partMesh!, partSeam(c))));
  return { gap, moved: worldVertex(bodyMesh!, bodySeam(3)).distanceTo(rest) };
}

describe('the shared skeleton', () => {
  it('a rig instance of three meshes made with it has one skeleton; one made without keeps a copy per mesh, in the same scene', async () => {
    const rig = await load(skinnedFigureGlb({ seed: 3, jointCount: JOINTS, meshes: [{ from: 0, to: 8 }, { from: 8, to: 15 }, { from: 15, to: 22 }] }));
    const shared = rig.createInstance({ skeleton: 'shared' });
    const plain = rig.createInstance();
    if (!shared.ok || !plain.ok) throw new Error('no instance');
    const scene = new THREE.Scene();
    scene.add(shared.instance.root, plain.instance.root);
    const sharedMeshes = skinnedOf(shared.instance.root);
    const plainMeshes = skinnedOf(plain.instance.root);
    expect(sharedMeshes).toHaveLength(3);
    expect(plainMeshes).toHaveLength(3);
    expect(new Set(sharedMeshes.map((m) => m.skeleton)).size).toBe(1);
    expect(sharedMeshes[0]!.skeleton).toBe(rigSkeletonOf(shared.instance.glbRoot)!.skeleton);
    expect(sharedMeshes[0]!.skeleton.bones).toHaveLength(JOINTS);
    // Without the option: today's per-mesh copies, untouched.
    expect(new Set(plainMeshes.map((m) => m.skeleton)).size).toBe(3);
    expect(rigSkeletonOf(plain.instance.glbRoot)).toBeNull();
    // Both pose alike: every vertex of the middle mesh at the same place.
    pose(shared.instance.root, rig.animationClips(), POSE_TIME);
    pose(plain.instance.root, rig.animationClips(), POSE_TIME);
    const a = sharedMeshes[1]!;
    const b = plainMeshes[1]!;
    let worst = 0;
    for (let i = 0; i < a.geometry.getAttribute('position').count; i += 1) worst = Math.max(worst, worldVertex(a, i).distanceTo(worldVertex(b, i)));
    expect(worst).toBeLessThan(1e-6);
    shared.instance.dispose();
    plain.instance.dispose();
  });

  it('in a realized scene: the object with the option draws from one skeleton, the one without keeps a copy per mesh', async () => {
    const bytes = skinnedFigureGlb({ seed: 3, jointCount: JOINTS, meshes: [{ from: 0, to: 8 }, { from: 8, to: 15 }, { from: 15, to: 22 }] });
    const holders = new Map<string, THREE.Object3D>();
    const made = createModelsRealization({
      schemaVersion: 4,
      models: { assets: [{ assetId: 'asset-rig', version: 1, sourceDigest: 'ab'.repeat(32) }], animation: [], resolveBytes: () => Promise.resolve(bytes.slice().buffer) },
      loader: createGltfLoaderPort(),
      modelEntities: new Map([['shared', 'asset-rig'], ['plain', 'asset-rig']]),
      modelAnimationEntities: new Map(),
      modelShared: new Set(['shared']),
      holderFor: (id) => {
        let h = holders.get(id);
        if (h === undefined) holders.set(id, (h = new THREE.Group()));
        return h;
      },
      viewFor: () => null,
    });
    if (!made.ok) throw new Error(made.error.message);
    expect(await made.realization.settled()).toMatchObject({ ok: true, instances: 2 });
    const skeletons = (id: string): number => new Set(skinnedOf(holders.get(id)!).map((m) => m.skeleton)).size;
    expect(skeletons('shared')).toBe(1);
    expect(skeletons('plain')).toBe(3);
    made.realization.dispose();
  });

  it('several skins make one palette: their union in order, a bone bound two ways twice', () => {
    const bones = [0, 1, 2].map((i) => {
      const b = new THREE.Bone();
      b.name = `b${i}`;
      b.position.y = i === 0 ? 0 : 1;
      return b;
    });
    bones[0]!.add(bones[1]!);
    bones[1]!.add(bones[2]!);
    const root = new THREE.Group();
    root.add(bones[0]!);
    root.updateMatrixWorld(true);
    const inv = (y: number): THREE.Matrix4 => new THREE.Matrix4().makeTranslation(0, -y, 0);
    const geometry = (): THREE.BufferGeometry => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0.5, 0], 3));
      g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0, 1, 0, 0], 4));
      g.setAttribute('skinWeight', new THREE.Float32BufferAttribute([0.5, 0.5, 0, 0], 4));
      return g;
    };
    const m1 = new THREE.SkinnedMesh(geometry(), new THREE.MeshBasicMaterial());
    m1.bind(new THREE.Skeleton([bones[0]!, bones[1]!], [inv(0), inv(1)]), new THREE.Matrix4());
    // The second skin lists b2 then b1, and binds b1 elsewhere.
    const m2 = new THREE.SkinnedMesh(geometry(), new THREE.MeshBasicMaterial());
    m2.bind(new THREE.Skeleton([bones[2]!, bones[1]!], [inv(2), inv(1.5)]), new THREE.Matrix4());
    root.add(m1, m2);
    const rig = shareRigSkeleton(root)!;
    expect(rig.palette.names).toEqual(['b0', 'b1', 'b2', 'b1']);
    expect(m1.skeleton).toBe(rig.skeleton);
    expect(m2.skeleton).toBe(rig.skeleton);
    // m2's joints moved into palette order (b2 → 2, its b1 → 3); m1's geometry untouched.
    expect([...(m2.geometry.getAttribute('skinIndex').array as Uint16Array)].slice(0, 2)).toEqual([2, 3]);
    expect([...(m1.geometry.getAttribute('skinIndex').array as Uint16Array)].slice(0, 2)).toEqual([0, 1]);
  });
});

describe('parts bound to the rig', () => {
  it('a part whose joints are listed in another order skins the seam to the body\'s place after a posed clip', async () => {
    const reversed = Array.from({ length: JOINTS }, (_, j) => JOINTS - 1 - j);
    const { gap, moved } = await seamGap(await load(body()), part({ skinOrder: reversed }));
    expect(moved).toBeGreaterThan(1e-3);
    expect(gap).toBeLessThan(1e-5);
  });

  it('a part exported with its whole bind moved, turned and scaled still fits (one common transform)', async () => {
    const c = composeMat4(mat4(), [0.1, -0.2, 0.05], [0, Math.sin(0.3), 0, Math.cos(0.3)], [1.5, 1.5, 1.5]);
    const { gap, moved } = await seamGap(await load(body()), part({ bindTransform: Array.from(c) }));
    expect(moved).toBeGreaterThan(1e-3);
    expect(gap).toBeLessThan(1e-5);
  });

  it('a part whose binds no single transform fits is refused part_bind_mismatch naming the bone', async () => {
    const rig = await load(body());
    const made = rig.createInstance({ skeleton: 'shared' });
    if (!made.ok) throw new Error(made.error.message);
    const r = preparePart((await load(part({ bindOffset: { joint: 15, by: [0, 0.05, 0] } }))).fileRoot(), rigSkeletonOf(made.instance.glbRoot)!.palette);
    expect(r).toMatchObject({ ok: false, code: 'part_bind_mismatch', bone: 'joint15' });
  });

  it('a part with bones the rig lacks is refused part_bones_missing naming them', async () => {
    const rig = await load(body());
    const made = rig.createInstance({ skeleton: 'shared' });
    if (!made.ok) throw new Error(made.error.message);
    const r = preparePart((await load(part({ jointCount: 24, from: SEAM, to: 24 }))).fileRoot(), rigSkeletonOf(made.instance.glbRoot)!.palette);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.code).toBe('part_bones_missing');
    expect(r.message).toContain("'joint22', 'joint23'");
    expect(r.message).toContain('(2 missing)');
  });

  it('a skeleton-only rig (with a skin, and nodes only) gets its palette from the file; a part worn on it poses as on a body', async () => {
    const onBody = await load(body());
    const withSkin = await load(skinnedFigureGlb({ seed: 7, jointCount: JOINTS, mesh: false }));
    const nodesOnly = await load(skinnedFigureGlb({ seed: 7, jointCount: JOINTS, mesh: false, skin: false }));
    const chest = await load(part());
    const wornVertex = (rig: PreparedVisualResource): THREE.Vector3 => {
      const made = rig.createInstance({ skeleton: 'shared' });
      if (!made.ok) throw new Error(made.error.message);
      const shared = rigSkeletonOf(made.instance.glbRoot);
      expect(shared?.palette.bones).toHaveLength(JOINTS);
      const prepared = preparePart(chest.fileRoot(), shared!.palette);
      if (!prepared.ok) throw new Error(prepared.message);
      const worn = wearPart(prepared.part, shared!, 'chest');
      made.instance.root.add(worn);
      pose(made.instance.root, rig.animationClips(), POSE_TIME);
      return worldVertex(skinnedOf(worn)[0]!, partSeam(4));
    };
    const reference = wornVertex(onBody);
    expect(wornVertex(withSkin).distanceTo(reference)).toBeLessThan(1e-5);
    expect(wornVertex(nodesOnly).distanceTo(reference)).toBeLessThan(1e-5);
  });
});
