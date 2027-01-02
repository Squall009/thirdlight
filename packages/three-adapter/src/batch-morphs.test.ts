/**
 * Morph targets of characters drawn together:
 *
 * - the pool holds the weights at work, each with its target's number, and no others;
 * - a vertex and its normal moved by the JS form of the shader's arithmetic, then skinned, are where three's own
 *   morphing and skinning put them, whatever the weights, in this frame and in the last;
 * - a character's lists of weights come and go with its meshes, and those of a face held still upload nothing;
 * - meshes that draw the same vertices read one texture, which goes with the last of them;
 * - targets a batch does not morph by (absolute ones, colours, more than a texture holds) are refused.
 */
import { mulberry32, residentBytes } from '@thirdlight/shared';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { morphedFromPool, morphMatrices, morphsInBatch, morphTableOf, writeMorphs } from './batch-morphs';
import { MATRIX_FLOATS, skinnedFromPool } from './skin-draw';
import { SkinPalettes } from './skin-palettes';

const VERTICES = 60;
const BONES = 5;

/** `n` random numbers from -`to` to `to`. */
const random = (rand: () => number, n: number, to: number): Float32Array => Float32Array.from({ length: n }, () => (rand() * 2 - 1) * to);
const threes = (rand: () => number, to: number): THREE.BufferAttribute => new THREE.BufferAttribute(random(rand, VERTICES * 3, to), 3);

/** Vertices strewn about, each carried by four bones, with `targets` morph targets (`normals`: that turn those as well). */
function headGeometry(rand: () => number, targets: number, normals: boolean): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', threes(rand, 1));
  g.setAttribute('normal', threes(rand, 1));
  g.setAttribute('skinIndex', new THREE.BufferAttribute(Uint16Array.from({ length: VERTICES * 4 }, () => Math.floor(rand() * BONES)), 4));
  const weights = new THREE.BufferAttribute(Float32Array.from({ length: VERTICES * 4 }, () => rand()), 4);
  for (let v = 0; v < VERTICES; v += 1) {
    const all = [0, 1, 2, 3].reduce((n, k) => n + weights.getComponent(v, k), 0);
    for (let k = 0; k < 4; k += 1) weights.setComponent(v, k, weights.getComponent(v, k) / all);
  }
  g.setAttribute('skinWeight', weights);
  g.morphTargetsRelative = true;
  g.morphAttributes.position = Array.from({ length: targets }, () => threes(rand, 0.1));
  if (normals) g.morphAttributes.normal = Array.from({ length: targets }, () => threes(rand, 0.5));
  return g;
}

/** A skinned mesh of `geometry` on a chain of bones of its own. */
function headOf(geometry: THREE.BufferGeometry): THREE.SkinnedMesh {
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial());
  const chain = Array.from({ length: BONES }, () => new THREE.Bone());
  chain.forEach((b, i) => (i === 0 ? mesh : chain[i - 1]!).add(b));
  mesh.bind(new THREE.Skeleton(chain));
  return mesh;
}

describe('the weights of morph targets in the pool', () => {
  it('are those that are not 0, each with its target\'s number, and a change is told', () => {
    const floats = new Float32Array(32).fill(9);
    const list = (): number[] => [...floats.subarray(16, 16 + 4 + 2 * floats[16]!)];
    expect(writeMorphs([0, 0.5, 0, 0.25], floats, 16)).toBe(true);
    expect(list()).toEqual([2, 9, 9, 9, 1, 0.5, 3, 0.25]);
    expect(writeMorphs([0, 0.5, 0, 0.25], floats, 16)).toBe(false);
    // One fewer at work: what lies past the last of them is no one's.
    expect(writeMorphs([0, 0.5, 0, 0], floats, 16)).toBe(true);
    expect(list()).toEqual([1, 9, 9, 9, 1, 0.5]);
    expect(writeMorphs([0, 0, 0, 0], floats, 16)).toBe(true);
    expect(list()).toEqual([0, 9, 9, 9]);
    // Nothing before its place is touched.
    expect([...floats.subarray(0, 16)]).toEqual(new Array(16).fill(9));
  });

  it('fit in the matrices kept for them with every target at work', () => {
    for (const targets of [1, 5, 6, 7, 52, 200]) {
      const room = morphMatrices(targets) * MATRIX_FLOATS;
      const floats = new Float32Array(room + 1).fill(9);
      writeMorphs(Array.from({ length: targets }, (_, t) => t + 1), floats, 0);
      expect(floats[0]).toBe(targets);
      expect(floats[4 + 2 * targets - 1]).toBe(targets);
      expect(floats[room]).toBe(9);
      expect(room - (4 + 2 * targets)).toBeLessThan(MATRIX_FLOATS);
    }
  });

  it('come and go with the character\'s meshes, and those of a face held still upload nothing', () => {
    const rand = mulberry32(5);
    const [mesh, other] = [headOf(headGeometry(rand, 9, false)), headOf(headGeometry(rand, 2, false))];
    const pool = new SkinPalettes();
    const { skeleton, morphTargetInfluences: face } = mesh;
    const hat = [0.5, 0];
    pool.attach(skeleton, [face!]);
    pool.attach(other.skeleton, [other.morphTargetInfluences!]);
    expect(pool.counts()).toMatchObject({ characters: 2, used: 2 * BONES + morphMatrices(9) + morphMatrices(2) });
    const [base, faceBase] = [pool.baseOf(skeleton), pool.morphBaseOf(face!)];
    expect(new Set([base, faceBase, pool.baseOf(other.skeleton), pool.morphBaseOf(other.morphTargetInfluences!)]).size).toBe(4);
    const uploaded = (): number => {
      pool.write();
      pool.attribute.clearUpdateRanges();
      return pool.counts().uploadedFloats;
    };
    uploaded();
    expect(uploaded()).toBe(0);
    // A smile: its list, this frame and in the other half the next, then no more.
    face![3] = 0.7;
    expect([uploaded(), uploaded(), uploaded()]).toEqual([morphMatrices(9) * MATRIX_FLOATS, morphMatrices(9) * MATRIX_FLOATS, 0]);
    // A hat is put on: the bones and the face stay where they are.
    pool.attach(skeleton, [face!, hat]);
    expect([pool.baseOf(skeleton), pool.morphBaseOf(face!)]).toEqual([base, faceBase]);
    expect(pool.morphBaseOf(hat)).not.toBeNull();
    const hatBase = pool.morphBaseOf(hat)!;
    // And off again: its place is the next one's.
    pool.attach(skeleton, [face!]);
    expect(pool.morphBaseOf(hat)).toBeNull();
    pool.attach(other.skeleton, [other.morphTargetInfluences!, hat]);
    expect(pool.morphBaseOf(hat)).toBe(hatBase);
    pool.detach(skeleton);
    expect(pool.morphBaseOf(face!)).toBeNull();
    expect(pool.counts()).toMatchObject({ characters: 1, used: BONES + 2 * morphMatrices(2) });
    pool.detach(other.skeleton);
    expect(pool.counts()).toMatchObject({ characters: 0, used: 0, bytes: 0 });
    pool.dispose();
  });
});

describe('a vertex moved by the pool\'s weights', () => {
  it('is where three\'s own morphing and skinning put it, its normal too, in this frame and in the last', () => {
    const rand = mulberry32(11);
    const pool = new SkinPalettes();
    const heads = [headOf(headGeometry(rand, 4, true)), headOf(headGeometry(rand, 9, false)), headOf(headGeometry(rand, 30, true))];
    for (const h of heads) pool.attach(h.skeleton, [h.morphTargetInfluences!]);
    const pose = (): void => {
      for (const h of heads) {
        h.position.set(rand() * 10, rand(), rand() * 10);
        h.skeleton.bones.forEach((b) => b.rotation.set(rand(), rand(), rand()));
        // A few of them at work, as a face has them; below 0 and above 1 too.
        h.morphTargetInfluences!.forEach((_, t, w) => void (w[t] = rand() < 0.4 ? rand() * 1.5 - 0.25 : 0));
        h.updateMatrixWorld(true);
      }
      pool.write();
    };
    interface Vertex { readonly place: THREE.Vector3; readonly normal: THREE.Vector3 }
    const threes = (h: THREE.SkinnedMesh): Vertex[] => {
      h.skeleton.update();
      return Array.from({ length: VERTICES }, (_, v) => {
        const normal = new THREE.Vector3().fromBufferAttribute(h.geometry.getAttribute('normal'), v);
        (h.geometry.morphAttributes.normal ?? []).forEach((d, t) => normal.addScaledVector(new THREE.Vector3().fromBufferAttribute(d, v), h.morphTargetInfluences![t]!));
        return { place: h.getVertexPosition(v, new THREE.Vector3()).applyMatrix4(h.matrixWorld), normal };
      });
    };
    const pooled = (h: THREE.SkinnedMesh, previous: boolean): Vertex[] => {
      const { geometry: g } = h;
      const of = (name: string, v: number): number[] => [0, 1, 2, 3].map((k) => g.getAttribute(name).getComponent(v, k));
      const floats = pool.attribute.array as Float32Array;
      return Array.from({ length: VERTICES }, (_, v) => {
        const [place, normal] = ['position', 'normal'].map((name) => new THREE.Vector3().fromBufferAttribute(g.getAttribute(name), v)) as [THREE.Vector3, THREE.Vector3];
        morphedFromPool(floats, pool.frameValue, pool.morphBaseOf(h.morphTargetInfluences!)!, morphTableOf(g)!, v, previous, place, normal);
        return { place: skinnedFromPool(floats, pool.frameValue, pool.baseOf(h.skeleton)!, of('skinIndex', v), of('skinWeight', v), h.bindMatrix, place, previous, new THREE.Vector3()), normal };
      });
    };
    const apart = (a: readonly Vertex[], b: readonly Vertex[]): number => Math.max(...a.map((x, v) => Math.max(x.place.distanceTo(b[v]!.place), x.normal.distanceTo(b[v]!.normal))));
    pose();
    let last = heads.map(threes);
    for (let frame = 0; frame < 3; frame += 1) {
      pose();
      const now = heads.map(threes);
      heads.forEach((h, i) => {
        // The targets are kept as half floats: 11 bits of each movement, some twelve of them at once.
        expect(apart(pooled(h, false), now[i]!)).toBeLessThan(2e-3);
        expect(apart(pooled(h, true), last[i]!)).toBeLessThan(2e-3);
        // The two frames are told apart by far more.
        expect(apart(now[i]!, last[i]!)).toBeGreaterThan(0.1);
      });
      last = now;
    }
    pool.dispose();
  });
});

describe('where a geometry\'s morph targets move its vertices', () => {
  /** The bytes counted under the scene's objects. */
  const counted = (): number => residentBytes.read().sceneObjects ?? 0;

  it('is one texture for all that draw the same vertices, gone with the last of them', () => {
    const before = counted();
    const full = headGeometry(mulberry32(3), 6, true);
    // A coarser level: triangles of its own over the same vertices.
    const coarse = new THREE.BufferGeometry();
    for (const [name, a] of Object.entries(full.attributes)) coarse.setAttribute(name, a);
    Object.assign(coarse.morphAttributes, { position: [...full.morphAttributes.position!], normal: [...full.morphAttributes.normal!] });
    coarse.morphTargetsRelative = true;
    coarse.setIndex([0, 1, 2]);
    const other = headGeometry(mulberry32(4), 6, true);
    const table = morphTableOf(full)!;
    expect(morphTableOf(coarse)).toBe(table);
    expect(morphTableOf(full)).toBe(table);
    expect(morphTableOf(other)).not.toBe(table);
    expect(table).toMatchObject({ perVertex: 2, perTarget: 2 * VERTICES });
    const bytes = [table, morphTableOf(other)!].reduce((n, t) => n + (t.texture.image.data as Uint16Array).byteLength, 0);
    expect(counted() - before).toBe(bytes);
    let gone = 0;
    table.texture.addEventListener('dispose', () => void (gone += 1));
    full.dispose();
    expect([gone, morphTableOf(coarse) === table]).toEqual([0, true]);
    coarse.dispose();
    expect(gone).toBe(1);
    other.dispose();
    expect(counted()).toBe(before);
    // Drawn again after all: a texture of its own.
    expect(morphTableOf(full)).not.toBe(table);
    full.dispose();
    expect(counted()).toBe(before);
  });

  it('is refused for targets no batch morphs by', () => {
    const made = (change: (g: THREE.BufferGeometry) => void): THREE.BufferGeometry => {
      const g = headGeometry(mulberry32(3), 4, false);
      change(g);
      return g;
    };
    const huge = (count: number): ((g: THREE.BufferGeometry) => void) => (g) => void Object.assign(g.getAttribute('position'), { count });
    const refused = {
      'no targets': made((g) => void delete g.morphAttributes.position),
      'absolute targets': made((g) => void (g.morphTargetsRelative = false)),
      'colours': made((g) => void (g.morphAttributes.color = [threes(mulberry32(1), 1)])),
      'more than a texture holds': made(huge(4_300_000)),
    };
    for (const [why, g] of Object.entries(refused)) expect([why, morphsInBatch(g), morphTableOf(g)]).toEqual([why, false, null]);
    expect(morphsInBatch(made(huge(4_100_000)))).toBe(true);
    // Targets that turn the normals alone.
    const turned = made((g) => Object.assign(g.morphAttributes, { position: [], normal: g.morphAttributes.position }));
    expect(morphTableOf(turned)).toMatchObject({ perVertex: 2 });
    turned.dispose();
  });

  it('skips uploading unchanged other-half copies when both halves already match', () => {
    const rand = mulberry32(19);
    const mesh = headOf(headGeometry(rand, 4, false));
    const pool = new SkinPalettes();
    const { skeleton, morphTargetInfluences: face } = mesh;
    pool.attach(skeleton, [face!]);
    const write = (pose: boolean): number => {
      pool.write(pose ? () => true : () => false);
      pool.attribute.clearUpdateRanges();
      return pool.counts().uploadedFloats;
    };
    // Frame 1: posed after not being posed on frame 0 -> writes both halves.
    face![0] = 0.25;
    expect(write(true)).toBeGreaterThan(0);
    // Frame 2: unposed -> both halves already match, so 0 floats are uploaded.
    expect(write(false)).toBe(0);
    const floats = pool.attribute.array as Float32Array;
    const halfFloats = pool.counts().capacity * MATRIX_FLOATS;
    const base = pool.morphBaseOf(face!)! * MATRIX_FLOATS;
    const n = morphMatrices(4) * MATRIX_FLOATS;
    expect(floats.slice(base, base + n)).toEqual(floats.slice(halfFloats + base, halfFloats + base + n));

    // Posed on frames 3 and 4 with different weights -> frame 5 unposed must copy frame 4 pose into the other half.
    face![0] = 0.5;
    expect(write(true)).toBeGreaterThan(0);
    face![0] = 0.9;
    expect(write(true)).toBeGreaterThan(0);
    expect(write(false)).toBeGreaterThan(0);
    const floatsAfter = pool.attribute.array as Float32Array;
    expect(floatsAfter.slice(base, base + n)).toEqual(floatsAfter.slice(halfFloats + base, halfFloats + base + n));
    pool.dispose();
  });
});
