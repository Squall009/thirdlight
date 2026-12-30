/**
 * Stored copies through the GPU renderer: the blocks each draw lists per
 * frame hold every copy its level draws (each copy's level by its own
 * distance and size, the vertex stage's rule held to the CPU reference),
 * the passes take their share of a list, thinning, copies written in place,
 * a ray picking a copy, and one program for the draws of every set.
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';
import { INSTANCE_FLOATS } from '@thirdlight/project-model';

import { lodLevelOf } from '@thirdlight/shared';
import { INSTANCE_CULLER_KEY } from './attribute-instancing';
import { CopyBlocksCull } from './copies-cull';
import { BLOCK_FLOATS, copyDensityAt, prepareCopies } from './copies-prepare';
import { buildGpuCopySet, GPU_COPIES_KEY } from './copies-gpu';
import type { CopyRowsSource } from './copy-rows';
import { COPY_ROW_FLOATS } from './copy-rows-rule';
import { TAN_HALF_REFERENCE } from './instance-lod';
import { LOD_CULL_LEVEL_KEY, LodTuning } from './lod-switch';
import { InstanceOcclusion } from './occlusion-instances';
import { buildTaau } from './post-taau';
import { StaticShadowRevision } from './shadow-casters';
import { litScene, wgslOf, wgslRenderer } from './test-wgsl';
import { CullView, STATIC_SHADOW_CAMERA_KEY, VIEW_CULL_KEY, type ViewCullable } from './view-cull';
import type { ModelInstance } from './visual';
import { PAINT_MESH_KEY, vertexPaintDiagnostics, type PaintStream } from './vertex-paint-draw';

function copies(n: number, spread: number, scale = (_i: number): number => 1): Float32Array {
  const f = new Float32Array(n * INSTANCE_FLOATS);
  for (let i = 0; i < n; i += 1) {
    const o = i * INSTANCE_FLOATS;
    f[o] = (i % 100) * spread;
    f[o + 2] = Math.floor(i / 100) * spread;
    f[o + 6] = 1;
    f[o + 7] = f[o + 8] = f[o + 9] = scale(i);
  }
  return f;
}

function lodTemplate(cullAt?: number): { template: ModelInstance; near: THREE.BufferGeometry; far: THREE.BufferGeometry } {
  const root = new THREE.Group();
  const near = new THREE.BoxGeometry(1, 1, 1);
  const far = new THREE.BoxGeometry(0.9, 0.9, 0.9);
  const mat = new MeshStandardNodeMaterial();
  const lod = new THREE.LOD();
  lod.addLevel(new THREE.Mesh(near, mat), 0);
  lod.addLevel(new THREE.Mesh(far, mat), 30);
  if (cullAt !== undefined) {
    const none = new THREE.Group();
    none.userData[LOD_CULL_LEVEL_KEY] = true;
    lod.addLevel(none, cullAt);
  }
  root.add(lod);
  return { template: { glbRoot: root } as unknown as ModelInstance, near, far };
}

function camera(eye: [number, number, number], at: [number, number, number]): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 5000);
  cam.position.set(...eye);
  cam.lookAt(...at);
  cam.updateMatrixWorld();
  return cam;
}

/** Cull the set's draws for a camera (what the adapter's view culler does each frame). */
function cullFor(meshes: readonly THREE.Mesh[], cam: THREE.Camera): CullView {
  const v = new CullView();
  v.set(cam);
  const groups = new Set(meshes.map((m) => (m.userData[VIEW_CULL_KEY] as ViewCullable).group!));
  for (const g of groups) g.cull(v);
  return v;
}

/** The copies (buffer indices) a draw lists for a pass of `cam`, read through its list as the vertex stage does. */
function listed(mesh: THREE.Mesh, cam: THREE.Camera, order: Uint32Array): number[] {
  mesh.onBeforeRender(null as never, null as never, cam, mesh.geometry, mesh.material as THREE.Material, null as never);
  const draw = mesh.userData[GPU_COPIES_KEY] as { list: { data: Float32Array; header: number }; set: { block: number } };
  const n = (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount / draw.set.block;
  const out: number[] = [];
  const h = draw.list.header;
  for (let e = h; e < h + n; e++) for (let k = 0; k < draw.list.data[e * 4 + 1]!; k++) out.push(order[draw.list.data[e * 4]! + k]!);
  return out;
}

const drawsGeometry = (m: THREE.Mesh, g: THREE.BufferGeometry): boolean => m.geometry.getAttribute('position') === g.getAttribute('position');

describe('stored copies on the GPU', () => {
  it('counts its painted copies for the paint diagnostics (by their texels, not by the draw\'s vertices)', () => {
    const root = new THREE.Group();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new MeshStandardNodeMaterial());
    mesh.userData[PAINT_MESH_KEY] = 'box';
    root.add(mesh);
    const stream = { bytes: 64 } as unknown as PaintStream;
    // Three copies in a row, the middle one painted.
    const set = buildGpuCopySet({ glbRoot: root } as unknown as ModelInstance, copies(3, 2), 3, 'painted', { paint: { slotOf: (c) => (c === 1 ? 0 : -1), stream: () => stream } });
    const cam = camera([2, 3, -10], [2, 0, 0]);
    cullFor(set.meshes, cam);
    for (const m of set.meshes) m.onBeforeRender(null as never, null as never, cam, m.geometry, m.material as THREE.Material, null as never);
    const d = vertexPaintDiagnostics(set.group)!;
    expect(d.instancedDraws).toBeGreaterThan(0);
    expect(d.paintedInstances).toBe(d.instancedDraws);
    set.dispose();
  });

  it('each level\'s draw lists every copy its own distance and size put there; the static map draws all at the detailed level', () => {
    const { template, near, far } = lodTemplate(60);
    // 5000 copies 2 m apart, sizes 0.5–1.5: a copy switches at 30 m × its size and is culled at 60 m × its size.
    const size = (i: number): number => 0.5 + (i % 7) / 6;
    const f = copies(5000, 2, size);
    const set = buildGpuCopySet(template, f, 5000, 'lod', { tuning: new LodTuning(), lodPerCopy: true });
    expect(set.count).toBe(5000);
    expect(set.chunks).toBeGreaterThan(1);
    const scene = new THREE.Scene();
    scene.add(set.group);
    scene.updateMatrixWorld(true);
    const eye: [number, number, number] = [0, 10, 0];
    const cam = camera(eye, [100, 0, 50]);
    cullFor(set.meshes, cam);
    const order = prepareCopies(f, 5000).order;
    const distance = (i: number): number => Math.hypot(f[i * 10]! - eye[0], eye[1], f[i * 10 + 2]! - eye[2]);
    const levelOf = (i: number): number => lodLevelOf([0, 30, 60], distance(i), size(i));
    // A draw that casts nothing: a static map draws none of it.
    const shadow = new THREE.OrthographicCamera();
    const staticCam = new THREE.OrthographicCamera();
    staticCam.userData[STATIC_SHADOW_CAMERA_KEY] = true;
    expect(set.meshes.filter((m) => drawsGeometry(m, near)).flatMap((m) => listed(m, staticCam, order))).toHaveLength(0);
    // A shadow pass (any other camera) of a set that casts lists every candidate block; each copy at level 0 or 1 is in its level's list.
    for (const m of set.meshes) m.castShadow = true;
    const nearListed = new Set(set.meshes.filter((m) => drawsGeometry(m, near)).flatMap((m) => listed(m, shadow, order)));
    const farListed = new Set(set.meshes.filter((m) => drawsGeometry(m, far)).flatMap((m) => listed(m, shadow, order)));
    let n0 = 0;
    let n1 = 0;
    for (let i = 0; i < 5000; i++) {
      const l = levelOf(i);
      if (l === 0) {
        n0 += 1;
        expect(nearListed.has(i)).toBe(true);
      } else if (l === 1) {
        n1 += 1;
        expect(farListed.has(i)).toBe(true);
      }
    }
    // A block lies in few lists: far fewer copies listed than the set holds twice over.
    expect(nearListed.size + farListed.size).toBeLessThan(5000 * 0.8);
    const stats = set.stats();
    expect(stats.byLevel.slice(0, 2)).toEqual([n0, n1]);
    expect(stats.culled).toBe(5000 - n0 - n1);
    expect(stats.thinned).toBe(0);
    // The view's pass lists the blocks it sees, a subset of the candidates.
    const seen = set.meshes.filter((m) => drawsGeometry(m, near)).flatMap((m) => listed(m, cam, order));
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((i) => nearListed.has(i))).toBe(true);
    // A cached static shadow map draws every copy at the most detailed level of a set that casts, none at others.
    expect(set.meshes.filter((m) => drawsGeometry(m, near)).flatMap((m) => listed(m, staticCam, order))).toHaveLength(5000);
    expect(set.meshes.filter((m) => drawsGeometry(m, far)).flatMap((m) => listed(m, staticCam, order))).toHaveLength(0);
    set.dispose();
    expect(set.group.parent).toBeNull();
  });

  it('by default each block draws one level, picked at its centre: listed once, by one level\'s draws', () => {
    const { template, near, far } = lodTemplate(60);
    const f = copies(5000, 2);
    const set = buildGpuCopySet(template, f, 5000, 'blocks', { tuning: new LodTuning() });
    const scene = new THREE.Scene();
    scene.add(set.group);
    scene.updateMatrixWorld(true);
    cullFor(set.meshes, camera([0, 10, 0], [100, 0, 50]));
    const order = prepareCopies(f, 5000).order;
    const cam = new THREE.OrthographicCamera();
    for (const m of set.meshes) m.castShadow = true;
    const nearListed = set.meshes.filter((m) => drawsGeometry(m, near)).flatMap((m) => listed(m, cam, order));
    const farListed = new Set(set.meshes.filter((m) => drawsGeometry(m, far)).flatMap((m) => listed(m, cam, order)));
    expect(nearListed.length).toBeGreaterThan(0);
    expect(farListed.size).toBeGreaterThan(0);
    expect(nearListed.some((i) => farListed.has(i))).toBe(false);
    const stats = set.stats();
    expect(stats.byLevel.slice(0, 2)).toEqual([nearListed.length, farListed.size]);
    expect(stats.culled).toBe(5000 - nearListed.length - farListed.size);
    set.dispose();
  });

  it('the temporal upscale\'s jitter keeps the view the copies were culled for: its draws list only the copies in view', () => {
    const { template, near } = lodTemplate();
    const f = copies(5000, 2);
    const set = buildGpuCopySet(template, f, 5000, 'jitter', { tuning: new LodTuning() });
    const scene = new THREE.Scene();
    scene.add(set.group);
    scene.updateMatrixWorld(true);
    // The canvas's lens (1280 × 720); the input drawn at two thirds of it is 853 × 480, a slightly narrower aspect.
    const cam = new THREE.PerspectiveCamera(60, 1280 / 720, 0.1, 5000);
    // In the middle of the field, looking along it: about half of the near copies are behind the eye.
    cam.position.set(100, 10, 50);
    cam.lookAt(200, 0, 50);
    cam.updateMatrixWorld();
    cam.updateProjectionMatrix();
    const view = cullFor(set.meshes, cam);
    const order = prepareCopies(f, 5000).order;
    const nearDraws = set.meshes.filter((m) => drawsGeometry(m, near));
    const count = (c: THREE.Camera): number => nearDraws.flatMap((m) => listed(m, c, order)).length;
    const inView = count(cam);
    for (const m of set.meshes) m.castShadow = true;
    const all = count(new THREE.OrthographicCamera());
    expect(inView).toBeGreaterThan(0);
    expect(inView).toBeLessThan(all);
    const target = new THREE.RenderTarget(853, 480);
    const stage = buildTaau({ beauty: { node: TSL.texture(target.texture), target }, depth: TSL.texture(new THREE.Texture()), motion: TSL.texture(new THREE.Texture()), camera: cam, size: () => target, room: null });
    const node = stage.output as unknown as { setViewOffset(w: number, h: number): void; clearViewOffset(): void };
    const before = [...cam.projectionMatrix.elements];
    for (let frame = 0; frame < 3; frame += 1) {
      node.setViewOffset(853, 480);
      expect(cam.view?.enabled).toBe(true);
      // The jitter moves the projection's two offset entries only; the lens is the one culled with.
      expect(cam.aspect).toBe(1280 / 720);
      const moved = cam.projectionMatrix.elements.flatMap((e, k) => (e !== before[k] ? [k] : []));
      expect(moved.length).toBeGreaterThan(0);
      expect(moved.every((k) => k === 8 || k === 9)).toBe(true);
      expect(view.is(cam)).toBe(true);
      expect(count(cam)).toBe(inView);
      node.clearViewOffset();
    }
    // three's own offset takes the input's aspect: a lens the view was not culled with, so every listed copy is drawn.
    cam.setViewOffset(853, 480, 0.25, -0.25, 853, 480);
    expect(view.is(cam)).toBe(false);
    expect(count(cam)).toBe(all);
    cam.clearViewOffset();
    stage.dispose();
    set.dispose();
  });

  it('counts the triangles each level\'s copies draw (a level\'s meshes × its copies)', () => {
    const root = new THREE.Group();
    const mat = new MeshStandardNodeMaterial();
    const lod = new THREE.LOD();
    lod.addLevel(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat), 0);
    lod.addLevel(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat), 30);
    root.add(lod);
    const f = copies(5000, 2);
    const set = buildGpuCopySet({ glbRoot: root } as unknown as ModelInstance, f, 5000, 'tris', { tuning: new LodTuning() });
    const scene = new THREE.Scene();
    scene.add(set.group);
    scene.updateMatrixWorld(true);
    cullFor(set.meshes, camera([0, 10, 0], [100, 0, 50]));
    const stats = set.stats();
    expect(stats.byLevel[0]).toBeGreaterThan(0);
    expect(stats.byLevel[1]).toBeGreaterThan(0);
    // The box draws 12 triangles a copy, the plane 2.
    expect(stats.trianglesByLevel?.slice(0, 2)).toEqual([stats.byLevel[0]! * 12, stats.byLevel[1]! * 2]);
    set.dispose();
  });

  it('thins copies by their rank past the falloff, as the CPU reference does', () => {
    const { template } = lodTemplate();
    const f = copies(4000, 3);
    const density = { start: 0.2, end: 0.05, min: 0.25 };
    const set = buildGpuCopySet(template, f, 4000, 'thin', { density, lodPerCopy: true });
    const scene = new THREE.Scene();
    scene.add(set.group);
    scene.updateMatrixWorld(true);
    cullFor(set.meshes, camera([0, 5, 0], [100, 0, 100]));
    const radius = Math.sqrt(3) / 2;
    const from = radius / (TAN_HALF_REFERENCE * density.start);
    const to = radius / (TAN_HALF_REFERENCE * density.end);
    const prepared = prepareCopies(f, 4000);
    let thinned = 0;
    for (let s = 0; s < 4000; s++) {
      const i = prepared.order[s]!;
      const d = Math.hypot(f[i * 10]!, 5, f[i * 10 + 2]!);
      if (prepared.texels[s * 12 + 3]! >= copyDensityAt(d, from, to, density.min)) thinned += 1;
    }
    expect(thinned).toBeGreaterThan(1000);
    expect(set.stats().thinned).toBe(thinned);
    set.dispose();
    // A falloff down to no copies (a blob disc's) lists no block wholly past it: those draws would draw nothing.
    const gone = buildGpuCopySet(template, f, 4000, 'blobs', { density: { ...density, min: 0 } });
    scene.add(gone.group);
    scene.updateMatrixWorld(true);
    cullFor(gone.meshes, camera([0, 5, 0], [100, 0, 100]));
    const order = prepareCopies(f, 4000).order;
    const listedNow = gone.meshes.flatMap((m) => listed(m, new THREE.OrthographicCamera(), order));
    expect(listedNow.length).toBeGreaterThan(0);
    expect(listedNow.length).toBeLessThan(4000);
    // Whole blocks (up to ~24 m across on this 3 m grid) round the falloff's end.
    expect(listedNow.every((i) => Math.hypot(f[i * 10]!, 5, f[i * 10 + 2]!) < to + 50)).toBe(true);
    let told = 0;
    for (const m of gone.meshes) m.addEventListener('dispose', () => void (told += 1));
    const draws = gone.meshes.length;
    gone.dispose();
    // The renderer lets go of what it made for the set's draws.
    expect(told).toBe(draws);
  });

  it('a copy written in place moves in its block (where it was and is told); a ray picks a copy by its index', () => {
    const { template } = lodTemplate();
    const f = copies(300, 4);
    const moved: number[][] = [];
    const set = buildGpuCopySet(template, f, 300, 'edit', { moved: (s) => moved.push([...s]) });
    const scene = new THREE.Scene();
    scene.add(set.group);
    set.group.position.set(10, 0, 0);
    scene.updateMatrixWorld(true);
    cullFor(set.meshes, camera([10, 20, -20], [10, 0, 0]));
    set.setCopy(5, [500, 0, 500, 0, 0, 0, 1, 1, 1, 1]);
    expect(moved).toHaveLength(1);
    // Before (the block round copy 5's place) and after (grown to hold 500, 500).
    expect(moved[0]!.length).toBe(8);
    const [x, y, z, r] = moved[0]!.slice(4);
    expect(Math.hypot(510 - x!, -y!, 500 - z!)).toBeLessThanOrEqual(r!);
    const box = set.copyBox(5)!;
    expect(box.containsPoint(new THREE.Vector3(510, 0, 500))).toBe(true);
    // A ray down onto copy 7 (at x 28, z 0, the set at x + 10).
    const ray = new THREE.Raycaster(new THREE.Vector3(38, 10, 0), new THREE.Vector3(0, -1, 0));
    const hits = ray.intersectObjects([...set.meshes], false);
    expect(hits.length).toBeGreaterThan(0);
    expect(set.copyOf(hits[0]!.object, hits[0]!.instanceId!)).toBe(7);
    // A copy shrunk to nothing is not picked.
    set.setCopy(7, [28, 0, 0, 0, 0, 0, 1, 0, 0, 0]);
    expect(ray.intersectObjects([...set.meshes], false).filter((h) => h.instanceId === 7)).toHaveLength(0);
    set.dispose();
  });

  it('blocks are compact on the ground and hold every copy once', () => {
    const f = copies(10000, 1);
    const p = prepareCopies(f, 10000);
    expect([...p.order].sort((a, b) => a - b)).toEqual([...Array(10000).keys()]);
    let widest = 0;
    for (let b = 0; b < p.blocks.length / BLOCK_FLOATS; b++) widest = Math.max(widest, p.blocks[b * BLOCK_FLOATS + 3]!);
    // 64 copies 1 m apart: a block is about an 8 × 8 m square (radius ~5.7 m), never a strip across the set.
    expect(widest).toBeLessThan(8);
  });

  it('a model of more than eight levels keeps every switch: its lists carry all its distances, and the vertex stage is the same program', () => {
    const root = new THREE.Group();
    const mat = new MeshStandardNodeMaterial();
    const lod = new THREE.LOD();
    for (let l = 0; l < 10; l += 1) lod.addLevel(new THREE.Mesh(new THREE.BoxGeometry(1, 1 - l * 0.05, 1), mat), l * 10);
    const none = new THREE.Group();
    none.userData[LOD_CULL_LEVEL_KEY] = true;
    lod.addLevel(none, 120);
    root.add(lod);
    const many = buildGpuCopySet({ glbRoot: root } as unknown as ModelInstance, copies(200, 2), 200, 'many', { tuning: new LodTuning(), lodPerCopy: true });
    expect(many.meshes).toHaveLength(10);
    const distances = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 120];
    for (const m of many.meshes) {
      const list = (m.userData[GPU_COPIES_KEY] as { list: { data: Float32Array; header: number } }).list;
      // Three fixed texels, then the 11 distances four a texel.
      expect(list.header).toBe(6);
      expect(list.data[5]).toBe(distances.length);
      expect(Array.from(list.data.subarray(12, 12 + distances.length))).toEqual(distances);
    }
    const few = buildGpuCopySet(lodTemplate(60).template, copies(50, 2), 50, 'few', { tuning: new LodTuning(), lodPerCopy: true });
    const renderer = wgslRenderer();
    const sa = litScene();
    sa.add(many.group);
    const sb = litScene();
    sb.add(few.group);
    expect(wgslOf(renderer, sa, many.meshes[0]!)).toBe(wgslOf(renderer, sb, few.meshes[0]!));
    many.dispose();
    few.dispose();
  });

  it('every set\'s draws build one vertex stage (their inputs bound per draw)', () => {
    const { template } = lodTemplate();
    const a = buildGpuCopySet(template, copies(50, 2), 50, 'a');
    const b = buildGpuCopySet(template, copies(900, 1), 900, 'b', { density: { start: 0.1, end: 0.05, min: 0.5 } });
    const renderer = wgslRenderer();
    const sa = litScene();
    sa.add(a.group);
    const sb = litScene();
    sb.add(b.group);
    const wa = wgslOf(renderer, sa, a.meshes[0]!);
    const wb = wgslOf(renderer, sb, b.meshes[0]!);
    expect(wa).toMatch(/instance_index/);
    expect(wa).toMatch(/textureLoad/);
    expect(wa).toBe(wb);
    a.dispose();
    b.dispose();
  });

  it('caches CopyBlocksCull.worldWhole and wholeScale across calls until forget()', () => {
    const f = copies(10, 2);
    const prepared = prepareCopies(f, 10);
    const cull = new CopyBlocksCull(prepared, 1);
    const bounds = new THREE.Sphere(new THREE.Vector3(1, 2, 3), 5);
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(10, 0, -4),
      new THREE.Quaternion(),
      new THREE.Vector3(2, 3, 2),
    );
    const w = m.elements;
    const first = cull.worldWhole(bounds, w);
    expect(first[0]).toBeCloseTo(12, 6);
    expect(first[1]).toBeCloseTo(6, 6);
    expect(first[2]).toBeCloseTo(2, 6);
    expect(first[3]).toBeCloseTo(15, 6);
    expect(cull.wholeScale).toBeCloseTo(3, 6);

    // Cached until forget(): mutating w does not recompute whole or wholeScale.
    m.makeTranslation(100, 0, 0);
    const cached = cull.worldWhole(bounds, m.elements);
    expect(cached[0]).toBeCloseTo(12, 6);
    expect(cull.wholeScale).toBeCloseTo(3, 6);

    // After forget(), worldWhole recomputes and wholeSide reuses the cached sphere.
    cull.forget();
    const updated = cull.worldWhole(bounds, m.elements);
    expect(updated[0]).toBeCloseTo(101, 6);
    expect(updated[3]).toBeCloseTo(5, 6);
    expect(cull.wholeScale).toBeCloseTo(1, 6);
    const view = new CullView();
    const cam = camera([101, 2, 20], [101, 2, 0]);
    view.set(cam);
    m.makeTranslation(-500, 0, -500);
    // Reuses the sphere cached by worldWhole before forget() is called.
    expect(cull.wholeSide(view, bounds, m.elements, 1)).toBeGreaterThanOrEqual(0);
    expect(cull.whole[0]).toBeCloseTo(101, 6);
    cull.forget();
    expect(cull.wholeSide(view, bounds, m.elements, 1)).toBe(0);
    expect(cull.whole[0]).toBeCloseTo(-499, 6);
  });

  it('short-circuits offscreen blocks in adopted rows mode while matching visibility on return', () => {
    const { template } = lodTemplate(200);
    const scene = new THREE.Scene();
    const occ = new InstanceOcclusion(wgslRenderer(), { drawing: 0, firstPass: () => true });
    scene.userData[INSTANCE_CULLER_KEY] = occ;
    const rev = new StaticShadowRevision();
    const set = buildGpuCopySet(template, copies(16, 4), 16, 'offscreen-rows', {
      chunkSize: 4,
      staticShadows: rev,
      lodPerCopy: true,
    });
    scene.add(set.group);
    scene.updateMatrixWorld(true);

    const view = new CullView();
    const facing = camera([4, 2, 25], [4, 0, 0]);
    view.set(facing);
    view.hasLocalShadows = false;
    cullFor(set.meshes, facing);
    const lists = set.meshes.map((m) => (m.userData[GPU_COPIES_KEY] as { list: { nView: number; nCand: number } }).list);
    expect(lists.some((l) => l.nView > 0)).toBe(true);

    // Move camera to face away from the set so all blocks are offscreen with no local shadows.
    const away = new CullView();
    const behind = camera([4, 2, 25], [4, 0, 100]);
    away.set(behind);
    away.hasLocalShadows = false;
    const group = (set.meshes[0]!.userData[VIEW_CULL_KEY] as ViewCullable).group!;
    group.cull(away);
    expect(lists.every((l) => l.nView === 0)).toBe(true);

    // Look back at the set: visibility and list counts recover identically.
    const back = new CullView();
    back.set(facing);
    back.hasLocalShadows = false;
    group.cull(back);
    expect(lists.some((l) => l.nView > 0)).toBe(true);

    set.dispose();
    occ.dispose();
  });
});

describe('copies that come and go in place', () => {
  const NOBODY = [0, 0, 0, 0, 0, 0, 1, 0, 0, 0];
  const standing = (x: number, size = 1): number[] => [x, 0, 0, 0, 0, 0, 1, size, size, size];

  /** A set with a place for each of `xs`: a copy there, or nobody (null). */
  function places(...xs: readonly (number | null)[]) {
    const f = Float32Array.from(xs.flatMap((x) => (x === null ? NOBODY : standing(x))));
    const told: number[][] = [];
    let bounded = 0;
    const prepared = prepareCopies(f, xs.length, { copiesPerChunk: Number.MAX_SAFE_INTEGER, block: 1 });
    const set = buildGpuCopySet(lodTemplate().template, f, xs.length, 'plants', { comesAndGoes: true, moved: (s) => void told.push([...s]), bounded: () => void (bounded += 1), preparedCopies: prepared });
    const held = (x: number): boolean => set.meshes.every((m) => m.geometry.boundingSphere!.containsPoint(new THREE.Vector3(x, 0, 0)));
    return { set, told, held, bounded: () => bounded };
  }

  it('one of no size is not there: it is not counted, not looked for and not told of', () => {
    const { set, told } = places(0, 10, null, null);
    /** Those in view from near by, where all of them draw the detailed level. */
    const seen = (): number => {
      cullFor(set.meshes, camera([10, 16, -16], [10, 0, 0]));
      const { inView, byLevel } = set.stats();
      expect(byLevel[0]).toBe(inView);
      return inView;
    };
    expect([set.stats().copies, seen()]).toEqual([2, 2]);
    set.setCopies([{ index: 2, transform: standing(20) }]);
    // Where it is now; nothing was there before.
    expect(told.splice(0).map((t) => [t.length, t[0]])).toEqual([[4, 20]]);
    expect([set.stats().copies, seen()]).toEqual([3, 3]);
    // One goes as another comes into its place: where the one was, and where the other is.
    set.setCopies([{ index: 0, transform: standing(5) }, { index: 1, transform: NOBODY }]);
    expect(told.splice(0)[0]!.filter((_, i) => i % 4 === 0).sort((a, b) => a - b)).toEqual([0, 5, 10]);
    expect([set.stats().copies, seen()]).toEqual([2, 2]);
    set.dispose();
  });

  it('what holds all of them grows ahead of them, and is told of only when it does', () => {
    const { set, held, bounded } = places(0, 40, null, null);
    expect([held(0), held(40), held(120), bounded()]).toEqual([true, true, false, 0]);
    set.setCopies([{ index: 2, transform: standing(42) }]);
    expect([held(42), bounded()]).toEqual([true, 0]);
    set.setCopies([{ index: 3, transform: standing(120) }]);
    expect([held(0), held(42), held(120), bounded()]).toEqual([true, true, true, 1]);
    // They go: it stays, for whoever comes there next.
    set.setCopies([0, 1, 2, 3].map((index) => ({ index, transform: NOBODY })));
    expect([held(0), held(120), bounded(), set.stats().copies]).toEqual([true, true, 1, 0]);
    set.setCopies([{ index: 0, transform: standing(300) }]);
    expect([held(0), held(120), held(300), bounded()]).toEqual([true, true, true, 2]);
    set.dispose();
  });

  it('one that fades stays where it is: only the word of its row is another', () => {
    const { set, told, bounded } = places(0, 10, null);
    let rows: CopyRowsSource | null = null;
    const scene = new THREE.Scene();
    scene.userData[INSTANCE_CULLER_KEY] = { adoptCopies: (src: CopyRowsSource) => ((rows = src), true), forgetCopies: () => undefined, copySets: { rowOf: () => ({}) }, copyBuffers: () => ({}), drawCopies: () => undefined };
    const first = set.meshes[0]! as unknown as { onBeforeRender: (r: unknown, s: THREE.Scene, c: THREE.Camera) => void };
    first.onBeforeRender(null, scene, new THREE.PerspectiveCamera());
    /** A copy's place, size and presence word in its row. */
    const row = (x: number): number[] => {
      const m = new Float32Array(rows!.count * COPY_ROW_FLOATS);
      rows!.writeCopies(m, 0);
      const at = Array.from({ length: rows!.count }, (_, i) => i * COPY_ROW_FLOATS).find((o) => m[o] === x && m[o + 12]! > 0)!;
      return [m[at]!, m[at + 12]!, m[at + 14]!];
    };
    expect(row(10)).toEqual([10, 1, 0]);
    const version = rows!.copiesVersion;
    set.setCopies([{ index: 1, presence: -3 }]);
    expect(row(10)).toEqual([10, 1, -3]);
    expect(rows!.copiesVersion).toBeGreaterThan(version);
    expect([told, bounded()]).toEqual([[], 0]);
    // The same word again: nothing is written anew.
    const after = rows!.copiesVersion;
    set.setCopies([{ index: 1, presence: -3 }]);
    expect(rows!.copiesVersion).toBe(after);
    // It is gone, and one that is simply there comes into its place.
    set.setCopies([{ index: 1, transform: standing(30), presence: 0 }]);
    expect(row(30)).toEqual([30, 1, 0]);
    set.dispose();
  });
});
