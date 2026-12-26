/**
 * Characters' parts drawn instanced from the palette pool, on real skinned
 * GLB files made in code (`tests/support/skinned-figures.ts`) worn through
 * the real models realization and grouped by the real batcher:
 *
 * - 150 characters on the pool make one batch a distinct (part mesh, level,
 *   material, cast); the view draws only the batches with characters in it
 *   (a character out of view is in no draw), a shadow camera every casting
 *   batch with all its members; the pool writes each batched character once.
 * - A skinned key worn twice is one batch, one worn once stays alone (`no
 *   partner`); at 150 characters with keys worn once, twice and three times
 *   the view draws no more than the distinct keys in it, and characters
 *   walking out of view and back regroup nothing.
 * - A character with run-time material values, a see-through subject's or a
 *   look override of its own is drawn alone, counted by its reason; with skin
 *   batching off every skinned mesh is drawn alone.
 * - A vertex skinned by the JS form of the shader's arithmetic, from the
 *   pool's floats at the member's base, lands where three's own
 *   `applyBoneTransform` puts it, this frame and last frame.
 * - The programs (built in Node as the stored-WGSL tests build them): the
 *   colour, shadow, culled-table and velocity builds of a skinned batch read
 *   the skin attributes and the pool, the velocity build the other half too,
 *   each within the vertex stage's storage buffers.
 */
import * as THREE from 'three';
import { mrt, output, velocity } from 'three/tsl';
import { MeshStandardNodeMaterial, NodeMaterial } from 'three/webgpu';
import { createResourceManager } from '@thirdlight/runtime';
import { mulberry32, residentBytes } from '@thirdlight/shared';
import { createModelsRealization, partsDiagnostics, groupBindOf, SKIN_DRAW_KEY, SKIN_POOL_KEY, skinnedFromPool, SkinPalettes, type ModelsRealization, type SceneAdapterModelAsset } from '@thirdlight/three-adapter';
import { createGltfLoaderPort } from '@thirdlight/three-adapter/gltf-loader';
import { describe, expect, it } from 'vitest';

import { createAttributeInstancedMesh, PALETTE_BASE_ATTRIBUTE, type AttributeInstancedMesh } from '../../../packages/three-adapter/src/attribute-instancing';
import { batchRefusal, createAutoBatcher, markBatchable, type AutoBatcher } from '../../../packages/three-adapter/src/batching';
import { RUNTIME_VALUES_KEY } from '../../../packages/three-adapter/src/material-graph';
import { setEntityLook } from '../../../packages/three-adapter/src/node-materials';
import { SUBJECT_DRAW_KEY } from '../../../packages/three-adapter/src/see-through';
import { litScene, wgslRenderer } from '../../../packages/three-adapter/src/test-wgsl';
import { STAGE_STORAGE_BUFFERS } from '../../../packages/three-adapter/src/texture-units';
import { VIEW_CULL_KEY, ViewCuller } from '../../../packages/three-adapter/src/view-cull';
import { skinnedFigureGlb } from '../../support/skinned-figures';

const JOINTS = 22;
const RIG = 'asset-rig';
const base = { jointCount: JOINTS, clip: false } as const;
const PART_FILES: Record<string, Uint8Array> = {
  'asset-legs-a': skinnedFigureGlb({ ...base, seed: 1, from: 0, to: 6, materialName: 'legs-a' }),
  'asset-legs-b': skinnedFigureGlb({ ...base, seed: 2, from: 0, to: 6, materialName: 'legs-b', radius: 0.22 }),
  'asset-chest-a': skinnedFigureGlb({ ...base, seed: 3, from: 10, to: 16, materialName: 'chest-a' }),
  'asset-chest-b': skinnedFigureGlb({ ...base, seed: 4, from: 10, to: 16, materialName: 'chest-b', radius: 0.24 }),
  'asset-chest-c': skinnedFigureGlb({ ...base, seed: 5, from: 10, to: 16, materialName: 'chest-c', radius: 0.26 }),
  'asset-helm': skinnedFigureGlb({ ...base, seed: 6, from: 18, to: 22, materialName: 'helm' }),
};
const RIG_FILE = skinnedFigureGlb({ seed: 7, jointCount: JOINTS, from: 6, to: 10 });

/** Cluster A (in view) round the origin, cluster B 500 m away (out of view) and the only wearers of chest C. */
const COUNT = 150;
const IN_A = 90;

interface Slot {
  readonly asset: string;
  readonly castShadow?: false;
}

/** Character `i`'s slots: legs by parity, chest by thirds (C only in cluster B), a helm that casts no shadow on every fifth. */
function slotsOf(i: number): Record<string, Slot> {
  const chest = i >= IN_A && i % 3 === 0 ? 'asset-chest-c' : i % 3 === 1 ? 'asset-chest-a' : 'asset-chest-b';
  return { legs: { asset: i % 2 === 0 ? 'asset-legs-a' : 'asset-legs-b' }, chest: { asset: chest }, head: { asset: 'asset-helm', ...(i % 5 === 0 ? { castShadow: false as const } : {}) } };
}

function placeOf(i: number): THREE.Vector3 {
  const k = i < IN_A ? i : i - IN_A;
  const x = (k % 10) * 1.5 + (i < IN_A ? 0 : 500);
  return new THREE.Vector3(x, 0, -Math.floor(k / 10) * 1.5);
}

interface World {
  readonly r: ModelsRealization;
  readonly scene: THREE.Scene;
  readonly batcher: AutoBatcher;
  readonly viewCull: ViewCuller;
  readonly pool: SkinPalettes | null;
  readonly holders: Map<string, THREE.Group>;
  readonly ids: string[];
}

async function world(o: { pool: boolean | SkinPalettes; count?: number; slots?: (i: number) => Record<string, Slot> } = { pool: true }): Promise<World> {
  const count = o.count ?? COUNT;
  const slots = o.slots ?? slotsOf;
  const scene = new THREE.Scene();
  const viewCull = new ViewCuller();
  const batcher = createAutoBatcher(scene, { merging: 'off', viewCull });
  const pool = o.pool === true ? new SkinPalettes() : o.pool === false ? null : o.pool;
  const ids = Array.from({ length: count }, (_, i) => `c${i}`);
  const holders = new Map<string, THREE.Group>();
  const rows: SceneAdapterModelAsset[] = [
    { assetId: RIG, version: 1, sourceDigest: 'ab'.repeat(32) },
    ...Object.keys(PART_FILES).map((assetId) => ({ assetId, version: 1, sourceDigest: 'ab'.repeat(32), partFor: RIG })),
  ];
  const made = createModelsRealization({
    schemaVersion: 4,
    models: { assets: rows, animation: [], resolveBytes: (assetId) => Promise.resolve((assetId === RIG ? RIG_FILE : PART_FILES[assetId]!).slice().buffer) },
    loader: createGltfLoaderPort(),
    modelEntities: new Map(ids.map((id) => [id, RIG])),
    modelAnimationEntities: new Map(),
    modelParts: new Map(ids.map((id, i) => [id, slots(i)])),
    resources: createResourceManager(),
    holderFor: (id) => {
      let g = holders.get(id);
      if (g === undefined) {
        g = new THREE.Group();
        g.name = id;
        g.position.copy(placeOf(Number(id.slice(1))));
        scene.add(g);
        holders.set(id, g);
      }
      return g;
    },
    viewFor: () => null,
    skinPalettes: pool,
    drawOf: (m) => batcher.drawOf(m),
    // As the adapter's host: cast and receive (the objects' render flags), and marked batchable.
    onAttached: (_id, root) => {
      root.traverse((x) => void ((x as THREE.Mesh).isMesh === true && ((x as THREE.Mesh).castShadow = true, (x as THREE.Mesh).receiveShadow = true)));
      markBatchable(root);
    },
  });
  if (!made.ok) throw new Error(made.error.message);
  const r = made.realization;
  expect(await r.settled()).toMatchObject({ ok: true });
  for (let i = 0; i < 100 && r.partsCounters().loading > 0; i++) await new Promise((res) => setTimeout(res, 20));
  expect(r.partsCounters().worn).toBe(count * 3);
  // The batcher hears of each character as a host's graph tells it (it never walks the scene).
  for (const g of holders.values()) batcher.listed(g);
  return { r, scene, batcher, viewCull, pool, holders, ids };
}

/** One frame: grouped, the palettes written, culled for `camera`. */
function frame(w: World, camera: THREE.Camera): void {
  camera.updateMatrixWorld();
  w.batcher.update(camera);
  w.r.paletteFrame();
  w.viewCull.update(camera);
}

/** The skinned meshes character `id` draws (its one LOD's level 0: these figures have one level). */
function meshesOf(w: World, id: string): THREE.SkinnedMesh[] {
  const out: THREE.SkinnedMesh[] = [];
  w.holders.get(id)!.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh === true && o.parent?.name === 'LOD0') out.push(o as THREE.SkinnedMesh);
  });
  return out;
}

/** What three keys a batch by besides the flags all share here: the part mesh's geometry (one a level), the material, the cast. */
const keyOf = (m: THREE.Mesh): string => `${m.geometry.id}|${(m.material as THREE.Material).id}|${m.castShadow}`;

function viewCamera(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 300);
  camera.position.set(7, 6, 14);
  camera.lookAt(7, 0.8, -6);
  return camera;
}

/** How many instances `mesh`'s draw draws for `camera` (as three asks it, right before the draw). */
function drawnFor(mesh: THREE.Mesh, scene: THREE.Scene, camera: THREE.Camera): number {
  mesh.onBeforeRender(null as never, scene, camera, mesh.geometry, mesh.material as THREE.Material, null as never);
  return (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount;
}

describe('characters drawn instanced from the palette pool', () => {
  it('150 characters: one batch a distinct (part mesh, level, material, cast); the view draws the batches in view, a shadow camera every casting batch whole', async () => {
    const w = await world();
    const camera = viewCamera();
    frame(w, camera);
    // Independently of the batcher: the keys of every drawn skinned mesh (the rig's own skin and three parts a character).
    const keys = new Map<string, number>();
    const keysA = new Set<string>();
    for (const [i, id] of w.ids.entries()) {
      for (const m of meshesOf(w, id)) {
        keys.set(keyOf(m), (keys.get(keyOf(m)) ?? 0) + 1);
        if (i < IN_A) keysA.add(keyOf(m));
      }
    }
    // Rig body; legs A, B; chest A, B, C; helm casting and not.
    expect(keys.size).toBe(8);
    expect(w.batcher.diagnostics().groups).toBe(keys.size);
    expect(w.batcher.diagnostics().batched).toBe(COUNT * 4);
    const parts = w.r.partsCounters();
    expect(parts).toMatchObject({ characters: COUNT, instanced: keys.size, alone: 0, draws: keys.size, palettes: COUNT, skeletonUpdates: COUNT });
    // One skeleton update a character a frame, by the pool (three draws none of them itself).
    expect(w.pool!.counts()).toMatchObject({ characters: COUNT, written: COUNT });
    // Each batch's draw: the members are its key's meshes, each skinned at its own character's base.
    const draws = new Set<THREE.Mesh>();
    for (const id of w.ids) {
      for (const m of meshesOf(w, id)) {
        const d = w.batcher.drawOf(m) as THREE.Mesh | null;
        expect(d, `${id} ${m.name} batched`).not.toBeNull();
        draws.add(d!);
        expect((d!.userData[SKIN_DRAW_KEY] as { pool: SkinPalettes }).pool).toBe(w.pool);
      }
    }
    expect(draws.size).toBe(keys.size);
    for (const d of draws) {
      const inst = d.userData[VIEW_CULL_KEY] as AttributeInstancedMesh;
      expect(inst.paletteBases).not.toBeNull();
      expect(d.geometry.getAttribute(PALETTE_BASE_ATTRIBUTE)).toBeDefined();
    }
    // The view: cluster A whole, cluster B (500 m off) in no draw; at most the distinct keys among those in view.
    let inView = 0;
    let drawing = 0;
    for (const d of draws) {
      const n = drawnFor(d, w.scene, camera);
      inView += n;
      if (n > 0) drawing += 1;
    }
    expect(inView).toBe(IN_A * 4);
    expect(drawing).toBeLessThanOrEqual(keysA.size);
    expect(drawing).toBe(keysA.size);
    expect(keysA.size).toBeLessThan(keys.size);
    // A shadow camera (any other camera): every batch that casts draws all its members; the helm that casts none is no shadow draw.
    const shadow = new THREE.OrthographicCamera(-20, 20, 20, -20, 0.1, 100);
    shadow.position.set(0, 50, 0);
    shadow.lookAt(0, 0, 0);
    shadow.updateMatrixWorld();
    let casting = 0;
    for (const d of draws) {
      if (!d.castShadow) continue;
      casting += 1;
      expect(drawnFor(d, w.scene, shadow)).toBe((d.userData[VIEW_CULL_KEY] as AttributeInstancedMesh).count);
    }
    expect(casting).toBe([...keys.keys()].filter((k) => k.endsWith('|true')).length);
    // Every casting batch's members, summed: every casting mesh of every character.
    const castingMeshes = [...keys.entries()].filter(([k]) => k.endsWith('|true')).reduce((s, [, n]) => s + n, 0);
    expect([...draws].filter((d) => d.castShadow).reduce((s, d) => s + drawnFor(d, w.scene, shadow), 0)).toBe(castingMeshes);
    w.r.dispose();
    w.batcher.dispose();
  });

  it('a skinned key is one batch however many wear it: a key worn once draws from the pool as well', async () => {
    // Three characters: rig body ×3; legs A ×2, B ×1; chest B ×2, A ×1; helm casting ×2, not casting ×1.
    const w = await world({ pool: true, count: 3 });
    frame(w, viewCamera());
    const keys = new Map<string, THREE.SkinnedMesh[]>();
    for (const id of w.ids) for (const m of meshesOf(w, id)) keys.set(keyOf(m), [...(keys.get(keyOf(m)) ?? []), m]);
    const pairs = [...keys.values()].filter((l) => l.length >= 2);
    const singles = [...keys.values()].filter((l) => l.length === 1);
    expect(pairs.map((l) => l.length).sort()).toEqual([2, 2, 2, 3]);
    expect(singles).toHaveLength(3);
    expect(w.batcher.diagnostics().groups).toBe(pairs.length + singles.length);
    for (const list of pairs) {
      const draws = new Set(list.map((m) => w.batcher.drawOf(m)));
      expect(draws.size).toBe(1);
      expect([...draws][0]).not.toBeNull();
    }
    // A draw of its own each: one program whatever the wearer's bone count.
    const own = singles.map(([m]) => w.batcher.drawOf(m!));
    expect(own).not.toContain(null);
    expect(new Set(own).size).toBe(singles.length);
    expect(w.r.partsCounters().aloneBy).toEqual({});
    w.r.dispose();
    w.batcher.dispose();
  });

  it('150 characters wearing keys once, twice and three times: the view draws at most the distinct keys in it', async () => {
    // In view (cluster A): legs B on two, chest A on three, a non-casting helm on one; all else shares legs A, chest B, a casting helm.
    const slots = (i: number): Record<string, Slot> => ({
      legs: { asset: i === 0 || i === 1 ? 'asset-legs-b' : 'asset-legs-a' },
      chest: { asset: i >= 2 && i <= 4 ? 'asset-chest-a' : 'asset-chest-b' },
      head: { asset: 'asset-helm', ...(i === 5 ? { castShadow: false as const } : {}) },
    });
    const w = await world({ pool: true, slots });
    const camera = viewCamera();
    frame(w, camera);
    const keysA = new Set<string>();
    const batches = new Set<THREE.Mesh>();
    let aloneInView = 0;
    for (const [i, id] of w.ids.entries()) {
      for (const m of meshesOf(w, id)) {
        if (i < IN_A) keysA.add(keyOf(m));
        const d = w.batcher.drawOf(m) as THREE.Mesh | null;
        if (d !== null) batches.add(d);
        else if (i < IN_A) aloneInView += 1;
      }
    }
    // Rig body; legs A, B; chest A, B; helm casting and not.
    expect(keysA.size).toBe(7);
    let drawing = 0;
    for (const d of batches) if (drawnFor(d, w.scene, camera) > 0) drawing += 1;
    expect(aloneInView).toBe(0);
    expect(drawing + aloneInView).toBeLessThanOrEqual(keysA.size);
    expect(drawing + aloneInView).toBe(keysA.size);
    expect(w.r.partsCounters().aloneBy).toEqual({});
    // Walking out of view and back regroups nothing (a skinned key has no world cell): only the view's draws change.
    const regroups = w.batcher.diagnostics().regroupsTotal;
    const walk = (dx: number): void => {
      for (const [i, id] of w.ids.entries()) {
        if (i >= IN_A) continue;
        w.holders.get(id)!.position.x += dx;
        w.batcher.moved(w.holders.get(id)!);
      }
      frame(w, camera);
    };
    walk(300);
    expect([...batches].filter((d) => drawnFor(d, w.scene, camera) > 0)).toHaveLength(0);
    walk(-300);
    expect([...batches].filter((d) => drawnFor(d, w.scene, camera) > 0)).toHaveLength(drawing);
    expect(w.batcher.diagnostics().regroupsTotal).toBe(regroups);
    w.r.dispose();
    w.batcher.dispose();
  });

  it('a character with run-time values, a see-through subject or its own look is drawn alone, counted by its reason; skin batching off draws every one alone', async () => {
    const w = await world({ pool: true, count: 24 });
    const camera = viewCamera();
    frame(w, camera);
    expect(w.r.partsCounters()).toMatchObject({ alone: 0 });
    const touch = (id: string, mark: (m: THREE.SkinnedMesh) => void): void => {
      for (const m of meshesOf(w, id)) mark(m);
      w.batcher.touch(w.holders.get(id)!);
    };
    touch('c0', (m) => void (m.userData[RUNTIME_VALUES_KEY] = { values: {} }));
    touch('c1', (m) => void (m.userData[SUBJECT_DRAW_KEY] = true));
    setEntityLook(w.holders.get('c2')!, { emissive: '#ff4000' });
    w.batcher.touch(w.holders.get('c2')!);
    frame(w, camera);
    const reasons: Record<string, string> = { c0: 'run-time material parameters', c1: 'see-through subject', c2: 'own material' };
    for (const [id, why] of Object.entries(reasons)) {
      for (const m of meshesOf(w, id)) {
        expect(w.batcher.drawOf(m), `${id} alone`).toBeNull();
        expect(batchRefusal(m)).toBe(why);
      }
    }
    const parts = w.r.partsCounters();
    expect(parts.aloneBy).toEqual({ 'run-time material parameters': 4, 'see-through subject': 4, 'own material': 4 });
    expect(parts.alone).toBe(12);
    // The others stay batched; their characters alone are written by three's draw, not the pool.
    for (const m of meshesOf(w, 'c3')) expect(w.batcher.drawOf(m)).not.toBeNull();
    expect(w.pool!.counts().written).toBe(21);
    w.r.dispose();
    w.batcher.dispose();

    const off = await world({ pool: false, count: 12 });
    frame(off, camera);
    expect(off.batcher.diagnostics().groups).toBe(0);
    expect(off.r.partsCounters()).toMatchObject({ instanced: 0, alone: 48, aloneBy: { skinned: 48 }, palettes: 0 });
    off.r.dispose();
    off.batcher.dispose();
  });

  it('a vertex skinned by the JS form of the shader, from the pool at its base, is where three skins it, this frame and last', async () => {
    const w = await world({ pool: true, count: 16 });
    const camera = viewCamera();
    const rand = mulberry32(17);
    const s = (k: number): number => (rand() * 2 - 1) * k;
    const pose = (): void => {
      for (const id of w.ids) {
        const g = w.holders.get(id)!;
        g.position.set(s(40), s(3), s(40));
        g.rotation.set(s(0.3), s(Math.PI), s(0.3));
        g.scale.setScalar(0.7 + rand());
        const sk = meshesOf(w, id)[0]!.skeleton;
        for (const b of sk.bones) b.rotation.set(s(0.6), s(0.6), s(0.6));
        w.batcher.moved(g);
      }
    };
    const v = new THREE.Vector3();
    const p = new THREE.Vector3();
    const out = new THREE.Vector3();
    const joints = [0, 0, 0, 0];
    const weights = [0, 0, 0, 0];
    /** Where three puts each checked vertex now, per character mesh. */
    const threeSkins = (): Map<THREE.SkinnedMesh, THREE.Vector3[]> => {
      const at = new Map<THREE.SkinnedMesh, THREE.Vector3[]>();
      for (const id of w.ids) {
        for (const m of meshesOf(w, id)) {
          m.skeleton.update();
          const pos = m.geometry.getAttribute('position');
          const list: THREE.Vector3[] = [];
          for (let i = 0; i < pos.count; i += 7) list.push(m.applyBoneTransform(i, v.fromBufferAttribute(pos, i)).applyMatrix4(m.matrixWorld).clone());
          at.set(m, list);
        }
      }
      return at;
    };
    const poolSkins = (m: THREE.SkinnedMesh, previous: boolean): THREE.Vector3[] => {
      const pos = m.geometry.getAttribute('position');
      const idx = m.geometry.getAttribute('skinIndex');
      const wt = m.geometry.getAttribute('skinWeight');
      const baseOf = w.pool!.baseOf(m.skeleton)!;
      const list: THREE.Vector3[] = [];
      for (let i = 0; i < pos.count; i += 7) {
        for (let k = 0; k < 4; k++) {
          joints[k] = idx.getComponent(i, k);
          weights[k] = wt.getComponent(i, k);
        }
        list.push(skinnedFromPool(w.pool!.attribute.array as Float32Array, w.pool!.frameValue, baseOf, joints, weights, groupBindOf(m.geometry)!, p.fromBufferAttribute(pos, i), previous, out).clone());
      }
      return list;
    };
    let worst = 0;
    let checked = 0;
    const compare = (a: THREE.Vector3[], b: THREE.Vector3[]): void => {
      expect(a.length).toBe(b.length);
      a.forEach((x, k) => {
        worst = Math.max(worst, x.distanceTo(b[k]!));
        checked += 1;
      });
    };
    pose();
    frame(w, camera);
    const first = threeSkins();
    for (const [m, at] of first) {
      expect(w.batcher.drawOf(m)).not.toBeNull();
      expect(m.userData[SKIN_POOL_KEY]).toBe(w.pool);
      compare(poolSkins(m, false), at);
    }
    pose();
    frame(w, camera);
    const second = threeSkins();
    for (const [m, at] of second) {
      compare(poolSkins(m, false), at);
      // Last frame's half: the first pose.
      compare(poolSkins(m, true), first.get(m)!);
    }
    expect(checked).toBeGreaterThan(200);
    // Float32 palettes against three's float64 sums, over characters up to 60 m out and 1.7× scaled.
    expect(worst).toBeLessThan(2e-4);
    w.r.dispose();
    w.batcher.dispose();
  });

  it('the programs: colour, shadow, culled-table and velocity builds read the skin attributes and the pool, within the vertex stage storage buffers', async () => {
    const w = await world({ pool: true, count: 4 });
    frame(w, viewCamera());
    const member = meshesOf(w, 'c0').find((m) => m.userData['__tlPart'] === 'chest')!;
    const material = new MeshStandardNodeMaterial();
    const geometry = member.geometry;
    const skinned = createAttributeInstancedMesh(geometry, material, 16, { paletteBases: true, sphere: new THREE.Sphere(new THREE.Vector3(), 1) });
    const plain = createAttributeInstancedMesh(geometry, material, 16);
    for (const inst of [skinned, plain]) {
      inst.count = 2;
      inst.markChanged();
    }
    skinned.mesh.userData[SKIN_DRAW_KEY] = { pool: w.pool, bind: groupBindOf(geometry) };
    const build = (mesh: THREE.Mesh, o: { velocity?: boolean; material?: THREE.Material } = {}): { vertex: string; storage: number } => {
      const renderer = wgslRenderer();
      if (o.velocity === true) renderer.setMRT(mrt({ output, velocity }));
      const scene = litScene();
      scene.add(mesh);
      const was = mesh.material;
      if (o.material !== undefined) mesh.material = o.material;
      const backend = (renderer as unknown as { backend: { createNodeBuilder(o: THREE.Object3D, r: unknown): { scene: unknown; camera: unknown; material: unknown; build(): void; vertexShader: string; getBindings(): { bindings: { isStorageBuffer?: boolean; visibility: number }[] }[] } } }).backend;
      const b = backend.createNodeBuilder(mesh, renderer);
      b.scene = scene;
      b.camera = new THREE.PerspectiveCamera();
      b.material = mesh.material;
      b.build();
      mesh.material = was;
      let storage = 0;
      for (const g of b.getBindings()) for (const x of g.bindings) if (x.isStorageBuffer === true && (x.visibility & 1) !== 0) storage += 1;
      return { vertex: b.vertexShader, storage };
    };
    const colour = build(skinned.mesh);
    const columns = build(plain.mesh);
    const velocityBuild = build(skinned.mesh, { velocity: true });
    // The renderer's shadow pass draws with a plain node material of its own over the batch's geometry.
    const shadow = build(skinned.mesh, { material: new NodeMaterial() });
    skinned.markCulled(true);
    const culled = build(skinned.mesh);
    /** A joint's matrix read at this frame's half (`frame & 1`) × the matrices a half (`frame >> 1`) + the base + the joint. */
    const now = /\( render\.(\w+) & 1u \) \* \( render\.\1 >> 1u \) \) \+ \w+ \) \+ skinIndex\.[xyzw] \) \* 4u/g;
    /** The same at last frame's half (`1 - (frame & 1)`). */
    const before = /\( 1u - \( render\.(\w+) & 1u \) \) \* \( render\.\1 >> 1u \) \) \+ \w+ \) \+ skinIndex\.[xyzw] \) \* 4u/g;
    const count = (re: RegExp, text: string): number => (text.match(re) ?? []).length;
    for (const [name, b] of Object.entries({ colour, shadow, culled, velocity: velocityBuild })) {
      // Four joints of this frame's palette, weighted by the skin's weights; the position is the weighted sum (three's form).
      expect(count(now, b.vertex), name).toBe(4);
      expect(b.vertex, name).toMatch(/positionLocal = \( \( \( \( \( skinWeight\.x \* \w+ \) \* \w+ \) \+ .*skinWeight\.w.*\)\.xyz;/);
      // The palette base rides in the member's second column's w (through the culled list in the culled build).
      expect(b.vertex, name).toMatch(/u32\( (tlInstanceMatrix1|nodeVar\d+)\.w \)/);
      // The columns are not applied to the skinned position: the member's world turns its normal alone.
      const placed = b.vertex.split('\n').filter((l) => /\bposition(Local|Previous) = /.test(l));
      expect(placed.length, name).toBeGreaterThan(0);
      for (const line of placed) expect(line, name).not.toMatch(/tlInstanceMatrix[023]/);
      // One storage buffer more than the plain columns' build (the pool), within the stage's buffers.
      expect(b.storage, name).toBeLessThanOrEqual(STAGE_STORAGE_BUFFERS);
    }
    expect(colour.storage).toBe(columns.storage + 1);
    expect(columns.vertex).not.toMatch(/skinIndex/);
    // The normal is turned by the same weighted matrices and the bind, then by the member's world inverse and its transpose.
    const inverse = /(\w+) = tsl_inverse_mat3\( mat3x3<f32>\(.*tlInstanceMatrix0.*tlInstanceMatrix2/.exec(colour.vertex);
    expect(inverse).not.toBeNull();
    expect(colour.vertex).toMatch(new RegExp(`normalLocal = \\( transpose\\( ${inverse![1]} \\) \\* \\( ${inverse![1]} \\* \\( mat3x3<f32>\\(.*skinWeight\\.x`));
    // Only the velocity build reads last frame's half, for the previous position.
    expect(count(before, velocityBuild.vertex)).toBe(4);
    expect(velocityBuild.vertex).toMatch(/positionPrevious = \(.*skinWeight\.w.*\)\.xyz;/);
    for (const b of [colour, shadow, culled]) expect(count(before, b.vertex)).toBe(0);
    w.r.dispose();
    w.batcher.dispose();
  });

  it('names its counters in the diagnostics; the pool\'s bytes read under sceneObjects rise with characters and are 0 once they are unloaded', async () => {
    const before = residentBytes.read().sceneObjects ?? 0;
    const pool = new SkinPalettes();
    const camera = viewCamera();
    const few = await world({ pool, count: 24 });
    frame(few, camera);
    const d = partsDiagnostics(few.r)!;
    const c = few.r.partsCounters();
    expect(d).toMatchObject({ characters: 24, instanced: c.instanced, alone: c.alone, aloneBy: c.aloneBy, palettes: 24, draws: c.instanced + c.alone });
    expect(d.instanced).toBeGreaterThan(0);
    const fewBytes = (residentBytes.read().sceneObjects ?? 0) - before;
    expect(fewBytes).toBe(pool.bytes());
    expect(fewBytes).toBeGreaterThan(0);
    // More characters on the same pool: more bytes.
    const many = await world({ pool, count: COUNT });
    frame(many, camera);
    // `palettes` counts the pool's characters (one pool a page: here both realizations').
    expect(partsDiagnostics(many.r)).toMatchObject({ characters: COUNT, palettes: 24 + COUNT });
    expect((residentBytes.read().sceneObjects ?? 0) - before).toBeGreaterThan(fewBytes);
    // Unloaded: the characters leave the pool and its buffer goes with the last of them (the pool itself stays).
    many.r.dispose();
    many.batcher.dispose();
    expect(pool.counts().characters).toBe(24);
    few.r.dispose();
    few.batcher.dispose();
    expect(pool.counts().characters).toBe(0);
    expect(pool.bytes()).toBe(0);
    expect((residentBytes.read().sceneObjects ?? 0) - before).toBe(0);
    pool.dispose();
  });
});
