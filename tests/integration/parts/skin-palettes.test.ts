/**
 * The palette pool on real skinned GLB files made in code
 * (`tests/support/skinned-figures.ts`) loaded by the real GLTFLoader port in
 * Node, each character a rig instance on its one shared skeleton:
 *
 * - For random poses (bones turned, the character moved, turned and scaled),
 *   a character's matrices in this frame's half are its bones' world ×
 *   inverse bind, and a vertex skinned from them in world space lands where
 *   three's own skinning puts it.
 * - Bases are kept for life, and a freed one is taken by the next to come.
 * - Only what changed is uploaded; a character's first write fills both
 *   halves, and after a second frame the other half holds the first frame's
 *   pose. Characters that stand still upload nothing.
 * - Past the device's storage binding limit a character is not taken and is
 *   counted alone; the pool's bytes read under `sceneObjects`.
 */
import * as THREE from 'three';
import { mulberry32, residentBytes } from '@thirdlight/shared';
import { prepareVisualResource, rigSkeletonOf, SkinPalettes, suppliedBytes, type ModelInstance, type PreparedVisualResource } from '@thirdlight/three-adapter';
import { createGltfLoaderPort } from '@thirdlight/three-adapter/gltf-loader';
import { describe, expect, it } from 'vitest';

import { skinnedFigureGlb } from '../../support/skinned-figures';

const JOINTS = 22;
const FLOATS = 16;

let serial = 0;
async function load(bytes: Uint8Array): Promise<PreparedVisualResource> {
  serial += 1;
  const handle = prepareVisualResource(
    suppliedBytes({ assetId: `asset-palette-${serial}`, version: 1, sourceDigest: 'cd'.repeat(32), sourceByteLength: bytes.byteLength }, bytes),
    { loader: createGltfLoaderPort() },
  );
  const r = await handle.result;
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.resource;
}

let rigPromise: Promise<PreparedVisualResource> | null = null;
const rig = (): Promise<PreparedVisualResource> => (rigPromise ??= load(skinnedFigureGlb({ seed: 5, jointCount: JOINTS, sides: 8, ringsPerJoint: 2 })));

interface Figure {
  readonly instance: ModelInstance;
  readonly skeleton: THREE.Skeleton;
  readonly mesh: THREE.SkinnedMesh;
}

async function figure(scene: THREE.Scene): Promise<Figure> {
  const made = (await rig()).createInstance({ skeleton: 'shared' });
  if (!made.ok) throw new Error(made.error.message);
  const instance = made.instance;
  scene.add(instance.root);
  const shared = rigSkeletonOf(instance.glbRoot);
  if (shared === null) throw new Error('no shared skeleton');
  let mesh: THREE.SkinnedMesh | null = null;
  instance.root.traverse((o) => void ((o as THREE.SkinnedMesh).isSkinnedMesh === true && (mesh ??= o as THREE.SkinnedMesh)));
  if (mesh === null) throw new Error('no skinned mesh');
  return { instance, skeleton: shared.skeleton, mesh };
}

/** A random pose: every bone turned, the character moved, turned and scaled; world matrices updated. */
function randomPose(f: Figure, rand: () => number): void {
  const s = (k: number): number => (rand() * 2 - 1) * k;
  for (const b of f.skeleton.bones) b.rotation.set(s(0.6), s(0.6), s(0.6));
  f.instance.root.position.set(s(50), s(5), s(50));
  f.instance.root.rotation.set(s(0.3), s(Math.PI), s(0.3));
  f.instance.root.scale.setScalar(0.6 + rand());
  f.instance.root.updateMatrixWorld(true);
}

/** Bone `j`'s matrix in `half` of the pool, for the character at `base`. */
function poolMatrix(pool: SkinPalettes, half: number, base: number, j: number): THREE.Matrix4 {
  const at = (half * pool.counts().capacity + base + j) * FLOATS;
  return new THREE.Matrix4().fromArray(pool.attribute.array as Float32Array, at);
}

const currentHalf = (pool: SkinPalettes): number => (pool.nodes.frame.value as number) & 1;

function maxDiff(a: THREE.Matrix4, b: THREE.Matrix4): number {
  let d = 0;
  for (let k = 0; k < 16; k += 1) d = Math.max(d, Math.abs(a.elements[k]! - b.elements[k]!));
  return d;
}

/** A vertex skinned in world space from the pool's matrices (three's sum, the bind applied first). */
function pooledVertex(pool: SkinPalettes, half: number, base: number, mesh: THREE.SkinnedMesh, i: number): THREE.Vector3 {
  const g = mesh.geometry;
  const p = new THREE.Vector3().fromBufferAttribute(g.getAttribute('position') as THREE.BufferAttribute, i).applyMatrix4(mesh.bindMatrix);
  const idx = new THREE.Vector4().fromBufferAttribute(g.getAttribute('skinIndex') as THREE.BufferAttribute, i);
  const w = new THREE.Vector4().fromBufferAttribute(g.getAttribute('skinWeight') as THREE.BufferAttribute, i);
  const out = new THREE.Vector3();
  for (let k = 0; k < 4; k += 1) {
    const weight = w.getComponent(k);
    if (weight === 0) continue;
    out.addScaledVector(p.clone().applyMatrix4(poolMatrix(pool, half, base, idx.getComponent(k))), weight);
  }
  return out;
}

describe('the palette pool', () => {
  it("a character's matrices are its bones' world × inverse bind, and skin a vertex where three does, for random poses", async () => {
    const scene = new THREE.Scene();
    const figures = [await figure(scene), await figure(scene), await figure(scene)];
    const pool = new SkinPalettes();
    const bases = figures.map((f) => pool.attach(f.skeleton)!);
    expect(new Set(bases).size).toBe(3);
    const rand = mulberry32(17);
    const positions = figures[0]!.mesh.geometry.getAttribute('position').count;
    for (let frame = 0; frame < 4; frame += 1) {
      for (const f of figures) randomPose(f, rand);
      pool.write();
      const half = currentHalf(pool);
      let worstMatrix = 0;
      let worstVertex = 0;
      figures.forEach((f, n) => {
        f.skeleton.bones.forEach((bone, j) => {
          const expected = new THREE.Matrix4().multiplyMatrices(bone.matrixWorld, f.skeleton.boneInverses[j]!);
          worstMatrix = Math.max(worstMatrix, maxDiff(poolMatrix(pool, half, bases[n]!, j), expected));
        });
        for (let i = 0; i < positions; i += 7) {
          const three = f.mesh.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(f.mesh.matrixWorld);
          worstVertex = Math.max(worstVertex, pooledVertex(pool, half, bases[n]!, f.mesh, i).distanceTo(three));
        }
      });
      // Float32 storage of matrices with translations up to ~50 m.
      expect(worstMatrix).toBeLessThan(1e-4);
      expect(worstVertex).toBeLessThan(1e-4);
    }
    expect(pool.counts()).toMatchObject({ characters: 3, alone: 0, used: 3 * JOINTS, written: 3 });
    pool.dispose();
    for (const f of figures) f.instance.dispose();
  });

  it('a base is kept while others leave, and a freed base is taken by the next to come', async () => {
    const scene = new THREE.Scene();
    const [a, b, c, d] = [await figure(scene), await figure(scene), await figure(scene), await figure(scene)];
    const pool = new SkinPalettes();
    const baseA = pool.attach(a!.skeleton)!;
    const baseB = pool.attach(b!.skeleton)!;
    const baseC = pool.attach(c!.skeleton)!;
    pool.write();
    pool.detach(b!.skeleton);
    pool.write();
    expect(pool.baseOf(a!.skeleton)).toBe(baseA);
    expect(pool.baseOf(c!.skeleton)).toBe(baseC);
    expect(pool.baseOf(b!.skeleton)).toBeNull();
    expect(pool.attach(a!.skeleton)).toBe(baseA);
    expect(pool.attach(d!.skeleton)).toBe(baseB);
    expect(pool.counts()).toMatchObject({ characters: 3, used: 3 * JOINTS });
    pool.dispose();
  });

  it('uploads what changed; a first write fills both halves, and after a second frame the other half holds the first', async () => {
    const scene = new THREE.Scene();
    const many = await Promise.all(Array.from({ length: 12 }, () => figure(scene)));
    const pool = new SkinPalettes();
    for (const f of many) pool.attach(f.skeleton);
    const [a, late] = [many[0]!, await figure(scene)];
    const baseA = pool.baseOf(a.skeleton)!;
    const rand = mulberry32(3);
    for (const f of many) randomPose(f, rand);
    pool.write();
    // The buffer made for them goes up whole, once.
    expect(pool.counts()).toMatchObject({ written: 12, writtenBoth: 12, uploadedFloats: (pool.attribute.array as Float32Array).length });
    const h1 = currentHalf(pool);
    const first = a.skeleton.bones.map((_, j) => poolMatrix(pool, h1, baseA, j));
    first.forEach((m, j) => expect(maxDiff(poolMatrix(pool, 1 - h1, baseA, j), m)).toBe(0));

    for (const f of many) randomPose(f, rand);
    const lateBase = pool.attach(late.skeleton)!;
    randomPose(late, rand);
    /** What three writes to the GPU now: the ranges waiting on the attribute, which it takes when it uploads. */
    let uploads = pool.attribute.version;
    const upload = (): { start: number; count: number }[] => {
      if (pool.attribute.version === uploads) return [];
      uploads = pool.attribute.version;
      const out = pool.attribute.updateRanges.map((r) => ({ ...r }));
      pool.attribute.clearUpdateRanges();
      return out;
    };
    const total = (r: readonly { count: number }[]): number => r.reduce((n, x) => n + x.count, 0);
    const capacity = pool.counts().capacity;
    pool.write();
    expect(pool.counts().capacity).toBe(capacity);
    const h2 = currentHalf(pool);
    expect(h2).toBe(1 - h1);
    // The others wrote this half only, in one range; the one new to the pool wrote the other half too.
    expect(pool.counts()).toMatchObject({ written: 13, writtenBoth: 1 });
    const second = upload();
    expect(second.map((r) => r.count).sort((x, y) => y - x)).toEqual([13 * JOINTS * FLOATS, JOINTS * FLOATS]);
    expect(pool.counts().uploadedFloats).toBe(total(second));
    a.skeleton.bones.forEach((bone, j) => {
      expect(maxDiff(poolMatrix(pool, 1 - h2, baseA, j), first[j]!)).toBe(0);
      const now = new THREE.Matrix4().multiplyMatrices(bone.matrixWorld, a.skeleton.boneInverses[j]!);
      expect(maxDiff(poolMatrix(pool, h2, baseA, j), now)).toBeLessThan(1e-4);
    });
    late.skeleton.bones.forEach((_, j) => expect(maxDiff(poolMatrix(pool, 0, lateBase, j), poolMatrix(pool, 1, lateBase, j))).toBe(0));

    // A third frame, only some wanted: over this half alone, the others' last pose carried into it.
    for (const f of many) randomPose(f, rand);
    const wanted = new Set(many.slice(0, 4).map((f) => f.skeleton));
    pool.write((s) => wanted.has(s));
    expect(pool.counts()).toMatchObject({ written: 4, writtenBoth: 0 });
    const h3 = currentHalf(pool);
    // `late` already wrote both halves on frame 2 (`bothSame`), so its unchanged other half is skipped here.
    expect(upload()).toEqual([{ start: h3 * capacity * FLOATS + baseA * FLOATS, count: 12 * JOINTS * FLOATS }]);
    const left = pool.baseOf(many[5]!.skeleton)!;
    for (let j = 0; j < JOINTS; j += 1) expect(maxDiff(poolMatrix(pool, h3, left, j), poolMatrix(pool, 1 - h3, left, j))).toBe(0);
    // Left out for longer: nothing more of them is written.
    pool.write((s) => wanted.has(s));
    expect(upload()).toEqual([{ start: currentHalf(pool) * capacity * FLOATS + baseA * FLOATS, count: 4 * JOINTS * FLOATS }]);
    // A character skipped a frame writes both halves when it comes back.
    pool.write();
    expect(pool.counts()).toMatchObject({ written: 13, writtenBoth: 9 });
    pool.dispose();
  });

  it('characters that stand still upload nothing, and one that moves among them its own palette alone', async () => {
    const scene = new THREE.Scene();
    const many = await Promise.all(Array.from({ length: 40 }, () => figure(scene)));
    const pool = new SkinPalettes();
    for (const f of many) pool.attach(f.skeleton);
    const rand = mulberry32(9);
    for (const f of many) randomPose(f, rand);
    pool.write();
    pool.attribute.clearUpdateRanges();
    // The first write filled both halves: nobody moves, nothing goes up, though every palette is looked at.
    for (let i = 0; i < 3; i += 1) {
      const version = pool.attribute.version;
      pool.write();
      expect(pool.counts()).toMatchObject({ written: 40, writtenBoth: 0, uploadedFloats: 0 });
      expect(pool.attribute.version).toBe(version);
      expect(pool.attribute.updateRanges).toEqual([]);
    }
    // Two far apart in the buffer move: their palettes alone, this half now and the other one the frame after.
    const [near, far] = [many[2]!, many[37]!];
    randomPose(near, rand);
    randomPose(far, rand);
    for (let i = 0; i < 2; i += 1) {
      pool.write();
      const half = currentHalf(pool) * pool.counts().capacity;
      expect(pool.attribute.updateRanges).toEqual([near, far].map((f) => ({ start: (half + pool.baseOf(f.skeleton)!) * FLOATS, count: JOINTS * FLOATS })));
      expect(pool.counts().uploadedFloats).toBe(2 * JOINTS * FLOATS);
      pool.attribute.clearUpdateRanges();
    }
    pool.write();
    expect(pool.counts().uploadedFloats).toBe(0);
    pool.dispose();
  });

  it('past the device limit a character is counted alone; the pool grows to the limit and its bytes read under sceneObjects', async () => {
    const scene = new THREE.Scene();
    const figures = await Promise.all(Array.from({ length: 4 }, () => figure(scene)));
    const before = residentBytes.read().sceneObjects ?? 0;
    // Room for 2.5 characters a half: two fit, the third does not.
    const perHalf = Math.floor(2.5 * JOINTS);
    const pool = new SkinPalettes({ maxStorageBufferBindingSize: perHalf * 2 * 64, maxBufferSize: 1 << 30 });
    expect(pool.attach(figures[0]!.skeleton)).not.toBeNull();
    expect(pool.attach(figures[1]!.skeleton)).not.toBeNull();
    expect(pool.attach(figures[2]!.skeleton)).toBeNull();
    expect(pool.isAlone(figures[2]!.skeleton)).toBe(true);
    expect(pool.counts()).toMatchObject({ characters: 2, alone: 1 });
    expect(pool.counts().capacity).toBeLessThanOrEqual(perHalf);
    expect(pool.bytes()).toBe(pool.counts().capacity * 2 * 64);
    expect((residentBytes.read().sceneObjects ?? 0) - before).toBe(pool.bytes());
    pool.write();
    expect(pool.counts().written).toBe(2);
    // One leaves: the one alone may come on.
    pool.detach(figures[0]!.skeleton);
    expect(pool.attach(figures[2]!.skeleton)).not.toBeNull();
    expect(pool.isAlone(figures[2]!.skeleton)).toBe(false);
    expect(pool.counts()).toMatchObject({ characters: 2, alone: 0 });
    pool.dispose();
    expect(residentBytes.read().sceneObjects ?? 0).toBe(before);
  });
});
