/**
 * Static batching — which meshes merge, the merged copy in world space, a
 * member that moves, hides or switches level, mirrored members, dropped ones,
 * the background build and turning it off. Pure three.js scene graph in Node
 * (no renderer): what is drawn is read from the layers and the merged meshes'
 * index.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { BATCH_KEY, BATCHED_LAYER, createAutoBatcher, type AutoBatcherOptions } from './batching';
import { LOD_OWNER_KEY } from './lod-switch';
import { drawOwner } from './isolation-view';
import { castsNear } from './shadow-casters';
import { MERGED_RENDER_ORDER, mergedOwnerOf, mergeLayout, mergeWorldGeometry, OBJECT_FRAME_KEY, STATIC_KEY } from './static-merge';

const camera = (): THREE.PerspectiveCamera => new THREE.PerspectiveCamera(50, 1, 0.1, 1000);

/** A static, batchable mesh at `x` (its own geometry: unique, so instancing leaves it alone). */
function prop(material: THREE.Material, x: number, opts: { scope?: string | null; geometry?: THREE.BufferGeometry; scale?: number } = {}): THREE.Mesh {
  const m = new THREE.Mesh(opts.geometry ?? new THREE.BoxGeometry(1, 1 + x * 0.01, 1), material);
  m.position.set(x, 0, 0);
  if (opts.scale !== undefined) m.scale.set(opts.scale, 1, 1);
  m.userData[BATCH_KEY] = true;
  if (opts.scope !== null) m.userData[STATIC_KEY] = opts.scope ?? 'scene-a';
  m.updateMatrixWorld(true);
  return m;
}

function merged(scene: THREE.Scene): THREE.Mesh[] {
  return scene.children.filter((o): o is THREE.Mesh => (o as THREE.Mesh).isMesh === true && o.name.startsWith('tl-merged:'));
}

/** Triangles a merged mesh draws now. */
const drawn = (m: THREE.Mesh): number => (m.visible ? Math.min(m.geometry.drawRange.count, m.geometry.index!.count) / 3 : 0);
const alone = (m: THREE.Mesh): boolean => m.layers.mask === 1;

function setup(meshes: THREE.Mesh[], options: AutoBatcherOptions = {}): { scene: THREE.Scene; b: ReturnType<typeof createAutoBatcher>; clock: { t: number } } {
  const scene = new THREE.Scene();
  const clock = { t: 0 };
  for (const m of meshes) scene.add(m);
  const b = createAutoBatcher(scene, { now: () => clock.t, ...options });
  for (const m of meshes) b.listed(m);
  return { scene, b, clock };
}

describe('static batching', () => {
  it('merges static meshes of one material into one world-space geometry; the members leave the drawn layer', () => {
    const mat = new THREE.MeshLambertMaterial();
    const a = prop(mat, 0);
    const c = prop(mat, 3, { scale: 2 });
    const { scene, b } = setup([a, c]);
    b.update(camera());
    const [cell, ...rest] = merged(scene);
    expect(rest).toEqual([]);
    expect(cell!.material).toBe(mat);
    expect(drawn(cell!)).toBe(24);
    expect([a, c].map(alone)).toEqual([false, false]);
    expect(a.layers.mask).toBe(1 << BATCHED_LAYER);
    // World space: the second box spans x 2..4 (scale 2 around x = 3).
    cell!.geometry.computeBoundingBox();
    expect(cell!.geometry.boundingBox!.min.x).toBeCloseTo(-0.5);
    expect(cell!.geometry.boundingBox!.max.x).toBeCloseTo(4);
    // Picking goes to the members, and the merged mesh stays out of the batcher's own listing.
    expect(cell!.userData['tlBatch']).toBe(true);
    // Drawn ahead of the other opaque objects (the level's occluder), whose own order is 0.
    expect(cell!.renderOrder).toBe(MERGED_RENDER_ORDER);
    expect(MERGED_RENDER_ORDER).toBeLessThan(0);
    const d = b.diagnostics();
    expect([d.single, d.merging?.cells, d.merging?.merged]).toEqual([0, 1, 2]);
    expect(d.merging!.vertexBytes).toBe(48 * (3 + 3 + 2) * 4);
    expect(d.merging!.indexBytes).toBe(72 * 2);
  });

  it("a cell whose members all draw for one entity carries it: isolating that entity shows the cell", () => {
    const mat = new THREE.MeshLambertMaterial();
    const own = [prop(mat, 0), prop(mat, 2)];
    const one = setup(own, { drawOwner: () => 'layer' });
    one.b.update(camera());
    expect(merged(one.scene).map((c) => [mergedOwnerOf(c), drawOwner(c, () => null)])).toEqual([['layer', 'layer']]);
    const two = setup([prop(mat, 0), prop(mat, 2)], { drawOwner: (m) => (m.position.x === 0 ? 'a' : 'b') });
    two.b.update(camera());
    expect(merged(two.scene).map((c) => mergedOwnerOf(c))).toEqual([null]);
  });

  it('leaves alone what is not static, refused, of another scope, material, layout or frame-reading material', () => {
    const mat = new THREE.MeshLambertMaterial();
    const other = new THREE.MeshLambertMaterial();
    const frame = new THREE.MeshLambertMaterial();
    frame.userData[OBJECT_FRAME_KEY] = true;
    const plain = new THREE.BufferGeometry().setAttribute('position', new THREE.BoxGeometry().getAttribute('position'));
    const meshes = [prop(mat, 0, { scope: null }), prop(mat, 1, { scope: 'scene-b' }), prop(mat, 2), prop(other, 3), prop(mat, 4, { geometry: plain }), prop(frame, 5), prop(frame, 6)];
    const { scene, b } = setup(meshes);
    b.update(camera());
    expect(merged(scene)).toEqual([]);
    expect(meshes.every(alone)).toBe(true);
    expect(b.diagnostics().single).toBe(7);
    expect(mergeLayout(plain)).not.toBe(mergeLayout(meshes[0]!.geometry));
  });

  it('a member that moves leaves the merged draw at once and rejoins where it is after it stays put', () => {
    const mat = new THREE.MeshLambertMaterial();
    const a = prop(mat, 0);
    const c = prop(mat, 3);
    const { scene, b, clock } = setup([a, c]);
    b.update(camera());
    const cell = merged(scene)[0]!;
    const builds = b.diagnostics().merging!.buildsTotal;
    // Within its world cell (a move to another cell joins that cell's draw instead).
    a.position.set(10, 0, 0);
    a.updateMatrixWorld(true);
    b.moved(a);
    clock.t = 10;
    b.update(camera());
    expect(alone(a)).toBe(true);
    expect(drawn(cell)).toBe(12);
    clock.t = 400;
    b.update(camera());
    expect(alone(a)).toBe(true);
    clock.t = 600;
    expect(b.pending()).toBe(true);
    b.update(camera());
    expect(alone(a)).toBe(false);
    expect(drawn(cell)).toBe(24);
    expect(b.diagnostics().merging!.buildsTotal, 'rewritten in place, not built again').toBe(builds);
    expect(cell.geometry.boundingBox!.max.x).toBeCloseTo(10.5);
  });

  it('a hidden member leaves the draw; one that leaves for good goes with the next build', () => {
    const mat = new THREE.MeshLambertMaterial();
    const ms = [0, 2, 4].map((x) => prop(mat, x));
    const { scene, b } = setup(ms);
    b.update(camera());
    const cell = merged(scene)[0]!;
    ms[1]!.visible = false;
    b.touch(ms[1]!);
    b.update(camera());
    expect(drawn(cell)).toBe(24);
    expect(alone(ms[1]!)).toBe(true);
    // Two of three gone: built again without them, then dropped with the last.
    for (const m of ms.slice(0, 2)) {
      b.unlisted(m);
      b.dropped(m);
    }
    b.update(camera());
    expect(merged(scene).length).toBe(1);
    expect(merged(scene)[0]!.geometry.getAttribute('position').count).toBe(24);
    b.unlisted(ms[2]!);
    b.dropped(ms[2]!);
    b.update(camera());
    expect(merged(scene)).toEqual([]);
    expect(b.diagnostics().merging!.slots).toBe(0);
  });

  it('casts where the members it draws now stand, not wherever it reaches', () => {
    const mat = new THREE.MeshLambertMaterial();
    const ms = [0, 25].map((x) => prop(mat, x));
    for (const m of ms) m.castShadow = true;
    const { scene, b } = setup(ms);
    b.update(camera());
    const [cell, ...rest] = merged(scene);
    expect(rest).toEqual([]);
    const casts = (): boolean[] => [0, 12, 25].map((x) => castsNear(cell!, new THREE.Sphere(new THREE.Vector3(x, 0, 0), 3)));
    expect(casts()).toEqual([true, false, true]);
    ms[1]!.visible = false;
    b.touch(ms[1]!);
    b.update(camera());
    expect(casts()).toEqual([true, false, false]);
  });

  it('copies every level of a LOD with its member: a level switch rewrites the index only', () => {
    const mat = new THREE.MeshLambertMaterial();
    const lod = new THREE.LOD();
    const near = prop(mat, 0);
    const far = prop(mat, 0, { geometry: new THREE.BoxGeometry(1, 1, 1, 1, 1, 1) });
    lod.addLevel(near, 0);
    lod.addLevel(far, 20);
    for (const m of [near, far]) m.userData[LOD_OWNER_KEY] = lod;
    lod.updateMatrixWorld(true);
    const other = prop(mat, 5);
    const scene = new THREE.Scene();
    scene.add(near, other);
    const b = createAutoBatcher(scene);
    b.listed(near);
    b.listed(other);
    b.update(camera());
    const cell = merged(scene)[0]!;
    expect(b.diagnostics().merging!.slots).toBe(3);
    expect(cell.geometry.getAttribute('position').count).toBe(72);
    const builds = b.diagnostics().merging!.buildsTotal;
    // The switch: the near level leaves the scene, the far one comes in.
    scene.remove(near);
    b.unlisted(near);
    scene.add(far);
    b.listed(far);
    b.update(camera());
    expect(alone(near)).toBe(true);
    expect(alone(far)).toBe(false);
    expect(drawn(cell)).toBe(24);
    expect(b.diagnostics().merging!.buildsTotal).toBe(builds);
  });

  it('turns the triangles of a mirrored member so its front faces stay front', () => {
    const mat = new THREE.MeshLambertMaterial();
    const g = new THREE.BoxGeometry();
    const a = prop(mat, 0, { geometry: g });
    const c = prop(mat, 3, { geometry: g.clone() });
    c.scale.set(-1, 1, 1);
    c.updateMatrixWorld(true);
    const { scene, b } = setup([a, c]);
    b.update(camera());
    const cell = merged(scene)[0]!;
    const idx = cell.geometry.index!;
    const pos = cell.geometry.getAttribute('position');
    const normal = cell.geometry.getAttribute('normal');
    // Every triangle's winding agrees with its (world) normal.
    const v = (i: number): THREE.Vector3 => new THREE.Vector3().fromBufferAttribute(pos, i);
    for (let t = 0; t < idx.count; t += 3) {
      const [i, j, k] = [idx.getX(t), idx.getX(t + 1), idx.getX(t + 2)];
      const face = v(j).sub(v(i)).cross(v(k).sub(v(i)));
      expect(face.dot(new THREE.Vector3().fromBufferAttribute(normal, i))).toBeGreaterThan(0);
    }
  });

  it('writes what each member holds as three brings it into the world, however its numbers are stored', () => {
    const at = new THREE.Matrix4().compose(new THREE.Vector3(4, -2, 9), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 1.1, -0.4)), new THREE.Vector3(2, 0.5, -1.5));
    const plain = new THREE.TorusKnotGeometry(1, 0.3, 24, 6);
    plain.computeTangents();
    // The same with its positions and directions as whole numbers, and with its places and directions woven into one array.
    const whole = plain.clone();
    const unit = plain.clone().scale(0.5, 0.5, 0.5);
    for (const name of ['position', 'normal', 'tangent']) {
      const a = (name === 'position' ? unit : plain).getAttribute(name);
      whole.setAttribute(name, new THREE.BufferAttribute(new Int16Array(a.count * a.itemSize).map((_, i) => Math.round(a.array[i]! * 32767)), a.itemSize, true));
    }
    const woven = plain.clone();
    const data = new THREE.InterleavedBuffer(new Float32Array(plain.getAttribute('position').count * 10), 10);
    let from = 0;
    for (const name of ['position', 'normal', 'tangent']) {
      const a = plain.getAttribute(name);
      const own = new THREE.InterleavedBufferAttribute(data, a.itemSize, from);
      for (let i = 0; i < a.count; i += 1) for (let k = 0; k < a.itemSize; k += 1) own.setComponent(i, k, a.getComponent(i, k));
      woven.setAttribute(name, own);
      from += a.itemSize;
    }
    for (const g of [plain, whole, woven]) {
      const got = mergeWorldGeometry([{ geometry: g, matrixWorld: at }]);
      const want = new THREE.BufferGeometry();
      for (const name of ['position', 'normal', 'tangent']) {
        const a = g.getAttribute(name);
        want.setAttribute(name, new THREE.BufferAttribute(new Float32Array(a.count * a.itemSize).map((_, i) => a.getComponent(Math.floor(i / a.itemSize), i % a.itemSize)), a.itemSize));
      }
      want.applyMatrix4(at);
      want.computeBoundingBox();
      want.computeBoundingSphere();
      for (const name of ['position', 'normal', 'tangent']) {
        // (A mirroring matrix turns the bitangent's side: three leaves that to the shader.)
        const side = name === 'tangent' ? -1 : 1;
        const w = want.getAttribute(name);
        const far = Math.max(...Array.from(got.getAttribute(name).array, (v, i) => Math.abs(v - (i % w.itemSize === 3 ? side : 1) * w.array[i]!)));
        expect([name, far < 1e-6]).toEqual([name, true]);
      }
      expect(got.boundingBox!.min.distanceTo(want.boundingBox!.min) + got.boundingBox!.max.distanceTo(want.boundingBox!.max)).toBeLessThan(1e-5);
      expect(got.boundingSphere!.center.distanceTo(want.boundingSphere!.center) + Math.abs(got.boundingSphere!.radius - want.boundingSphere!.radius)).toBeLessThan(1e-5);
    }
  });

  it('a cell built again takes along what it holds of members that stayed as they were, and writes the others', () => {
    const mat = new THREE.MeshLambertMaterial();
    const [stays, changed, moved] = [0, 2, 4].map((x) => prop(mat, x)) as [THREE.Mesh, THREE.Mesh, THREE.Mesh];
    const { scene, b, clock } = setup([stays, changed, moved]);
    b.update(camera());
    const count = stays.geometry.getAttribute('position').count;
    /** Where the cell draws a member: the middle of its vertices, by its place among them. */
    const middles = (): number[] => {
      const p = merged(scene)[0]!.geometry.getAttribute('position');
      return Array.from({ length: p.count / count }, (_, k) => {
        let sum = 0;
        for (let i = 0; i < count; i += 1) sum += p.getX(k * count + i);
        return Math.round((sum / count) * 100) / 100;
      });
    };
    expect(middles()).toEqual([0, 2, 4]);
    // One member's own positions are gone (nobody asks for them again), another's are other ones and say so, the third stands elsewhere.
    stays.geometry.getAttribute('position').array.fill(77);
    const other = changed.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < count; i += 1) other.setX(i, other.getX(i) + 0.5);
    other.needsUpdate = true;
    moved.position.x = 5;
    moved.updateMatrixWorld(true);
    b.update(camera());
    clock.t += 1000;
    const joins = prop(mat, 8);
    scene.add(joins);
    b.listed(joins);
    for (let i = 0; i < 3; i += 1) b.update(camera());
    expect(middles()).toEqual([0, 2.5, 5, 8]);
    expect([stays, changed, moved, joins].some(alone)).toBe(false);
  });

  it('in a run merges the level before its first frame, and spreads later rebuilds (a dig, a streamed chunk) over frames within the budget', () => {
    const mat = new THREE.MeshLambertMaterial();
    // Three squares far apart, two members each; every clock read takes 5 ms (a build is never free).
    const ms = [0, 2, 300, 302, 600, 602].map((x) => prop(mat, x));
    const scene = new THREE.Scene();
    let t = 0;
    for (const m of ms) scene.add(m);
    const b = createAutoBatcher(scene, { now: () => (t += 5), merging: 'load' });
    for (const m of ms) b.listed(m);
    b.update(camera());
    expect(merged(scene).length).toBe(3);
    expect(ms.some(alone)).toBe(false);
    // A member joins each square: one frame rebuilds no more than its budget allows; the rest follow in later frames.
    const late = [4, 304, 604].map((x) => prop(mat, x));
    for (const m of late) {
      scene.add(m);
      b.listed(m);
    }
    b.update(camera());
    b.update(camera());
    expect(late.filter(alone).length).toBeGreaterThan(0);
    for (let i = 0; i < 6; i++) b.update(camera());
    expect(late.some(alone)).toBe(false);
    expect(b.pending()).toBe(false);
  });

  it('in the background copies a cell whose members keep coming ever more rarely, and is whole soon after the last', () => {
    const mat = new THREE.MeshLambertMaterial();
    const ms = [0, 2].map((x) => prop(mat, x));
    const { scene, b } = setup(ms, { merging: 'background' });
    const built = (): number => b.diagnostics().merging!.buildsTotal;
    // One more every third frame: each time the cell would have had its frame of rest.
    for (let i = 0; i < 300; i += 1) {
      if (i % 3 === 0 && i > 0) {
        ms.push(prop(mat, 3 + (i % 20)));
        scene.add(ms.at(-1)!);
        b.listed(ms.at(-1)!);
      }
      b.update(camera());
    }
    expect(built()).toBeLessThanOrEqual(3);
    for (let i = 0; i < 40; i += 1) b.update(camera());
    expect(ms.some(alone)).toBe(false);
    expect(built()).toBeLessThanOrEqual(4);
  });

  it('builds in the background a frame after its members arrive, drawing them alone meanwhile; off draws everything alone', () => {
    const mat = new THREE.MeshLambertMaterial();
    const ms = [0, 2].map((x) => prop(mat, x));
    const { scene, b } = setup(ms, { merging: 'background' });
    b.update(camera());
    expect(merged(scene)).toEqual([]);
    expect(ms.every(alone)).toBe(true);
    expect(b.pending()).toBe(true);
    b.update(camera());
    expect(merged(scene).length).toBe(1);
    expect(ms.some(alone)).toBe(false);
    expect(b.pending()).toBe(false);
    b.setEnabled(false);
    expect(merged(scene)).toEqual([]);
    expect(ms.every(alone)).toBe(true);
    const off = setup([0, 2].map((x) => prop(mat, x)), { merging: 'off' });
    off.b.update(camera());
    expect(merged(off.scene)).toEqual([]);
    expect(off.b.diagnostics().merging).toBeUndefined();
  });
});
