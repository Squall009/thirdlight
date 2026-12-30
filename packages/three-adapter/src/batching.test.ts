/**
 * Automatic instancing — grouping keys, what stays single, the
 * instance matrices, per-object overrides leaving a group, and restore.
 * Pure three.js scene graph in Node (no renderer): what is drawn is read from
 * the layers and the instanced meshes.
 */
import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { pageFlagOn } from '@thirdlight/shared';

import { INSTANCE_MATRIX_ATTRIBUTE } from './attribute-instancing';
import { BATCH_KEY, BATCHED_LAYER, BATCHING_URL_PARAM, batchCapacity, batchKey, batchKeyParts, batchRefusal, BATCH_DETAILED_TRIANGLES, createAutoBatcher, instanceCapacity, markBatchable, splitsByCell, triangleCount, unitBoxGeometry } from './batching';
import { batchMembersOf } from './batch-members';
import { LAST_PLACES_KEY, type LastPlaces } from './last-places';
import { addBoxLightmapUv } from './lightmaps';
import { OVERRIDES_KEY } from './material-graph';
import { installMotionVectors } from './motion-vectors';
import { OCCLUDER_EARLY_RENDER_ORDER } from './occluders';
import { ROOM_VERTEX_KEYS } from './light-layers';
import { rowsRenderer } from './sprite-rows-fixture';
import { OBJECT_FRAME_KEY, STATIC_KEY } from './static-merge';
import { hearObject, type MoveHearer } from './object-news';
import { CullView, ViewCuller } from './view-cull';

const camera = (): THREE.PerspectiveCamera => {
  const c = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
  c.position.set(0, 0, 20);
  return c;
};

/** A batch as drawn — a plain mesh whose geometry carries instance-matrix columns. */
interface BatchView {
  readonly mesh: THREE.Mesh;
  /** Instances drawn. */
  readonly count: number;
  /** Slots. */
  readonly capacity: number;
  /** The instance buffer's upload version. */
  readonly version: number;
  getMatrixAt(i: number, m: THREE.Matrix4): void;
  /** Whether it draws `g` (the source geometry's attributes, shared). */
  draws(g: THREE.BufferGeometry): boolean;
}

function batchesOf(scene: THREE.Scene): BatchView[] {
  const out: BatchView[] = [];
  scene.traverse((o) => {
    if (o.userData['tlBatch'] !== true) return;
    const mesh = o as THREE.Mesh;
    const geometry = mesh.geometry as THREE.InstancedBufferGeometry;
    const column = geometry.getAttribute(`${INSTANCE_MATRIX_ATTRIBUTE}0`) as THREE.InterleavedBufferAttribute | undefined;
    // (A merged cell is marked as a batch is.)
    if (column === undefined) return;
    out.push({
      mesh,
      count: geometry.instanceCount,
      capacity: column.data.count,
      version: column.data.version,
      getMatrixAt: (i, m) => void m.fromArray(column.data.array as Float32Array, i * 16),
      draws: (g) => geometry.getAttribute('position') === g.getAttribute('position') && geometry.index === g.index,
    });
  });
  return out;
}

const drawnAlone = (m: THREE.Mesh): boolean => m.layers.mask === 1;

/** A batcher told about every object already in the scene (the render graph tells it in the adapter). */
function batcherOf(scene: THREE.Scene, options?: Parameters<typeof createAutoBatcher>[1]): ReturnType<typeof createAutoBatcher> {
  const b = createAutoBatcher(scene, options);
  for (const o of scene.children) b.listed(o);
  return b;
}

/** What a frame did: its regroups and member matrix copies. */
const work = (b: ReturnType<typeof createAutoBatcher>): [number, number] => [b.diagnostics().regroups, b.diagnostics().matrixCopies];

describe('batch keys', () => {
  it('group by draw geometry, material and shadow flags', () => {
    const g = new THREE.BoxGeometry();
    const a = new THREE.MeshLambertMaterial();
    const b = new THREE.MeshLambertMaterial();
    const mk = (mat: THREE.Material, cast = true): THREE.Mesh => {
      const m = new THREE.Mesh(g, mat);
      m.castShadow = cast;
      m.userData[BATCH_KEY] = true;
      return m;
    };
    const key = (m: THREE.Mesh): string => batchKey(batchKeyParts(m)!, null, 64);
    expect(key(mk(a))).toBe(key(mk(a)));
    expect(key(mk(a))).not.toBe(key(mk(b)));
    expect(key(mk(a))).not.toBe(key(mk(a, false)));
    // A cell only for detailed geometry, and it separates far objects.
    expect(batchKey(batchKeyParts(mk(a))!, [1, 1, 1], 64)).not.toBe(batchKey(batchKeyParts(mk(a))!, [100, 1, 1], 64));
    expect(batchKey(batchKeyParts(mk(a))!, [1, 1, 1], 64)).toBe(batchKey(batchKeyParts(mk(a))!, [60, 2, 3], 64));
  });

  it('a skinned member leaves the world cell out; static detailed geometry still splits by it', () => {
    // 2,048 triangles: detailed by the default threshold.
    const g = new THREE.SphereGeometry(1, 64, 32);
    expect(triangleCount(g)).toBeGreaterThanOrEqual(BATCH_DETAILED_TRIANGLES);
    const mat = new THREE.MeshLambertMaterial();
    const m = new THREE.Mesh(g, mat);
    m.userData[BATCH_KEY] = true;
    const fixed = batchKeyParts(m)!;
    expect(fixed.skinned).toBe(false);
    const worn = { ...fixed, skinned: true };
    const near: [number, number, number] = [1, 1, 1];
    const far: [number, number, number] = [100, 1, -300];
    expect(splitsByCell(fixed, triangleCount(g), BATCH_DETAILED_TRIANGLES)).toBe(true);
    expect(splitsByCell(worn, triangleCount(g), BATCH_DETAILED_TRIANGLES)).toBe(false);
    expect(batchKey(fixed, near, 64)).not.toBe(batchKey(fixed, far, 64));
    expect(batchKey(worn, near, 64)).toBe(batchKey(worn, far, 64));
    expect(batchKey(worn, near, 64)).toBe(batchKey(worn, null, 64));
    // A skinned draw is its own program: never grouped with the same geometry drawn rigid.
    expect(batchKey(worn, null, 64)).not.toBe(batchKey(fixed, null, 64));
    // Small geometry splits by no cell either way.
    expect(splitsByCell(fixed, BATCH_DETAILED_TRIANGLES - 1, BATCH_DETAILED_TRIANGLES)).toBe(false);
  });

  it('a box hint draws the shared unit box scaled by its size', () => {
    const unit = unitBoxGeometry(addBoxLightmapUv);
    expect(unit.getAttribute('uv1')).toBeDefined();
    const mat = new THREE.MeshLambertMaterial();
    const m1 = new THREE.Mesh(new THREE.BoxGeometry(2, 3, 4), mat);
    const m2 = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 5), mat);
    m1.userData[BATCH_KEY] = { geometry: unit, scale: [2, 3, 4] };
    m2.userData[BATCH_KEY] = { geometry: unit, scale: [1, 1, 5] };
    expect(batchKey(batchKeyParts(m1)!, null, 64)).toBe(batchKey(batchKeyParts(m2)!, null, 64));
    expect(batchKeyParts(m1)!.geometry).toBe(unit);
  });

  it('refuses what cannot share one draw', () => {
    const g = new THREE.BoxGeometry();
    const mk = (mat: THREE.Material | THREE.Material[]): THREE.Mesh => {
      const m = new THREE.Mesh(g, mat);
      m.userData[BATCH_KEY] = true;
      return m;
    };
    expect(batchRefusal(new THREE.Mesh(g, new THREE.MeshBasicMaterial()))).toBe('not marked');
    expect(batchRefusal(mk(new THREE.MeshBasicMaterial({ transparent: true })))).toBe('transparent');
    expect(batchRefusal(mk([new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial()]))).toBe('several materials');
    const ordered = mk(new THREE.MeshBasicMaterial());
    ordered.renderOrder = 3;
    expect(batchRefusal(ordered)).toBe('render order');
    // An early occluder merges only when static (a merged cell draws at that order); one lit per vertex by rooms never.
    const early = mk(new THREE.MeshBasicMaterial());
    early.renderOrder = OCCLUDER_EARLY_RENDER_ORDER;
    expect(batchRefusal(early)).toBe('render order');
    early.userData[STATIC_KEY] = 'scene-a';
    expect(batchRefusal(early)).toBe(null);
    early.userData[ROOM_VERTEX_KEYS] = new Set([1, 2]);
    expect(batchRefusal(early)).toBe('spans rooms');
    const hooked = mk(new THREE.MeshBasicMaterial());
    hooked.onBeforeRender = () => undefined;
    expect(batchRefusal(hooked)).toBe('custom onBeforeRender');
    const params = mk(new THREE.MeshBasicMaterial());
    params.userData[OVERRIDES_KEY] = { d: { rough: 1 } };
    expect(batchRefusal(params)).toBe('per-object material parameters');
    const layered = mk(new THREE.MeshBasicMaterial());
    layered.layers.set(2);
    expect(batchRefusal(layered)).toBe('layers');
    const inst = new THREE.InstancedMesh(g, new THREE.MeshBasicMaterial(), 2);
    inst.userData[BATCH_KEY] = true;
    expect(batchRefusal(inst)).toBe('already instanced');
    expect(triangleCount(g)).toBe(12);
  });

  it('markBatchable marks plain meshes, not instanced ones', () => {
    const root = new THREE.Group();
    const a = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 3);
    root.add(a, inst);
    markBatchable(root);
    expect(a.userData[BATCH_KEY]).toBe(true);
    expect(inst.userData[BATCH_KEY]).toBeUndefined();
  });
});

describe('auto batcher', () => {
  function scene3(): { scene: THREE.Scene; meshes: THREE.Mesh[]; mat: THREE.MeshLambertMaterial; geo: THREE.BoxGeometry } {
    const scene = new THREE.Scene();
    const geo = new THREE.BoxGeometry();
    const mat = new THREE.MeshLambertMaterial({ color: 0x808080 });
    const meshes = [0, 1, 2].map((i) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(i * 2, 0, 0);
      m.userData[BATCH_KEY] = true;
      scene.add(m);
      return m;
    });
    return { scene, meshes, mat, geo };
  }

  it('draws identical meshes as one instanced mesh with their world matrices', () => {
    const { scene, meshes } = scene3();
    const b = batcherOf(scene, { minGroup: 2 });
    b.update(camera());
    let batches = batchesOf(scene);
    expect(batches).toHaveLength(1);
    expect(batches[0]!.count).toBe(3);
    expect(batches[0]!.mesh).not.toBeInstanceOf(THREE.InstancedMesh);
    expect(meshes.every((m) => m.layers.isEnabled(BATCHED_LAYER) && !m.layers.isEnabled(0))).toBe(true);
    const m = new THREE.Matrix4();
    batches[0]!.getMatrixAt(2, m);
    expect(m.elements[12]).toBe(4);
    expect(b.diagnostics()).toMatchObject({ groups: 1, batched: 3, single: 0, regroups: 1, matrixCopies: 3 });
    // An idle frame: no regroup, no matrix copied, nothing uploaded.
    const version = batchesOf(scene)[0]!.version;
    b.update(camera());
    expect(work(b)).toEqual([0, 0]);
    expect(batchesOf(scene)[0]!.version).toBe(version);
    // Moving a member (a gizmo drag, the game's transform sync) moves its instance on the next frame: only its matrix.
    meshes[1]!.position.y = 5;
    meshes[1]!.updateMatrixWorld();
    b.moved(meshes[1]!);
    b.update(camera());
    expect(work(b)).toEqual([0, 1]);
    batches = batchesOf(scene);
    batches[0]!.getMatrixAt(1, m);
    expect(m.elements[13]).toBe(5);
    // The same batch mesh is kept.
    expect(batchesOf(scene)[0]!.mesh).toBe(batches[0]!.mesh);
    // Written again unchanged: the matrices are not uploaded again (float32 compare, not float64).
    meshes[0]!.rotation.set(0.3, 0.7, 0.1);
    meshes[0]!.updateMatrixWorld();
    b.moved(meshes[0]!);
    b.update(camera());
    const after = batchesOf(scene)[0]!.version;
    b.moved(meshes[0]!);
    b.update(camera());
    expect(batchesOf(scene)[0]!.version).toBe(after);
    expect(b.diagnostics().regroupsTotal).toBe(1);
    // What is kept of a member is told directly by who places it time and again; once it has left, that is nothing any more.
    const kept: MoveHearer[] = [];
    b.hears!(meshes[2]!, kept);
    b.hears!(new THREE.Object3D(), kept);
    expect(kept.length).toBe(1);
    meshes[2]!.position.y = 7;
    meshes[2]!.updateMatrixWorld();
    kept[0]!.moved();
    kept[0]!.moved();
    b.update(camera());
    expect(work(b)).toEqual([0, 1]);
    batchesOf(scene)[0]!.getMatrixAt(2, m);
    expect(m.elements[13]).toBe(7);
    b.update(camera());
    expect(work(b)).toEqual([0, 0]);
    kept[0]!.moved();
    b.unlisted(meshes[2]!);
    b.update(camera());
    expect(b.diagnostics()).toMatchObject({ batched: 2, matrixCopies: 0 });
    b.listed(meshes[2]!);
    b.update(camera());
    expect(b.diagnostics()).toMatchObject({ groups: 1, batched: 3 });
  });

  it('says what draws a thing to whoever asks the scene\'s batches, until it is let go of', () => {
    const { scene, meshes } = scene3();
    const b = batcherOf(scene, { minGroup: 2 });
    b.update(camera());
    const ask = (): ((o: THREE.Object3D) => THREE.Object3D | null) | null => batchMembersOf(scene).drawOf;
    expect(meshes.map((m) => ask()!(m))).toEqual(meshes.map(() => batchesOf(scene)[0]!.mesh));
    expect(ask()!(new THREE.Mesh())).toBeNull();
    b.dispose();
    expect(ask()).toBeNull();
  });

  it('a member leaving or joining regroups only its group; the last member takes its slot', () => {
    const scene = new THREE.Scene();
    const geo = new THREE.BoxGeometry();
    const red = new THREE.MeshLambertMaterial({ color: 0xff0000 });
    const blue = new THREE.MeshLambertMaterial({ color: 0x0000ff });
    const row = (mat: THREE.Material, y: number): THREE.Mesh[] =>
      [0, 1, 2, 3, 4].map((i) => {
        const m = new THREE.Mesh(geo, mat);
        m.position.set(i, y, 0);
        m.userData[BATCH_KEY] = true;
        scene.add(m);
        return m;
      });
    const reds = row(red, 0);
    row(blue, 2);
    const b = batcherOf(scene);
    b.update(camera());
    expect(b.diagnostics()).toMatchObject({ groups: 2, batched: 10, regroups: 2, matrixCopies: 10 });
    // The first red leaves the scene (hidden, a LOD level switched out): one group regroups; the last red moves into its slot.
    scene.remove(reds[0]!);
    b.unlisted(reds[0]!);
    b.update(camera());
    expect(work(b)).toEqual([1, 1]);
    const redBatch = batchesOf(scene).find((x) => x.mesh.material === red)!;
    expect(redBatch.count).toBe(4);
    const m = new THREE.Matrix4();
    redBatch.getMatrixAt(0, m);
    expect(m.elements[12]).toBe(4);
    expect(drawnAlone(reds[0]!)).toBe(true);
    // It comes back: one group again, one matrix.
    scene.add(reds[0]!);
    b.listed(reds[0]!);
    b.update(camera());
    expect(work(b)).toEqual([1, 1]);
    expect(batchesOf(scene).find((x) => x.mesh.material === red)!.count).toBe(5);
    b.update(camera());
    expect(work(b)).toEqual([0, 0]);
  });

  it('children of a hidden object and hidden objects leave the group', () => {
    const { scene, meshes } = scene3();
    const b = batcherOf(scene, { minGroup: 2 });
    b.update(camera());
    meshes[0]!.visible = false;
    b.touch(meshes[0]!);
    b.update(camera());
    expect(batchesOf(scene)[0]!.count).toBe(2);
    expect(drawnAlone(meshes[0]!)).toBe(true);
  });

  it('a per-object material copy (the selection highlight, a glow) takes the mesh out; a lone member draws alone', () => {
    const { scene, meshes, mat } = scene3();
    const b = batcherOf(scene, { minGroup: 2 });
    b.update(camera());
    meshes[2]!.material = mat.clone();
    b.touch(meshes[2]!);
    b.update(camera());
    expect(batchesOf(scene)[0]!.count).toBe(2);
    expect(drawnAlone(meshes[2]!)).toBe(true);
    meshes[1]!.material = mat.clone();
    b.touch(meshes[1]!);
    b.update(camera());
    expect(batchesOf(scene)).toHaveLength(0);
    expect(meshes.every(drawnAlone)).toBe(true);
    expect(b.diagnostics()).toMatchObject({ groups: 0, batched: 0, single: 3 });
  });

  it('a shared material changed in place (made transparent) takes its members out without a touch', () => {
    const { scene, meshes, mat } = scene3();
    const b = batcherOf(scene, { minGroup: 2 });
    b.update(camera());
    mat.transparent = true;
    mat.needsUpdate = true;
    b.update(camera());
    expect(batchesOf(scene)).toHaveLength(0);
    expect(meshes.every(drawnAlone)).toBe(true);
  });

  it('a material changed in place groups the members of each group that wears it again, and of no other', () => {
    const scene = new THREE.Scene();
    const changed = new THREE.MeshStandardMaterial();
    const same = new THREE.MeshStandardMaterial();
    const add = (g: THREE.BufferGeometry, m: THREE.Material): THREE.Mesh => {
      const mesh = new THREE.Mesh(g, m);
      mesh.userData[BATCH_KEY] = true;
      scene.add(mesh);
      return mesh;
    };
    const two = (m: THREE.Material): THREE.Mesh[] => {
      const g = new THREE.BoxGeometry();
      return [add(g, m), add(g, m)];
    };
    const wearing = [...two(changed), ...two(changed)];
    const others = two(same);
    const b = batcherOf(scene, { minGroup: 2 });
    b.update(camera());
    expect(b.diagnostics()).toMatchObject({ groups: 3, batched: 6 });
    changed.transparent = true;
    changed.needsUpdate = true;
    b.update(camera());
    expect(wearing.every(drawnAlone)).toBe(true);
    expect(others.some(drawnAlone)).toBe(false);
    expect(b.diagnostics()).toMatchObject({ groups: 1, batched: 2 });
    // One that nothing wore while it changed is what it is once something wears it again.
    changed.transparent = false;
    changed.needsUpdate = true;
    for (const m of wearing) b.touch(m);
    b.update(camera());
    expect(wearing.some(drawnAlone)).toBe(false);
    changed.transparent = true;
    changed.needsUpdate = true;
    b.update(camera());
    expect(wearing.every(drawnAlone)).toBe(true);
  });

  it('box hints: one draw for boxes of every size, each instance scaled by its size', () => {
    const scene = new THREE.Scene();
    const unit = unitBoxGeometry(addBoxLightmapUv);
    const mat = new THREE.MeshStandardMaterial();
    const sizes = [[1, 2, 3], [4, 1, 1], [0.5, 0.5, 0.5]] as const;
    for (const s of sizes) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(s[0], s[1], s[2]), mat);
      m.userData[BATCH_KEY] = { geometry: unit, scale: s };
      m.scale.set(2, 1, 1);
      scene.add(m);
    }
    batcherOf(scene, { minGroup: 2 }).update(camera());
    const [batch] = batchesOf(scene);
    expect(batch!.draws(unit)).toBe(true);
    const m = new THREE.Matrix4();
    batch!.getMatrixAt(0, m);
    const s = new THREE.Vector3();
    m.decompose(new THREE.Vector3(), new THREE.Quaternion(), s);
    expect([s.x, s.y, s.z].map((v) => Number(v.toFixed(5)))).toEqual([2, 2, 3]);
  });

  it('LOD levels: the level the render graph attaches is the one batched (the others are not in the scene)', () => {
    const scene = new THREE.Scene();
    const mat = new THREE.MeshBasicMaterial();
    const near = new THREE.BoxGeometry();
    const far = new THREE.BoxGeometry(0.9, 0.9, 0.9);
    const levels: THREE.Mesh[][] = [];
    for (let i = 0; i < 3; i += 1) {
      const a = new THREE.Mesh(near, mat);
      const f = new THREE.Mesh(far, mat);
      a.userData[BATCH_KEY] = true;
      f.userData[BATCH_KEY] = true;
      a.position.x = i;
      f.position.x = i;
      scene.add(a);
      levels.push([a, f]);
    }
    const cam = camera();
    const b = batcherOf(scene, { minGroup: 2 });
    b.update(cam);
    expect(batchesOf(scene).map((x) => x.draws(near))).toEqual([true]);
    // The switch picks the far level: it is attached, the near one leaves the scene.
    for (const [a, f] of levels) {
      scene.remove(a!);
      b.unlisted(a!);
      scene.add(f!);
      b.listed(f!);
    }
    b.update(cam);
    expect(batchesOf(scene).map((x) => x.draws(far))).toEqual([true]);
    expect(levels.every(([a]) => drawnAlone(a!))).toBe(true);
  });

  it('detailed geometry is split by world cell; cheap geometry is not', () => {
    const scene = new THREE.Scene();
    const detailed = new THREE.SphereGeometry(1, 32, 16);
    const cheap = new THREE.BoxGeometry();
    const mat = new THREE.MeshBasicMaterial();
    for (const x of [0, 1, 200, 201]) {
      for (const g of [detailed, cheap]) {
        const m = new THREE.Mesh(g, mat);
        m.position.x = x;
        m.userData[BATCH_KEY] = true;
        scene.add(m);
      }
    }
    const b = batcherOf(scene, { minGroup: 2 });
    b.update(camera());
    const batches = batchesOf(scene);
    expect(batches.filter((x) => x.draws(detailed)).map((x) => x.count)).toEqual([2, 2]);
    expect(batches.filter((x) => x.draws(cheap)).map((x) => x.count)).toEqual([4]);
    // A detailed member moved into the other cell changes group; one moved within its cell does not.
    const sphereAt = (x: number): THREE.Mesh => scene.children.find((o) => (o as THREE.Mesh).geometry === detailed && o.position.x === x) as THREE.Mesh;
    const far = sphereAt(201);
    far.position.x = 2;
    far.updateMatrixWorld();
    b.moved(far);
    b.update(camera());
    expect(work(b)).toEqual([2, 1]);
    expect(batchesOf(scene).filter((x) => x.draws(detailed)).map((x) => x.count)).toEqual([3]);
    const near = sphereAt(1);
    near.position.x = 1.5;
    near.updateMatrixWorld();
    b.moved(near);
    b.update(camera());
    expect(work(b)).toEqual([0, 1]);
  });

  it('copies that are culled one by one are one draw wherever they stand, however detailed', () => {
    const scene = new THREE.Scene();
    const detailed = new THREE.SphereGeometry(1, 32, 16);
    const mat = new THREE.MeshBasicMaterial();
    const at = (x: number): THREE.Mesh => {
      const m = new THREE.Mesh(detailed, mat);
      m.position.x = x;
      m.userData[BATCH_KEY] = true;
      scene.add(m);
      return m;
    };
    const near = at(0);
    at(1);
    const far = at(500);
    const culler = new ViewCuller();
    const b = batcherOf(scene, { viewCull: culler });
    const eye = camera();
    const inView = (): number => {
      b.update(eye);
      culler.update(eye);
      const [batch, ...more] = batchesOf(scene);
      expect(more).toEqual([]);
      batch!.mesh.onBeforeRender(null as never, scene, eye, batch!.mesh.geometry, mat, null as never);
      return (batch!.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount;
    };
    expect(inView(), 'the one far to the side is not in view').toBe(2);
    near.position.x = 900;
    near.updateMatrixWorld();
    b.moved(near);
    expect(inView(), 'one goes far away: the same draw').toBe(1);
    far.position.x = 2;
    far.updateMatrixWorld();
    b.moved(far);
    expect(inView()).toBe(2);
  });

  it('disabling or disposing restores every member', () => {
    const { scene, meshes } = scene3();
    const b = batcherOf(scene, { minGroup: 2 });
    b.update(camera());
    b.setEnabled(false);
    expect(meshes.every(drawnAlone)).toBe(true);
    expect(batchesOf(scene)).toHaveLength(0);
    b.setEnabled(true);
    b.update(camera());
    expect(batchesOf(scene)).toHaveLength(1);
    b.dispose();
    expect(meshes.every(drawnAlone)).toBe(true);
    expect(scene.children.some((c) => c.name === 'tl-batches')).toBe(false);
  });

  it('by default four still members share a draw, three merge into their cell; slots double from 16 (instance sets: above the uniform-buffer limit)', () => {
    const { scene, meshes, mat, geo } = scene3();
    for (const m of meshes) m.userData[STATIC_KEY] = 'scene';
    const b = batcherOf(scene, { now: () => 10_000 });
    b.update(camera());
    expect(b.diagnostics()).toMatchObject({ groups: 0, merging: { cells: 1, merged: 3 } });
    const fourth = new THREE.Mesh(geo, mat);
    fourth.userData[BATCH_KEY] = true;
    fourth.userData[STATIC_KEY] = 'scene';
    scene.add(fourth);
    b.listed(fourth);
    b.update(camera());
    const [batch] = batchesOf(scene);
    expect(batch!.count).toBe(4);
    expect(batch!.capacity).toBe(16);
    expect([1, 16, 17, 100].map(batchCapacity)).toEqual([16, 16, 32, 128]);
    expect([1, 100, 1025, 1026, 3000].map(instanceCapacity)).toEqual([1025, 1025, 1025, 2050, 4100]);
  });

  it('two that merge into nothing share a draw: they move, or their material reads their own frame', () => {
    const { scene, meshes, mat } = scene3();
    const [a, b, c] = meshes as [THREE.Mesh, THREE.Mesh, THREE.Mesh];
    const swaying = new THREE.MeshLambertMaterial();
    swaying.userData[OBJECT_FRAME_KEY] = true;
    const plants = [0, 1].map((i) => {
      const m = new THREE.Mesh(a.geometry, swaying);
      m.position.set(0, 0, 300 * i);
      m.userData[BATCH_KEY] = true;
      m.userData[STATIC_KEY] = 'scene';
      scene.add(m);
      return m;
    });
    c.visible = false;
    const batcher = batcherOf(scene);
    batcher.update(camera());
    const drawn = (): Record<string, number> => Object.fromEntries(batchesOf(scene).map((x) => [x.mesh.material === mat ? 'moving' : 'plants', x.count]));
    expect(drawn()).toEqual({ moving: 2, plants: 2 });
    b.visible = plants[1]!.visible = false;
    for (const m of [b, plants[1]!]) batcher.touch(m);
    batcher.update(camera());
    expect(drawn(), 'one alone is drawn alone').toEqual({});
    expect([a, plants[0]!].every(drawnAlone)).toBe(true);
  });

  it('the page flag turns batching off', () => {
    expect(pageFlagOn('', BATCHING_URL_PARAM)).toBe(true);
    expect(pageFlagOn('?renderer=webgl2', BATCHING_URL_PARAM)).toBe(true);
    expect(pageFlagOn('?batching=off', BATCHING_URL_PARAM)).toBe(false);
    expect(pageFlagOn('?x=1&batching=0', BATCHING_URL_PARAM)).toBe(false);
  });

  it('a raycaster that enables the batched layer still hits members', () => {
    const { scene, meshes } = scene3();
    batcherOf(scene, { minGroup: 2 }).update(camera());
    const rc = new THREE.Raycaster(new THREE.Vector3(4, 0, 10), new THREE.Vector3(0, 0, -1));
    expect(rc.intersectObjects(meshes, false)).toHaveLength(0);
    rc.layers.enable(BATCHED_LAYER);
    const hits = rc.intersectObjects(scene.children, true);
    expect(hits[0]?.object).toBe(meshes[2]);
  });
});

describe.each([
  ['a batch sent whole each time', false],
  ['a batch put in order for a view, whose copies are sent by themselves', true],
])('where the members that move were drawn last, of %s', (_, seen) => {
  beforeAll(() => installMotionVectors());

  /** Meshes of one look at the given x, batched and drawn once. */
  function row(xs: readonly number[], geometry: THREE.BufferGeometry = new THREE.BoxGeometry()) {
    const scene = new THREE.Scene();
    const material = new THREE.MeshLambertMaterial();
    const meshes = xs.map((x) => {
      const m = new THREE.Mesh(geometry, material);
      m.position.x = x;
      m.userData[BATCH_KEY] = true;
      m.updateMatrixWorld();
      scene.add(m);
      return m;
    });
    const b = batcherOf(scene);
    const renderer = rowsRenderer(false);
    /** What the card has of each buffer, and of which version. */
    const card = new Map<object, { readonly buffer: Float32Array; version: number }>();
    const { get } = renderer.backend;
    const writes: number[] = [];
    Object.assign(renderer.backend, {
      get: (o: object) => card.get(o) ?? get(o as THREE.Texture),
      device: Object.assign(Object.create((renderer.backend.device ?? null) as object | null), {
        queue: {
          ...(renderer.backend.device as { queue?: object } | undefined)?.queue,
          writeBuffer(to: Float32Array, at: number, data: Float32Array, from: number, count: number): void {
            to.set(data.subarray(from, from + count), at / 4);
            writes.push(count);
          },
        },
      }),
    });
    const eye = new THREE.PerspectiveCamera(80, 1, 0.1, 2000);
    const view = new CullView();
    /** The batches are drawn: what was written of each with a new version goes to the card. */
    const send = ({ mesh }: BatchView): void => {
      const { data } = mesh.geometry.getAttribute(`${INSTANCE_MATRIX_ATTRIBUTE}0`) as THREE.InterleavedBufferAttribute;
      const has = card.get(data);
      if (has === undefined) card.set(data, { buffer: (data.array as Float32Array).slice(), version: data.version });
      else if (has.version !== data.version) {
        has.version = data.version;
        for (const { start, count } of data.updateRanges) has.buffer.set((data.array as Float32Array).subarray(start, start + count), start);
        data.clearUpdateRanges();
      }
    };
    /** A copy as the vertex stage reads it: the x it is drawn at, and the x it says it was drawn at last. */
    const copiesOf = (batch: BatchView): [number, number][] => {
      const drawn = card.get((batch.mesh.geometry.getAttribute(`${INSTANCE_MATRIX_ATTRIBUTE}0`) as THREE.InterleavedBufferAttribute).data)!.buffer;
      const places = batch.mesh.userData[LAST_PLACES_KEY] as LastPlaces;
      const sent = new Float32Array(renderer.texels(places.texture).slice().buffer);
      return Array.from({ length: batch.count }, (_, i) => {
        const [x, number] = [drawn[i * 16 + 12]!, drawn[i * 16 + 7]!];
        return [x, number > 0 && number <= places.room ? sent[(number - 1) * 16 + 12]! : x];
      });
    };
    const frame = (drawn = true): [number, number][] => {
      b.update(camera());
      b.upload(renderer);
      if (seen) {
        eye.position.set(0, 0, 900);
        eye.updateMatrixWorld();
        view.set(eye);
        batchMembersOf(scene).cull(view);
      }
      batchesOf(scene).forEach(send);
      if (drawn) b.drawn();
      return batchesOf(scene).flatMap(copiesOf).sort((p, q) => p[0] - q[0]);
    };
    frame();
    return {
      scene,
      frame,
      /** The floats of each write into a part of a buffer since the last time. */
      written: (): number[] => writes.splice(0),
      move(i: number, x: number): void {
        meshes[i]!.position.x = x;
        meshes[i]!.updateMatrixWorld();
        b.moved(meshes[i]!);
      },
    };
  }

  it('is told for each of them while it moves, and nothing once it stands', () => {
    const s = row([0, 10, 20, 30, 40]);
    s.move(1, 11);
    s.move(3, 31);
    expect(s.frame()).toEqual([[0, 0], [11, 10], [20, 20], [31, 30], [40, 40]]);
    // One goes on, the other has stopped.
    s.move(1, 12);
    expect(s.frame()).toEqual([[0, 0], [12, 11], [20, 20], [31, 31], [40, 40]]);
    // Both stand: said once more, then the batch is left alone.
    expect(s.frame()).toEqual([[0, 0], [12, 12], [20, 20], [31, 31], [40, 40]]);
    const told = batchesOf(s.scene)[0]!.version;
    s.frame();
    expect(batchesOf(s.scene)[0]!.version).toBe(told);
  });

  it('is all that is sent of a batch put in order while a few of its copies move: it hears of nothing', () => {
    const s = row(Array.from({ length: 40 }, (_, i) => i * 10));
    const told: string[] = [];
    const { mesh } = batchesOf(s.scene)[0]!;
    hearObject(mesh, { stirred: () => void told.push('stirred'), recounted: () => void told.push('recounted'), shifted: () => void told.push('shifted') });
    const version = (): number => batchesOf(s.scene)[0]!.version;
    const was = version();
    s.written();
    s.move(7, 71);
    s.frame();
    s.move(7, 72);
    s.move(8, 81);
    s.frame();
    // It stands: that is said of it alone too.
    s.frame();
    s.frame();
    expect(s.written()).toEqual(seen ? [16, expect.any(Number), expect.any(Number)] : []);
    expect(version() === was).toBe(seen);
    expect(told.includes('stirred')).toBe(!seen);
    expect(told.filter((x) => x !== 'stirred')).toEqual([]);
    // One leaves the bounds of all of them; and more move than are sent one by one.
    s.move(39, 500);
    s.frame();
    if (seen) expect(told).toEqual(['shifted']);
    for (let i = 0; i < 20; i += 1) s.move(i, i * 10 + 1);
    s.frame();
    expect(told.at(-1)).toBe(seen ? 'recounted' : 'stirred');
    expect(told.includes('stirred')).toBe(true);
    expect(version()).toBeGreaterThan(was);
  });

  it('is looked for in the same list by a batch whether any of its copies moves or not', () => {
    const s = row([0, 10, 20, 30]);
    const list = (): unknown => batchesOf(s.scene)[0]!.mesh.userData[LAST_PLACES_KEY];
    const from = list();
    expect(from).toBeDefined();
    s.move(1, 11);
    s.frame();
    expect(list()).toBe(from);
    s.frame();
    expect(list()).toBe(from);
  });

  it('is the last picture, not a frame that was prepared and never drawn', () => {
    const s = row([0, 10, 20, 30]);
    s.move(1, 11);
    s.frame(false);
    s.move(1, 12);
    s.move(2, 21);
    expect(s.frame()).toEqual([[0, 0], [12, 10], [21, 20], [30, 30]]);
    s.move(1, 13);
    expect(s.frame()).toEqual([[0, 0], [13, 12], [21, 21], [30, 30]]);
  });

  it('goes with a member into another batch, and the member that takes its slot keeps its own', () => {
    // Detailed: a batch a world cell. The first leaves its cell for the far one, and the last of its batch moves too.
    const s = row([0, 1, 2, 3, 4, 5, 200, 201, 202, 203], new THREE.SphereGeometry(1, 32, 16));
    s.move(0, 204);
    s.move(5, 6);
    expect(batchesOf(s.scene)).toHaveLength(2);
    expect(s.frame()).toEqual([[1, 1], [2, 2], [3, 3], [4, 4], [6, 5], [200, 200], [201, 201], [202, 202], [203, 203], [204, 0]]);
    expect(s.frame().every(([now, last]) => now === last)).toBe(true);
  });

  it('is told for more of them than the table had room for, and of one that moves after it outgrew it', () => {
    // Two batches: one of many, and one that stands meanwhile.
    const xs = Array.from({ length: 1500 }, (_, i) => i);
    const s = row([...xs, 5000, 5010, 5020, 5030]);
    expect(batchesOf(s.scene)).toHaveLength(1);
    xs.forEach((x, i) => s.move(i, x + 0.25));
    expect(s.frame().slice(0, 1500)).toEqual(xs.map((x) => [x + 0.25, x]));
    s.frame();
    s.move(1501, 5011);
    expect(s.frame().slice(1500)).toEqual([[5000, 5000], [5011, 5010], [5020, 5020], [5030, 5030]]);
  });

  it('is told by a batch that stood while the table was outgrown', () => {
    // Detailed: a batch a world cell.
    const xs = Array.from({ length: 1100 }, (_, i) => i * 0.02);
    const s = row([...xs, 200, 201, 202, 203], new THREE.SphereGeometry(1, 32, 16));
    expect(batchesOf(s.scene)).toHaveLength(2);
    s.move(1100, 200.5);
    expect(s.frame().slice(1100)).toEqual([[200.5, 200], [201, 201], [202, 202], [203, 203]]);
    xs.forEach((x, i) => s.move(i, x + 0.01));
    s.frame();
    s.frame();
    s.move(1100, 200.75);
    expect(s.frame().slice(1100)).toEqual([[200.75, 200.5], [201, 201], [202, 202], [203, 203]]);
  });
});
