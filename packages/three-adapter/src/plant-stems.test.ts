/**
 * What each vertex of a plant's model leans about: its own stem's foot, found from the model's triangles and wind
 * weights, for single flowers, patches of them, parts that are meshes of their own, blades out of one carpet, cards of
 * grass, bushes and what stands beside and under them.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { giveStems, noteLevels, PLANT_STEM_ATTRIBUTE } from './plant-stems';

/** A mesh put together from triangles: `v` adds a vertex (bend weight `w`), `tri` a triangle. */
function drawing(): { v(x: number, y: number, z: number, w: number): number; tri(...corners: number[]): void; mesh(name?: string, weighted?: boolean): THREE.Mesh } {
  const at: number[] = [];
  const colour: number[] = [];
  const index: number[] = [];
  return {
    v: (x, y, z, w) => (at.push(x, y, z), colour.push(w, 0, 0, 1), at.length / 3 - 1),
    tri: (...corners) => void index.push(...corners),
    mesh: (name = '', weighted = true) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
      if (weighted) g.setAttribute('color', new THREE.Float32BufferAttribute(colour, 4));
      g.setIndex(index);
      const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial());
      m.name = name;
      return m;
    },
  };
}
type Drawing = ReturnType<typeof drawing>;

/** A stem of `h` metres from (x, z), its tip `lean` beside it: two root vertices, a middle and a tip. */
function stem(d: Drawing, x: number, z: number, h: number, lean = 0.08): void {
  const [a, b, m, t] = [d.v(x - 0.01, 0, z, 0), d.v(x + 0.01, 0, z, 0), d.v(x + lean / 2, h / 2, z, 0.5), d.v(x + lean, h, z, 0.95)];
  d.tri(a!, b!, m!);
  d.tri(b!, m!, t!);
}

/** A flower's head as a part of its own round the tip of {@link stem}: every vertex the same weight. */
function head(d: Drawing, x: number, z: number, h: number, lean = 0.08): number[] {
  const middle = d.v(x + lean, h, z, 0.95);
  const rim = [0, 1, 2, 3, 4, 5].map((k) => d.v(x + lean + Math.cos((k * Math.PI) / 3) * 0.06, h + (k % 2) * 0.03, z + Math.sin((k * Math.PI) / 3) * 0.06, 0.95));
  rim.forEach((r, k) => d.tri(middle, r, rim[(k + 1) % 6]!));
  return [middle, ...rim];
}

/** The stems a mesh's vertices got: foot and how high it stands, rounded to a centimetre. */
function stemsOn(mesh: THREE.Mesh): string[] {
  giveStems(mesh.geometry);
  const a = mesh.geometry.getAttribute(PLANT_STEM_ATTRIBUTE);
  const cm = (v: number): number => Math.round(v * 100) / 100 + 0;
  return Array.from({ length: a.count }, (_, i) => `${cm(a.getX(i))} ${cm(a.getY(i))} ${cm(a.getZ(i))} ${cm(a.getW(i))}`);
}

describe('the stems of a plant model', () => {
  it('a patch of flowers: every vertex has the foot of its own flower, its separate head and petals too', () => {
    const d = drawing();
    const flowers = [[-0.5, 0.1, 0.5], [0, 0, 0.4], [0.45, -0.2, 0.6]] as const;
    for (const [x, z, h] of flowers) stem(d, x, z, h);
    for (const [x, z, h] of flowers) head(d, x, z, h);
    const got = stemsOn(d.mesh());
    flowers.forEach(([x, z, h], k) => {
      // The head stands a little over the tip: the stem is as high as all it carries.
      const want = `${x} 0 ${z} ${Math.round((h + 0.03) * 100) / 100}`;
      expect(new Set(got.slice(k * 4, k * 4 + 4))).toEqual(new Set([want]));
      expect(new Set(got.slice(12 + k * 7, 12 + k * 7 + 7))).toEqual(new Set([want]));
    });
  });

  it('heads that are a mesh of their own, turned and scaled in the file, stand on the stems of the other mesh', () => {
    const stalks = drawing();
    stem(stalks, 0.3, 0, 0.5);
    stem(stalks, -0.3, 0, 0.5);
    const heads = drawing();
    // The file has them in centimetres, lying on their side.
    const node = new THREE.Object3D();
    node.scale.setScalar(0.01);
    node.rotation.x = -Math.PI / 2;
    node.updateMatrix();
    const toNode = node.matrix.clone().invert();
    const flat = drawing();
    head(flat, 0.3, 0, 0.5);
    head(flat, -0.3, 0, 0.5);
    const p = flat.mesh().geometry.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const q = new THREE.Vector3().fromBufferAttribute(p as THREE.BufferAttribute, i).applyMatrix4(toNode);
      heads.v(q.x, q.y, q.z, 0.95);
    }
    const index = flat.mesh().geometry.index!;
    for (let i = 0; i < index.count; i += 3) heads.tri(index.getX(i), index.getX(i + 1), index.getX(i + 2));
    const root = new THREE.Group();
    const mesh = heads.mesh();
    node.add(mesh);
    root.add(stalks.mesh(), node);
    noteLevels(root);
    const got = stemsOn(mesh);
    const foot = (i: number): THREE.Vector3 => new THREE.Vector3(...(got[i]!.split(' ').slice(0, 3).map(Number) as [number, number, number])).applyMatrix4(node.matrix);
    expect(foot(0).distanceTo(new THREE.Vector3(0.3, 0, 0))).toBeLessThan(1e-3);
    expect(foot(7).distanceTo(new THREE.Vector3(-0.3, 0, 0))).toBeLessThan(1e-3);
    // As high as it stands, in the mesh's own centimetres.
    expect(Number(got[0]!.split(' ')[3])).toBeCloseTo(53, 0);
  });

  it('blades that grow out of one carpet, or share a root, are stems of their own', () => {
    const d = drawing();
    const carpet = [d.v(-1, 0, -1, 0), d.v(1, 0, -1, 0), d.v(1, 0, 1, 0), d.v(-1, 0, 1, 0)] as const;
    d.tri(carpet[0], carpet[1], carpet[2]);
    d.tri(carpet[0], carpet[2], carpet[3]);
    const blade = (root: number, x: number, z: number): void => d.tri(root, d.v(x + 0.02, 0, z, 0), d.v(x + 0.05, 0.3, z, 1));
    blade(carpet[2], 0.96, 0.98);
    const shared = d.v(0, 0, 0, 0);
    blade(shared, 0.01, 0);
    blade(shared, -0.05, 0);
    const got = stemsOn(d.mesh());
    const tips = [5, 8, 10].map((i) => got[i]!);
    expect(new Set(tips).size).toBe(3);
    for (const t of tips) expect(Number(t.split(' ')[3])).toBeCloseTo(0.3, 5);
  });

  it('a card of grass is a wide stem: it asks as one while it is narrow, its ends for themselves when it is wide', () => {
    const card = (half: number): string[] => {
      const d = drawing();
      const c = [d.v(-half, 0, 0, 0), d.v(half, 0, 0, 0), d.v(half, 0.5, 0, 1), d.v(-half, 0.5, 0, 1)] as const;
      d.tri(c[0], c[1], c[2]);
      d.tri(c[0], c[2], c[3]);
      return stemsOn(d.mesh());
    };
    expect(new Set(card(0.2))).toEqual(new Set(['0 0 0 -0.5']));
    // 1.2 m wide: half of the way out from its middle.
    expect(card(0.6)).toEqual(['-0.3 0 0 -0.5', '0.3 0 0 -0.5', '0.3 0 0 -0.5', '-0.3 0 0 -0.5']);
  });

  it('a bush and what stands under it give way where they are touched; a flower beside it leans on its own stem', () => {
    const d = drawing();
    stem(d, 0, 0, 0.35, 0.02);
    // Leaves all round, each a part of its own, out to 0.8 m.
    for (let k = 0; k < 40; k++) {
      const [a, r] = [k * 2.4, 0.1 + (k / 40) * 0.7];
      const leaf = [d.v(Math.cos(a) * r, 0.3 + r / 2, Math.sin(a) * r, 0.5), d.v(Math.cos(a) * r + 0.05, 0.3 + r / 2, Math.sin(a) * r, 0.6), d.v(Math.cos(a) * r, 0.36 + r / 2, Math.sin(a) * r, 0.6)] as const;
      d.tri(...leaf);
    }
    stem(d, 0.4, 0.2, 0.3);
    stem(d, 1.6, 0, 0.5);
    const mesh = d.mesh();
    const got = stemsOn(mesh);
    const at = mesh.geometry.getAttribute('position');
    const n = at.count;
    // Every vertex of the bush stands over itself, with no stem's height.
    for (let i = 4; i < 4 + 120; i++) expect(got[i]).toBe(`${Math.round(at.getX(i) * 100) / 100 + 0} 0 ${Math.round(at.getZ(i) * 100) / 100 + 0} 0`);
    for (const i of [n - 5, n - 6]) expect(got[i]!.endsWith(' 0')).toBe(true);
    expect(new Set(got.slice(n - 4))).toEqual(new Set(['1.6 0 0 0.5']));
  });

  it('something high above anybody is a crown, its trunk with it', () => {
    const d = drawing();
    stem(d, 0, 0, 2.6, 0.1);
    head(d, 0, 0, 3.4, 0.1);
    expect(stemsOn(d.mesh()).every((s) => s.endsWith(' 0'))).toBe(true);
  });

  it('a model without wind weights: its parts grow from where they come to the ground', () => {
    const d = drawing();
    stem(d, -0.4, 0, 0.5);
    stem(d, 0.4, 0, 0.5);
    const got = stemsOn(d.mesh('', false));
    expect(got[3]).toBe('-0.4 0 0 0.5');
    expect(got[7]).toBe('0.4 0 0 0.5');
    // White vertex colours (no weights at all) say nothing about a root either.
    const white = d.mesh();
    (white.geometry.getAttribute('color') as THREE.BufferAttribute).array.fill(1);
    expect(stemsOn(white)[3]).toBe('-0.4 0 0 0.5');
  });
});

describe('whose stems they are', () => {
  it('each level by its own meshes; a draw over the same vertices shares them, and so does the model', () => {
    const [near, far] = [drawing(), drawing()];
    stem(near, 0.2, 0, 0.5);
    // The far level has one card where the near one has its stem.
    const c = [far.v(-0.3, 0, 0, 0), far.v(0.3, 0, 0, 0), far.v(0.2, 0.5, 0, 0.95)] as const;
    far.tri(...c);
    const root = new THREE.Group();
    const lod = new THREE.LOD();
    lod.addLevel(near.mesh('flower_LOD0'), 0);
    lod.addLevel(far.mesh('flower_LOD1'), 10);
    root.add(lod);
    noteLevels(root);
    const [a, b] = lod.levels.map((l) => l.object as THREE.Mesh) as [THREE.Mesh, THREE.Mesh];
    expect(new Set(stemsOn(a))).toEqual(new Set(['0.2 0 0 0.5']));
    expect(new Set(stemsOn(b))).toEqual(new Set(['0 0 0 -0.5']));
    const draw = new THREE.InstancedBufferGeometry();
    for (const [n, attribute] of Object.entries(a.geometry.attributes)) if (n !== PLANT_STEM_ATTRIBUTE) draw.setAttribute(n, attribute);
    giveStems(draw);
    expect(draw.getAttribute(PLANT_STEM_ATTRIBUTE)).toBe(a.geometry.getAttribute(PLANT_STEM_ATTRIBUTE));
  });

  it('a piece kept alone stands by itself, whatever else its file holds', () => {
    const [flower, bush] = [drawing(), drawing()];
    stem(flower, 0, 0, 0.5);
    // A bush at the same place in the file.
    const c = [bush.v(0, 0, 0, 0), bush.v(0.02, 0, 0, 0), bush.v(0.9, 0.6, 0, 0.8), bush.v(-0.9, 0.6, 0, 0.8)] as const;
    bush.tri(c[0], c[1], c[2]);
    bush.tri(c[0], c[1], c[3]);
    const [a, b] = [flower.mesh('flower'), bush.mesh('bush')];
    const file = new THREE.Group();
    file.add(a, b);
    noteLevels(file);
    const piece = new THREE.Group();
    piece.add(new THREE.Mesh(a.geometry, a.material));
    noteLevels(piece);
    expect(new Set(stemsOn(a))).toEqual(new Set(['0 0 0 0.5']));
  });
});
