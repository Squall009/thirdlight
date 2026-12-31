/**
 * Merged render objects for stored copies' rows: grouping across all key
 * fields, per-object opt-outs, pool lease acquisition/release, in-place
 * `indirectOffset` refilling, two-pass hand-off counts over 200 rows in 6
 * groups (preserving late copies lifted to the next frame), `rowMerge=off`
 * fallback, static shadow pass offsets, and diagnostics forwarding.
 */
import * as THREE from 'three';
import { IndirectStorageBufferAttribute, StorageBufferAttribute } from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';

import { CULLED_COPIES_KEY } from './attribute-instancing';
import type { CopyDrawTable } from './copy-draw-table';
import {
  COPY_MERGED_GROUP_KEY,
  CopyMergedDraws,
  SHARED_ORIGIN_WORLD_KEY,
  copyRowWorldKey,
  type CopyMergedGroup,
} from './copy-merged-draws';
import { CopyRowsTable, pooledBaseVertexOf, pooledFirstOf, type CopyRow, type CopyRowsHost, type CopyRowsShare, type CopyRowsSource } from './copy-rows';
import { COPY_ROW_KEY, type CopyRowDraw } from './copy-rows-draw';
import { SET_UP_AGAIN_KEY } from './draw-hooks';
import { LodTuning } from './lod-switch';
import { ROOT_COLOUR_KEY } from './node-materials';
import { OccludeeRegistry } from './occludees';
import { NOT_OCCLUDER_KEY } from './occluders';
import { ARGS_OTHER, ARGS_PASS, ARGS_POOLED, ARGS_STRIDE, COPY_ROWS_LAYOUT as LAYOUT, FLAG_SELECTED, TABLE_STRIDE } from './occlusion-dispatches';
import { InstanceOcclusion } from './occlusion-instances';
import { type LateCopies } from './occlusion-instances-rule';
import { RangeAllocator } from './range-allocator';
import { TwoPassFrame } from './occlusion-passes';
import { wgslRenderer } from './test-wgsl';
import { PAINT_STREAM_KEY } from './vertex-paint-draw';
import { CullView } from './view-cull';
import { WIND_REACH_KEY } from './wind-reach';

function rendererWithFeature(hasFirstInstance: boolean) {
  const r = wgslRenderer();
  (r as unknown as { compute: () => void }).compute = () => undefined;
  (r as unknown as { backend: { device?: { features?: { has(name: string): boolean } } } }).backend.device = {
    features: { has: (name: string) => name === 'indirect-first-instance' && hasFirstInstance },
  };
  return r;
}

function makeHost(initial = 8192): CopyRowsHost {
  const alloc = new RangeAllocator(initial);
  const copies = new RangeAllocator(initial);
  const rows = new RangeAllocator(64);
  const u32 = (n: number): StorageBufferAttribute => new StorageBufferAttribute(new Uint32Array(n), 1);
  return {
    alloc: (n) => alloc.alloc(n),
    release: (b, n) => alloc.release(b, n),
    allocCopies: (n) => copies.alloc(n),
    releaseCopies: (b, n) => copies.release(b, n),
    takeRows: (n) => rows.alloc(n),
    giveRows: (at, n) => rows.release(at, n),
    matrices: new StorageBufferAttribute(new Float32Array(initial * 16), 4),
    spheres: new StorageBufferAttribute(new Float32Array(initial * 4), 4),
    visible: u32(initial),
    slots: u32(initial),
    lists: u32(1 + initial * 2),
    dirtyMatrices: () => undefined,
    zeroVisible: () => undefined,
  };
}

function makeBoxGeo(seed: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(1 + seed * 0.01, 1, 1);
  return g;
}

function makeSource(opts: {
  count: number;
  meshes: ReadonlyArray<{
    mesh: THREE.Mesh;
    group?: number;
    level?: number;
    near?: boolean;
    staticAll?: boolean;
  }>;
  share?: CopyRowsShare | null;
  world?: THREE.Matrix4;
  shown?: () => boolean;
  drawn?: () => boolean;
  castsStatic?: () => boolean;
}): CopyRowsSource {
  return {
    count: opts.count,
    groups: [{ distances: [0], culls: false }],
    meshes: opts.meshes.map((m) => ({
      mesh: m.mesh,
      group: m.group ?? 0,
      level: m.level ?? 0,
      near: m.near ?? false,
      staticAll: m.staticAll ?? true,
    })),
    copiesVersion: 1,
    writeCopies: (target, at) => {
      for (let i = 0; i < opts.count; i += 1) {
        target.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, i * 2, 0, -10, 1], (at + i) * 16);
      }
      return null;
    },
    ...(opts.share !== undefined ? { share: opts.share } : {}),
    world: opts.world ?? new THREE.Matrix4(),
    modelReach: 1,
    modelCentre: [0, 0, 0],
    density: null,
    nearReach: null,
    blockLevels: () => null,
    tuning: new LodTuning(),
    vertexReach: () => 0,
    shown: opts.shown ?? (() => true),
    ...(opts.drawn !== undefined ? { drawn: opts.drawn } : {}),
    ...(opts.castsStatic !== undefined ? { castsStatic: opts.castsStatic } : {}),
    released: () => undefined,
  };
}

function makeCullView(camera: THREE.PerspectiveCamera): CullView {
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  const view = new CullView();
  view.set(camera);
  return view;
}

/**
 * Stand-in for three's render loop: walks every visible mesh through the
 * render-object function set by `TwoPassFrame`, records every object handed to
 * `renderer.renderObject`, and runs a nested shadow-caster count on the first
 * draw of each pass.
 */
function threeStandIn(renderer: unknown, frame: TwoPassFrame) {
  const r = renderer as { renderObject: (...a: unknown[]) => void; getRenderObjectFunction(): ((...a: unknown[]) => void) | null };
  const walked = { 1: 0, 2: 0 } as Record<1 | 2, number>;
  const drawn = { 1: [] as THREE.Object3D[], 2: [] as THREE.Object3D[] };
  const offsetsAtDraw = { 1: [] as number[][], 2: [] as number[][] };
  const instancesAtDraw = { 1: [] as number[], 2: [] as number[] };
  const casters: number[] = [];
  let shadowDrawn = false;
  r.renderObject = (object: unknown, scene: unknown, _camera: unknown, geometry: unknown) => {
    const pass = frame.drawing as 1 | 2;
    if (!shadowDrawn) {
      shadowDrawn = true;
      let n = 0;
      (scene as THREE.Scene).traverseVisible((o) => {
        if ((o as THREE.Mesh).isMesh === true && o.castShadow) n += 1;
      });
      casters.push(n);
    }
    const obj = object as THREE.Object3D;
    const g = geometry as THREE.BufferGeometry & { indirectOffset?: number | number[]; instanceCount?: number };
    drawn[pass].push(obj);
    offsetsAtDraw[pass].push(Array.isArray(g.indirectOffset) ? g.indirectOffset.slice() : []);
    instancesAtDraw[pass].push(g.instanceCount ?? -1);
  };
  const render = (s: THREE.Object3D, c: THREE.Camera): void => {
    const fn = r.getRenderObjectFunction()!;
    const pass = frame.drawing as 1 | 2;
    if (pass === 2) shadowDrawn = false;
    s.traverseVisible((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh !== true) return;
      walked[pass] += 1;
      fn(m, s, c, m.geometry, m.material, null, null, null, null);
    });
  };
  return { render, walked, drawn, offsetsAtDraw, instancesAtDraw, casters };
}

/** Build a scene with 200 copy-set rows split across 6 distinct origin-share groups. */
function build200RowScene(opts: { rowMerge: boolean; lateMode: LateCopies }) {
  const renderer = rendererWithFeature(true);
  const registry = new OccludeeRegistry();
  let frame: TwoPassFrame | null = null;
  const occ = new InstanceOcclusion(
    renderer,
    { get drawing() { return frame?.drawing ?? 0; }, firstPass: (o) => frame === null || !frame.secondPass(o) },
    undefined,
    undefined,
    undefined,
    opts.rowMerge,
  );
  occ.lateCopies.mode = opts.lateMode;
  frame = new TwoPassFrame(renderer, registry, occ);

  const scene = new THREE.Scene();
  const sets = new THREE.Group();
  scene.add(sets);

  // 6 groups across 200 rows: counts sum to 200 (40, 40, 30, 30, 30, 30).
  const groupCounts = [40, 40, 30, 30, 30, 30];
  const groupMaterials = groupCounts.map((_n, g) => new THREE.MeshStandardMaterial({ roughness: 0.2 + g * 0.12 }));
  const sharedWorld = new THREE.Matrix4();
  const allMeshes: THREE.Mesh[] = [];
  const shares: CopyRowsShare[] = [];

  for (let g = 0; g < groupCounts.length; g += 1) {
    const mat = groupMaterials[g]!;
    const n = groupCounts[g]!;
    const shareMeshes = [];
    for (let i = 0; i < n; i += 1) {
      const mesh = new THREE.Mesh(makeBoxGeo(g * 100 + i), mat);
      mesh.castShadow = true;
      sets.add(mesh);
      allMeshes.push(mesh);
      shareMeshes.push({ mesh, group: 0, level: 0, near: false, staticAll: true });
    }
    const share: CopyRowsShare = {
      name: `group-${g}`,
      groups: [{ distances: [0], culls: false }],
      meshes: shareMeshes,
      world: sharedWorld,
    };
    shares.push(share);
    const src = makeSource({ count: 4, meshes: shareMeshes, share, world: sharedWorld });
    expect(occ.adoptCopies(src)).toBe(true);
    for (const m of shareMeshes) m.mesh.userData[CULLED_COPIES_KEY] = occ.copySets.sharedRowOf(share, m.mesh);
  }

  const glass = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.5 }));
  const cutout = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
  cutout.userData[NOT_OCCLUDER_KEY] = true;
  for (const m of [glass, cutout]) {
    m.castShadow = true;
    scene.add(m);
  }
  const sun = new THREE.DirectionalLight();
  sun.castShadow = true;
  scene.add(sun);

  registry.sync(scene.children);
  expect(registry.get(cutout)?.role).toBe('none');

  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 200);
  const view = makeCullView(camera);
  return { renderer, occ, frame, scene, camera, view, groupCounts, allMeshes, glass, cutout };
}

describe('merged render objects', () => {
  it('merges 200 copy-set rows in 6 groups into 6 render objects in pass 1 and keeps late rows lifted in pass 2', () => {
    const { renderer, occ, frame, scene, camera, view, groupCounts, allMeshes, glass, cutout } = build200RowScene({
      rowMerge: true,
      lateMode: 'next',
    });

    occ.update([], camera, undefined, view);
    expect(occ.mergedPath).toBe('first-instance');
    expect(occ.mergedDraws.size).toBe(6);

    const standIn = threeStandIn(renderer, frame);
    frame.draw(standIn.render, scene, camera, { depthTexture: null } as unknown as THREE.RenderTarget);

    // First render hands exactly 6 merged group objects (transparent + role-none are walked, not drawn).
    expect(standIn.walked[1]).toBe(202);
    expect(standIn.drawn[1]).toHaveLength(6);
    for (let i = 0; i < 6; i += 1) {
      const obj = standIn.drawn[1][i]!;
      expect(obj.userData[COPY_MERGED_GROUP_KEY]).toBeInstanceOf(Object);
      expect(standIn.instancesAtDraw[1][i]!).toBeGreaterThanOrEqual(1);
    }
    const issuedCounts = standIn.offsetsAtDraw[1].map((a) => a.length).sort((a, b) => b - a);
    expect(issuedCounts).toEqual(groupCounts);

    // Second render: all 200 first-pass copy rows stay lifted (lateCopies='next'); only glass and cutout draw.
    expect(standIn.walked[2]).toBe(2);
    expect(new Set(standIn.drawn[2])).toEqual(new Set([glass, cutout]));
    expect(standIn.casters).toEqual([202, 202]);
    expect(allMeshes.every((m) => m.visible)).toBe(true);

    const diag = occ.diagnostics();
    expect(diag.copies.mergedDraws).toBe(6);
    expect(diag.copies.offsetsIssued).toBe(200);

    frame.dispose();
    occ.dispose();
  });

  it('draws no group in pass 1 that its recordings take, and tells them which it draws in that pass alone', () => {
    /** One frame of a scene whose matrices the frame knows are up to date, or that three walks itself: which groups the recordings were asked for, what they were told, and what pass 1 drew. */
    const drawn = (lateMode: LateCopies, listed: boolean, takes: (mesh: THREE.Mesh, all: THREE.Mesh[]) => boolean) => {
      const { renderer, occ, frame, scene, camera, view, allMeshes } = build200RowScene({ rowMerge: true, lateMode });
      scene.updateMatrixWorld(true);
      scene.matrixWorldAutoUpdate = !listed;
      occ.update([], camera, undefined, view);
      const groups = [...occ.mergedDraws.groups()].map((g) => g.mesh);
      const asked: THREE.Object3D[] = [];
      const told: unknown[][] = [];
      const nothing = (): void => undefined;
      Object.assign(frame, {
        recordedSecond: null,
        recorded: {
          begin: nothing, take: () => false, passedBy: () => null, walked: nothing, first: nothing, end: nothing, dispose: nothing,
          takeBeside: (mesh: THREE.Mesh) => asked.push(mesh) > 0 && takes(mesh, groups),
          drawing: () => told.push([]),
          drew: (...draw: unknown[]) => told.at(-1)!.push(...draw),
        },
      });
      const standIn = threeStandIn(renderer, frame);
      frame.draw(standIn.render, scene, camera, { depthTexture: null } as unknown as THREE.RenderTarget);
      expect(allMeshes.every((m) => m.visible)).toBe(true);
      frame.dispose();
      occ.dispose();
      return { groups, asked: new Set(asked), told, first: standIn.drawn[1] as THREE.Mesh[] };
    };
    const one = drawn('next', true, (mesh, all) => mesh === all[0]);
    expect(one.asked).toEqual(new Set(one.groups));
    expect(new Set(one.first)).toEqual(new Set(one.groups.slice(1)));
    expect(one.told).toEqual(one.first.map((mesh) => [mesh, mesh.material]));
    // (Its draws are handed on at a draw the frame listed, and three's own walk has no such list.)
    const walked = drawn('next', false, () => true);
    expect(walked.asked.size).toBe(0);
    expect(new Set(walked.first)).toEqual(new Set(walked.groups));
    // One drawn in both passes is drawn otherwise in each.
    const both = drawn('same', true, () => false);
    expect(new Set(both.first)).toEqual(new Set(both.groups));
    expect(both.told).toEqual(both.first.map(() => []));
  });

  it('hands all 6 groups in pass 2 too when lateCopies=same and only second-pass groups when mixed', () => {
    const { renderer, occ, frame, scene, camera, view, groupCounts, glass, cutout } = build200RowScene({
      rowMerge: true,
      lateMode: 'same',
    });

    occ.update([], camera, undefined, view);
    const standIn = threeStandIn(renderer, frame);
    frame.draw(standIn.render, scene, camera, { depthTexture: null } as unknown as THREE.RenderTarget);

    expect(standIn.drawn[1]).toHaveLength(6);
    expect(standIn.drawn[2]).toHaveLength(8);
    expect(standIn.drawn[2]).toContain(glass);
    expect(standIn.drawn[2]).toContain(cutout);
    const mergedIndices = standIn.drawn[2]
      .map((obj, idx) => (obj.userData[COPY_MERGED_GROUP_KEY] !== undefined ? idx : -1))
      .filter((idx) => idx >= 0);
    expect(mergedIndices).toHaveLength(6);
    expect(mergedIndices.map((idx) => standIn.offsetsAtDraw[2][idx]!.length).sort((a, b) => b - a)).toEqual(groupCounts);
    for (const idx of mergedIndices) expect(standIn.instancesAtDraw[2][idx]).toBeGreaterThanOrEqual(1);
    expect(occ.diagnostics().copies.mergedDraws).toBe(6);
    expect(occ.diagnostics().copies.offsetsIssued).toBe(400);

    frame.dispose();
    occ.dispose();
  });

  it('with lateCopies=next, hands only groups whose rows belong to the second pass with only those rows offsets', () => {
    const renderer = rendererWithFeature(true);
    const registry = new OccludeeRegistry();
    let frame: TwoPassFrame | null = null;
    const occ = new InstanceOcclusion(
      renderer,
      { get drawing() { return frame?.drawing ?? 0; }, firstPass: (o) => frame === null || !frame.secondPass(o) },
      undefined,
      undefined,
      undefined,
      true,
    );
    occ.lateCopies.mode = 'next';
    frame = new TwoPassFrame(renderer, registry, occ);

    const scene = new THREE.Scene();
    const mat = new THREE.MeshStandardMaterial();
    const firstMeshes = [0, 1, 2].map((i) => {
      const m = new THREE.Mesh(makeBoxGeo(i), mat);
      scene.add(m);
      return { mesh: m, group: 0, level: 0, near: false, staticAll: true };
    });
    const secondMeshes = [3, 4].map((i) => {
      const m = new THREE.Mesh(makeBoxGeo(i), mat);
      m.userData[NOT_OCCLUDER_KEY] = true;
      scene.add(m);
      return { mesh: m, group: 0, level: 0, near: false, staticAll: true };
    });
    const world = new THREE.Matrix4();
    const s1: CopyRowsShare = { groups: [{ distances: [0], culls: false }], meshes: firstMeshes, world };
    const s2: CopyRowsShare = { groups: [{ distances: [0], culls: false }], meshes: secondMeshes, world };
    occ.adoptCopies(makeSource({ count: 2, meshes: firstMeshes, share: s1, world }));
    occ.adoptCopies(makeSource({ count: 2, meshes: secondMeshes, share: s2, world }));
    for (const m of firstMeshes) m.mesh.userData[CULLED_COPIES_KEY] = occ.copySets.sharedRowOf(s1, m.mesh);
    for (const m of secondMeshes) m.mesh.userData[CULLED_COPIES_KEY] = occ.copySets.sharedRowOf(s2, m.mesh);

    registry.sync(scene.children);
    const camera = new THREE.PerspectiveCamera();
    const view = makeCullView(camera);
    occ.update([], camera, undefined, view);

    expect(occ.mergedDraws.size).toBe(2);
    const standIn = threeStandIn(renderer, frame);
    frame.draw(standIn.render, scene, camera, { depthTexture: null } as unknown as THREE.RenderTarget);

    // First pass draws the 3-row first-pass group; second pass draws only the 2-row second-pass group.
    expect(standIn.drawn[1]).toHaveLength(1);
    expect(standIn.offsetsAtDraw[1][0]).toHaveLength(3);
    expect(standIn.drawn[2]).toHaveLength(1);
    expect(standIn.offsetsAtDraw[2][0]).toHaveLength(2);
    expect(occ.diagnostics().copies.offsetsIssued).toBe(5);

    frame.dispose();
    occ.dispose();
  });

  it('with rowMerge=off hands all 200 individual row objects plus the other draws', () => {
    const { renderer, occ, frame, scene, camera, view, glass, cutout } = build200RowScene({
      rowMerge: false,
      lateMode: 'next',
    });

    occ.update([], camera, undefined, view);
    expect(occ.mergedPath).toBe('per-row');
    expect(occ.mergedDraws.size).toBe(0);

    const standIn = threeStandIn(renderer, frame);
    frame.draw(standIn.render, scene, camera, { depthTexture: null } as unknown as THREE.RenderTarget);

    expect(standIn.drawn[1]).toHaveLength(200);
    for (const obj of standIn.drawn[1]) {
      expect(obj.userData[COPY_MERGED_GROUP_KEY]).toBeUndefined();
    }
    expect(new Set(standIn.drawn[2])).toEqual(new Set([glass, cutout]));
    expect(occ.diagnostics().copies.mergedDraws).toBe(0);
    expect(occ.diagnostics().copies.offsetsIssued).toBe(0);

    frame.dispose();
    occ.dispose();
  });

  it('omits rows with emptied lists and does not hand empty groups to three', () => {
    const renderer = rendererWithFeature(true);
    const occ = new InstanceOcclusion(renderer, { drawing: 1, firstPass: () => true }, undefined, undefined, undefined, true);
    const mat = new THREE.MeshStandardMaterial();
    const sharedWorld = new THREE.Matrix4();
    const mA = new THREE.Mesh(makeBoxGeo(1), mat);
    const mB = new THREE.Mesh(makeBoxGeo(2), mat);
    const mEmpty = new THREE.Mesh(makeBoxGeo(3), mat);
    const shareA: CopyRowsShare = { groups: [{ distances: [0], culls: false }], meshes: [{ mesh: mA, group: 0, level: 0, near: false, staticAll: true }], world: sharedWorld };
    const shareB: CopyRowsShare = { groups: [{ distances: [0], culls: false }], meshes: [{ mesh: mB, group: 0, level: 0, near: false, staticAll: true }], world: sharedWorld };
    const shareE: CopyRowsShare = { groups: [{ distances: [0], culls: false }], meshes: [{ mesh: mEmpty, group: 0, level: 0, near: false, staticAll: true }], world: sharedWorld };

    let bDrawn = true;
    let eDrawn = false;
    occ.adoptCopies(makeSource({ count: 4, meshes: shareA.meshes as CopyRowsSource['meshes'], share: shareA, world: sharedWorld }));
    occ.adoptCopies(makeSource({ count: 4, meshes: shareB.meshes as CopyRowsSource['meshes'], share: shareB, world: sharedWorld, drawn: () => bDrawn }));
    occ.adoptCopies(makeSource({ count: 4, meshes: shareE.meshes as CopyRowsSource['meshes'], share: shareE, world: sharedWorld, drawn: () => eDrawn }));

    const camera = new THREE.PerspectiveCamera();
    const view = makeCullView(camera);
    occ.update([], camera, undefined, view);

    // One merged group holding mA and mB (mE is unlisted so detached/omitted).
    expect(occ.mergedDraws.size).toBe(1);
    const group = [...occ.mergedDraws.groups()][0]!;
    const firstOffsetsRef = group.offsets.first;
    occ.mergedDraws.beginPass('first');
    expect(occ.mergedDraws.takeForPass(mA, 'first')).toBe(group);
    expect(firstOffsetsRef).toHaveLength(2);

    // mB unwanted: it stays named at the place it has, which draws nothing now; mA alone is in view.
    const both = [...firstOffsetsRef];
    bDrawn = false;
    occ.update([], camera, undefined, view);
    occ.mergedDraws.beginPass('first');
    expect(occ.mergedDraws.takeForPass(mA, 'first')).toBe(group);
    expect(group.offsets.first).toBe(firstOffsetsRef);
    expect([group.offsets.first, group.inView]).toEqual([both, 1]);

    // Explicitly emptying every row in the group suppresses handing the group at all.
    const rowA = occ.copySets.sharedRowOf(shareA, mA)!;
    const mergedOnly = new CopyMergedDraws(() => null, 'first-instance', () => ({
      argsBuffer: new StorageBufferAttribute(new Uint32Array(30), 1) as never,
      staticArgsBuffer: new StorageBufferAttribute(new Uint32Array(10), 1) as never,
      ranEarly: false,
      ranLate: false,
    }));
    mergedOnly.sync([rowA], { firstPass: () => true, bothPasses: () => false });
    const g2 = [...mergedOnly.groups()][0]!;
    const ref2 = g2.offsets.first;
    mergedOnly.collectOffsets({
      argsStride: ARGS_STRIDE,
      argsPass: ARGS_PASS,
      argsOther: ARGS_OTHER,
      argsPooled: ARGS_POOLED,
      ran: true,
      ranEarly: false,
      ranLate: false,
      bothPasses: () => false,
      isRowListed: () => false,
    });
    expect(g2.offsets.first).toBe(ref2);
    expect(g2.offsets.first).toHaveLength(0);
    mergedOnly.beginPass('first');
    expect(mergedOnly.takeForPass(mA, 'first')).toBe('suppress');
    expect(mergedOnly.offsetsIssued).toBe(0);
    mergedOnly.dispose();

    eDrawn = true;
    occ.dispose();
  });

  it('keeps an own set under its world and a share of the same material in 2 separate groups, while merging origin shares across models', () => {
    const renderer = rendererWithFeature(true);
    const occ = new InstanceOcclusion(renderer, { drawing: 1, firstPass: () => true }, undefined, undefined, undefined, true);
    const mat = new THREE.MeshStandardMaterial();

    const originA = new THREE.Matrix4();
    const originB = new THREE.Matrix4();
    const ownWorld1 = new THREE.Matrix4();
    const ownWorld2 = new THREE.Matrix4();

    expect(copyRowWorldKey(originA, true)).toBe(SHARED_ORIGIN_WORLD_KEY);
    expect(copyRowWorldKey(originB, true)).toBe(SHARED_ORIGIN_WORLD_KEY);
    expect(copyRowWorldKey(ownWorld1, false)).not.toBe(SHARED_ORIGIN_WORLD_KEY);
    expect(copyRowWorldKey(ownWorld1, false)).not.toBe(copyRowWorldKey(ownWorld2, false));

    const mShareA = new THREE.Mesh(makeBoxGeo(1), mat);
    const mShareB = new THREE.Mesh(makeBoxGeo(2), mat);
    const mOwn1 = new THREE.Mesh(makeBoxGeo(3), mat);
    const mOwn2 = new THREE.Mesh(makeBoxGeo(4), mat);

    const shareA: CopyRowsShare = { groups: [{ distances: [0], culls: false }], meshes: [{ mesh: mShareA, group: 0, level: 0, near: false, staticAll: true }], world: originA };
    const shareB: CopyRowsShare = { groups: [{ distances: [0], culls: false }], meshes: [{ mesh: mShareB, group: 0, level: 0, near: false, staticAll: true }], world: originB };

    occ.adoptCopies(makeSource({ count: 4, meshes: shareA.meshes as CopyRowsSource['meshes'], share: shareA, world: originA }));
    occ.adoptCopies(makeSource({ count: 4, meshes: shareB.meshes as CopyRowsSource['meshes'], share: shareB, world: originB }));
    occ.adoptCopies(makeSource({ count: 4, meshes: [{ mesh: mOwn1, group: 0, level: 0, near: false, staticAll: true }], world: ownWorld1 }));

    const camera = new THREE.PerspectiveCamera();
    const view = makeCullView(camera);
    occ.update([], camera, undefined, view);

    // Two origin shares merge into 1 group; the own set stays in its own separate group -> 2 groups total.
    expect(occ.mergedDraws.size).toBe(2);
    const shareGroup = occ.mergedDraws.groupOfObject(mShareA)!;
    expect(occ.mergedDraws.groupOfObject(mShareB)).toBe(shareGroup);
    expect(occ.mergedDraws.groupOfObject(mOwn1)).not.toBe(shareGroup);
    // Distinct materials sharing a layout share one pool chunk while keeping separate merged geometries.
    const matC = new THREE.MeshStandardMaterial({ roughness: 0.5 });
    const mOtherMat = new THREE.Mesh(makeBoxGeo(5), matC);
    const shareC: CopyRowsShare = { groups: [{ distances: [0], culls: false }], meshes: [{ mesh: mOtherMat, group: 0, level: 0, near: false, staticAll: true }], world: originA };
    occ.adoptCopies(makeSource({ count: 4, meshes: shareC.meshes as CopyRowsSource['meshes'], share: shareC, world: originA }));
    occ.update([], camera, undefined, view);
    const groupC = occ.mergedDraws.groupOfObject(mOtherMat)!;
    expect(groupC).not.toBe(shareGroup);
    expect(groupC.chunk).toBe(shareGroup.chunk);
    expect(groupC.geometry).not.toBe(shareGroup.geometry);
    expect(occ.diagnostics().copies.poolChunks).toBe(1);

    // Adding a second own set under a different Matrix4 creates a 4th group.
    occ.adoptCopies(makeSource({ count: 4, meshes: [{ mesh: mOwn2, group: 0, level: 0, near: false, staticAll: true }], world: ownWorld2 }));
    occ.update([], camera, undefined, view);
    expect(occ.mergedDraws.size).toBe(4);
    expect(occ.diagnostics().copies.poolChunks).toBe(1);

    occ.dispose();
  });

  it('acquires pool leases on adopt (its rows\' place in the pool beside their own geometry\'s) and releases them on forget', () => {
    const table = new CopyRowsTable({ compute: () => undefined } as never, makeHost(), LAYOUT, undefined, 'first-instance');
    const mat = new THREE.MeshStandardMaterial();
    const m1 = new THREE.Mesh(makeBoxGeo(1), mat);
    const m2 = new THREE.Mesh(makeBoxGeo(2), mat);
    const src = makeSource({
      count: 6,
      meshes: [
        { mesh: m1, group: 0, level: 0, near: false, staticAll: true },
        { mesh: m2, group: 0, level: 0, near: false, staticAll: true },
      ],
    });

    expect(table.adopt(src)).toBe(true);
    const r1 = table.rowOf(src, m1)!;
    const r2 = table.rowOf(src, m2)!;
    expect(r1.poolLease).not.toBeNull();
    expect(r2.poolLease).not.toBeNull();
    expect(r1.poolLease!.chunk).toBe(r2.poolLease!.chunk);
    // One after the other in the pool's buffers; each from the start of its own.
    expect([pooledFirstOf(r1), pooledBaseVertexOf(r1)]).toEqual([r1.poolLease!.firstIndex, r1.poolLease!.baseVertex]);
    expect(pooledBaseVertexOf(r2)).toBe(pooledBaseVertexOf(r1) + r1.poolLease!.vertexCount);
    expect(pooledFirstOf(r2)).toBe(pooledFirstOf(r1) + r1.poolLease!.indexCount);
    for (const r of [r1, r2]) {
      expect([r.firstIndex, r.indexCount]).toEqual([0, r.poolLease!.indexCount]);
      const own = table.drawTable.readStaticArgs(r.tableIndex);
      const pooled = table.drawTable.readStaticArgs(r.tableIndex, true);
      expect([own.count, own.first, own.baseVertex]).toEqual([r.indexCount, 0, 0]);
      expect([pooled.count, pooled.first, pooled.baseVertex]).toEqual([r.indexCount, pooledFirstOf(r), pooledBaseVertexOf(r)]);
    }

    expect(table.diagnostics().poolChunks).toBe(1);
    expect(table.diagnostics().poolBytes).toBeGreaterThan(0);

    // Listing drains pending upload records while preserving update ranges.
    const rows: CopyRow[] = [];
    table.list(rows as unknown[], () => true);
    expect(r1.poolLease!.chunk.pendingUploadCount).toBe(0);

    // Forgetting releases both leases and disposes the empty chunk.
    table.forget(src);
    expect(table.diagnostics().poolChunks).toBe(0);
    expect(table.diagnostics().poolBytes).toBe(0);
    expect(table.diagnostics().poolFree).toBe(0);

    table.dispose();
  });

  it('reuses indirectOffset arrays in place across frames and excludes ineligible rows (transparent, paint, depth)', () => {
    const renderer = rendererWithFeature(true);
    const occ = new InstanceOcclusion(renderer, { drawing: 1, firstPass: () => true }, undefined, undefined, undefined, true);
    const mat = new THREE.MeshStandardMaterial();
    const transMat = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.4 });
    const world = new THREE.Matrix4();

    const mOk = new THREE.Mesh(makeBoxGeo(1), mat);
    const mTrans = new THREE.Mesh(makeBoxGeo(2), transMat);
    const mPaint = new THREE.Mesh(makeBoxGeo(3), mat);
    mPaint.userData[PAINT_STREAM_KEY] = {};
    const mDepth = new THREE.Mesh(makeBoxGeo(4), mat);
    const meshes = [
      { mesh: mOk, group: 0, level: 0, near: false, staticAll: true },
      { mesh: mTrans, group: 0, level: 0, near: false, staticAll: true },
      { mesh: mPaint, group: 0, level: 0, near: false, staticAll: true },
      { mesh: mDepth, group: 0, level: 0, near: false, staticAll: true },
    ];
    const share: CopyRowsShare = { groups: [{ distances: [0], culls: false }], meshes, world };
    const src = makeSource({ count: 4, meshes, share, world });
    occ.adoptCopies(src);
    const depthRow = occ.copySets.sharedRowOf(share, mDepth)!;
    depthRow.depth = { storage: new StorageBufferAttribute(new Float32Array(4), 1), width: 2, height: 2, reversed: false };

    const camera = new THREE.PerspectiveCamera();
    const view = makeCullView(camera);
    occ.update([], camera, undefined, view);

    expect(occ.mergedDraws.size).toBe(1);
    const group: CopyMergedGroup = occ.mergedDraws.groupOfObject(mOk)!;
    expect(group.members.size).toBe(1);
    expect(occ.mergedDraws.groupOfObject(mTrans)).toBeNull();
    expect(occ.mergedDraws.groupOfObject(mPaint)).toBeNull();
    expect(occ.mergedDraws.groupOfObject(mDepth)).toBeNull();

    const firstRef = group.offsets.first;
    const secondRef = group.offsets.second;
    const otherRef = group.offsets.other;
    const staticRef = group.offsets.static;

    occ.update([], camera, undefined, view);
    expect(group.offsets.first).toBe(firstRef);
    expect(group.offsets.second).toBe(secondRef);
    expect(group.offsets.other).toBe(otherRef);
    expect(group.offsets.static).toBe(staticRef);

    // Every handed geometry keeps instanceCount >= 1 and binds pass-level mode / useList.
    const rowDraw = group.mesh.userData[COPY_ROW_KEY] as CopyRowDraw;
    occ.mergedDraws.beginPass('static');
    const staticTaken = occ.mergedDraws.takeForPass(mOk, 'static');
    expect(staticTaken).toBe(group);
    expect(rowDraw.binding.mode).toBe(1);
    expect(rowDraw.binding.list).toBe(0);
    expect(group.geometry.instanceCount).toBeGreaterThanOrEqual(1);

    occ.dispose();
  });

  it('splits groups across receiveShadow, layers, side, renderOrder, shadowClass, and nearShadow', () => {
    const renderer = rendererWithFeature(true);
    const occ = new InstanceOcclusion(renderer, { drawing: 1, firstPass: () => true }, undefined, undefined, undefined, true);
    const matFront = new THREE.MeshStandardMaterial({ side: THREE.FrontSide });
    const matDouble = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide });
    const world = new THREE.Matrix4();

    const specs = [
      { mat: matFront, receiveShadow: true, layer: 0, order: 0, cast: true, staticAll: true, near: false },
      { mat: matFront, receiveShadow: false, layer: 0, order: 0, cast: true, staticAll: true, near: false },
      { mat: matFront, receiveShadow: true, layer: 1, order: 0, cast: true, staticAll: true, near: false },
      { mat: matFront, receiveShadow: true, layer: 0, order: 5, cast: true, staticAll: true, near: false },
      { mat: matFront, receiveShadow: true, layer: 0, order: 0, cast: false, staticAll: false, near: false },
      { mat: matFront, receiveShadow: true, layer: 0, order: 0, cast: true, staticAll: false, near: false },
      { mat: matFront, receiveShadow: true, layer: 0, order: 0, cast: true, staticAll: true, near: true },
      { mat: matDouble, receiveShadow: true, layer: 0, order: 0, cast: true, staticAll: true, near: false },
    ];
    const meshes = specs.map((sp, i) => {
      const m = new THREE.Mesh(makeBoxGeo(i), sp.mat);
      m.receiveShadow = sp.receiveShadow;
      m.layers.set(sp.layer);
      m.renderOrder = sp.order;
      m.castShadow = sp.cast;
      return { mesh: m, group: 0, level: 0, near: sp.near, staticAll: sp.staticAll };
    });
    const share: CopyRowsShare = { groups: [{ distances: [0], culls: false }], meshes, world };
    occ.adoptCopies(makeSource({ count: 4, meshes, share, world }));

    const camera = new THREE.PerspectiveCamera();
    const view = makeCullView(camera);
    occ.update([], camera, undefined, view);

    expect(occ.mergedDraws.size).toBe(specs.length);

    occ.dispose();
  });

  it('leaves its rows where they are while some leave the view and come back, and lets go of those that rest once they are most of its list', () => {
    const occ = new InstanceOcclusion(rendererWithFeature(true), { drawing: 1, firstPass: () => true }, undefined, undefined, undefined, true);
    const mat = new THREE.MeshStandardMaterial();
    const world = new THREE.Matrix4();
    const drawn = Array.from({ length: 20 }, (_, i) => i !== 7);
    const meshes = drawn.map((_, i) => new THREE.Mesh(makeBoxGeo(i + 1), mat));
    meshes.forEach((mesh, i) => {
      const share: CopyRowsShare = { groups: [{ distances: [0], culls: false }], meshes: [{ mesh, group: 0, level: 0, near: false, staticAll: true }], world };
      occ.adoptCopies(makeSource({ count: 4, meshes: share.meshes, share, world, drawn: () => drawn[i]! }));
    });
    const view = makeCullView(new THREE.PerspectiveCamera());
    const table = (): Uint32Array => (occ as unknown as { table: StorageBufferAttribute }).table.array as Uint32Array;
    const rowAt = (offset: number): number[] => [...table().subarray((offset / 4 - ARGS_POOLED) / ARGS_STRIDE * TABLE_STRIDE, ((offset / 4 - ARGS_POOLED) / ARGS_STRIDE + 1) * TABLE_STRIDE)];
    /** A frame of those in `now`: the first pass's list, how many of it are in view, and whether the static map's draw has them all. */
    const frame = (now: (i: number) => boolean): { list: number[]; inView: number; statics: number } => {
      drawn.forEach((_, i) => (drawn[i] = now(i)));
      occ.update([], view.camera, undefined, view);
      occ.mergedDraws.beginPass('first');
      occ.mergedDraws.beginPass('static');
      const seen = meshes[drawn.indexOf(true)]!;
      const group = occ.mergedDraws.takeForPass(seen, 'first') as unknown as { offsets: Record<string, number[]>; inView: number };
      occ.mergedDraws.takeForPass(seen, 'static');
      return { list: [...group.offsets['first']!], inView: group.inView, statics: group.offsets['static']!.length };
    };
    const all = frame((i) => i !== 7);
    expect([all.list.length, all.inView, all.statics]).toEqual([19, 19, 19]);
    const [first] = all.list;
    const was = rowAt(first!);
    // The first is out of view, and three more: named as before, each at a place that says it draws none.
    const few = frame((i) => i > 3 && i !== 7);
    expect([few.list, few.inView, few.statics]).toEqual([all.list, 15, 15]);
    expect(all.list.slice(0, 4).map(rowAt)).toEqual(Array.from({ length: 4 }, () => [0, 0, 0, FLAG_SELECTED, ...new Array<number>(TABLE_STRIDE - 4).fill(0)]));
    expect(frame((i) => i !== 7).list).toEqual(all.list);
    expect(rowAt(first!)).toEqual(was);
    // One it never named: the others stay with it, in view or not.
    const more = frame((i) => i > 3);
    expect([more.list.length, more.inView, all.list.every((o) => more.list.includes(o))]).toEqual([20, 16, true]);
    // Sixteen may rest beside a few in view. One more, and only those in view are named.
    expect(frame((i) => i > 15)).toMatchObject({ list: more.list, inView: 4 });
    const last = frame((i) => i > 16);
    expect([last.list.length, last.inView, last.list.every((o) => more.list.includes(o))]).toEqual([3, 3, true]);
    occ.dispose();
  });

  it('skips removal sweep on steady frames and detaches removed rows cleanly', () => {
    const renderer = rendererWithFeature(true);
    const occ = new InstanceOcclusion(renderer, { drawing: 1, firstPass: () => true }, undefined, undefined, undefined, true);
    const mat = new THREE.MeshStandardMaterial();
    const mA = new THREE.Mesh(makeBoxGeo(1), mat);
    const mB = new THREE.Mesh(makeBoxGeo(2), mat);
    const world = new THREE.Matrix4();
    const shareA: CopyRowsShare = { groups: [{ distances: [0], culls: false }], meshes: [{ mesh: mA, group: 0, level: 0, near: false, staticAll: true }], world };
    const shareB: CopyRowsShare = { groups: [{ distances: [0], culls: false }], meshes: [{ mesh: mB, group: 0, level: 0, near: false, staticAll: true }], world };
    let bShown = true;
    occ.adoptCopies(makeSource({ count: 4, meshes: shareA.meshes, share: shareA, world }));
    const b = makeSource({ count: 4, meshes: shareB.meshes, share: shareB, world, shown: () => bShown });
    occ.adoptCopies(b);
    const camera = new THREE.PerspectiveCamera();
    const view = makeCullView(camera);
    occ.update([], camera, undefined, view);
    expect(occ.mergedDraws.size).toBe(1);
    const group = [...occ.mergedDraws.groups()][0]!;
    expect(group.members.size).toBe(2);

    /** The group's rows as the first pass draws them: its members, those in view, and those its list names. */
    const firstPass = (): number[] => {
      occ.mergedDraws.beginPass('first');
      occ.mergedDraws.takeForPass(mA, 'first');
      return [group.members.size, group.inView, group.offsets.first.length];
    };

    // Steady frame keeps both members in the group.
    occ.update([], camera, undefined, view);
    expect(firstPass()).toEqual([2, 2, 2]);

    // Hidden, B stays in the group, not drawn; let go of, it leaves it.
    bShown = false;
    occ.update([], camera, undefined, view);
    expect(firstPass()).toEqual([2, 1, 2]);
    occ.forgetCopies(b);
    expect([group.members.size, group.offsets.first.length]).toEqual([1, 1]);
    occ.update([], camera, undefined, view);
    expect(firstPass()).toEqual([1, 1, 1]);

    occ.dispose();
  });

  it('hides suppressed copy-row leaf members for first and second passes without eager second-pass offset collection', () => {
    const renderer = rendererWithFeature(true);
    const mat = new THREE.MeshStandardMaterial();
    const world = new THREE.Matrix4();

    const mLeader = new THREE.Mesh(makeBoxGeo(1), mat);
    const mCulled = new THREE.Mesh(makeBoxGeo(2), mat);
    mCulled.visible = false;
    const mLeafExtra = new THREE.Mesh(makeBoxGeo(3), mat);
    const mWithChild = new THREE.Mesh(makeBoxGeo(4), mat);
    mWithChild.add(new THREE.Mesh(makeBoxGeo(5), mat));
    const mSecondRole = new THREE.Mesh(makeBoxGeo(6), mat);
    const mNear = new THREE.Mesh(makeBoxGeo(7), mat);
    const mEmptyFirst = new THREE.Mesh(makeBoxGeo(8), mat);

    const share: CopyRowsShare = {
      groups: [{ distances: [0], culls: false }],
      meshes: [
        { mesh: mLeader, group: 0, level: 0, near: false, staticAll: true },
        { mesh: mCulled, group: 0, level: 0, near: false, staticAll: true },
        { mesh: mLeafExtra, group: 0, level: 0, near: false, staticAll: true },
        { mesh: mWithChild, group: 0, level: 0, near: false, staticAll: true },
        { mesh: mSecondRole, group: 0, level: 0, near: false, staticAll: true },
        { mesh: mNear, group: 0, level: 0, near: true, staticAll: true },
        { mesh: mEmptyFirst, group: 0, level: 0, near: false, staticAll: true },
      ],
      world,
    };
    const occ = new InstanceOcclusion(
      renderer,
      { drawing: 1, firstPass: (o) => o !== mSecondRole },
      undefined,
      undefined,
      undefined,
      true,
    );
    occ.adoptCopies(makeSource({ count: 4, meshes: share.meshes, share, world }));
    const camera = new THREE.PerspectiveCamera();
    const view = makeCullView(camera);
    occ.update([], camera, undefined, view);

    // Move mEmptyFirst into a separate layer group and give its row no active copies via filter.
    mEmptyFirst.layers.set(2);
    occ.update([], camera, undefined, view);

    const firstGroup = occ.mergedDraws.groupOfObject(mLeader)!;
    const secondGroup = occ.mergedDraws.groupOfObject(mSecondRole)!;
    const nearGroup = occ.mergedDraws.groupOfObject(mNear)!;
    const emptyGroup = occ.mergedDraws.groupOfObject(mEmptyFirst)!;
    expect(firstGroup.memberList.map((r) => r.mesh)).toContain(mLeader);
    expect(secondGroup.keyParts.occlusionRole).toBe('second');
    expect(nearGroup.keyParts.nearShadow).toBe(true);
    expect(emptyGroup).not.toBe(firstGroup);

    // Make `ran` true by calling runEarly; filter excludes mEmptyFirst's row in Pass 1.
    occ.runEarly();
    occ.mergedDraws.beginPass('first', (row) => row.mesh !== mEmptyFirst);
    const hiddenFirst: THREE.Object3D[] = [];
    occ.mergedDraws.hideSuppressedForPass('first', hiddenFirst);

    expect(mLeader.visible).toBe(true);
    expect(mCulled.visible).toBe(false);
    expect(mLeafExtra.visible).toBe(false);
    expect(mWithChild.visible).toBe(true);
    expect(mSecondRole.visible).toBe(false);
    expect(mNear.visible).toBe(false);
    expect(mEmptyFirst.visible).toBe(false);
    expect(hiddenFirst).toContain(mLeafExtra);
    expect(hiddenFirst).toContain(mSecondRole);
    expect(hiddenFirst).toContain(mNear);
    expect(hiddenFirst).toContain(mEmptyFirst);
    expect(hiddenFirst).not.toContain(mCulled);
    expect(hiddenFirst).not.toContain(mWithChild);
    expect(firstGroup.collectedGen.first).toBeGreaterThan(0);
    expect(secondGroup.collectedGen.first).toBe(0);
    expect(nearGroup.collectedGen.first).toBe(0);

    // Restore visibility and test Pass 2 hiding (zero fillGroupPass calls).
    for (const o of hiddenFirst) o.visible = true;
    occ.mergedDraws.beginPass('second');
    const hiddenSecond: THREE.Object3D[] = [];
    occ.mergedDraws.hideSuppressedForPass('second', hiddenSecond);

    expect(mLeader.visible).toBe(false);
    expect(mLeafExtra.visible).toBe(false);
    expect(mWithChild.visible).toBe(true);
    expect(mSecondRole.visible).toBe(true);
    expect(mNear.visible).toBe(false);
    expect(firstGroup.collectedGen.second).toBe(0);
    expect(secondGroup.collectedGen.second).toBe(0);
    expect(nearGroup.collectedGen.second).toBe(0);

    // TwoPassFrame restores Pass-1 hidden objects at first draw and sets matrixWorldAutoUpdate=false in Pass 2.
    for (const o of hiddenSecond) o.visible = true;
    const registry = new OccludeeRegistry();
    const frame = new TwoPassFrame(renderer, registry, occ);
    const scene = new THREE.Scene();
    const target = new THREE.RenderTarget(64, 64);
    scene.add(mLeader, mLeafExtra, mSecondRole, mNear);
    const r = renderer as unknown as {
      getRenderObjectFunction(): ((...args: unknown[]) => void) | null;
      renderObject: (...args: unknown[]) => void;
    };
    const origRenderObject = r.renderObject;
    r.renderObject = () => undefined;
    let pass = 0;
    let sawHiddenInPass1 = false;
    let sawRestoredAtFirstDraw = false;
    let sawAutoOffInPass2 = false;
    scene.matrixWorldAutoUpdate = true;
    try {
      frame.draw(() => {
        pass += 1;
        if (pass === 1) {
          sawHiddenInPass1 = !mSecondRole.visible && !mNear.visible;
          r.getRenderObjectFunction()!(mLeader, scene, camera, mLeader.geometry, mat, null, null, null, null);
          sawRestoredAtFirstDraw = mSecondRole.visible && mNear.visible && mLeafExtra.visible;
        } else {
          sawAutoOffInPass2 = scene.matrixWorldAutoUpdate === false;
        }
      }, scene, camera, target);
    } finally {
      r.renderObject = origRenderObject;
    }
    expect(sawHiddenInPass1).toBe(true);
    expect(sawRestoredAtFirstDraw).toBe(true);
    expect(sawAutoOffInPass2).toBe(true);
    expect(scene.matrixWorldAutoUpdate).toBe(true);
    expect(mSecondRole.visible).toBe(true);
    expect(mNear.visible).toBe(true);

    target.dispose();
    frame.dispose();
    occ.dispose();
  });

  it('partitions hideSuppressedForPass inline across single-member, multi-member, empty, and role groups, and supports bothLateSame without closures', () => {
    const renderer = rendererWithFeature(true);
    const mat = new THREE.MeshStandardMaterial();
    const world = new THREE.Matrix4();

    const mSingle = new THREE.Mesh(makeBoxGeo(1), mat);
    mSingle.renderOrder = 1;
    const mMultiA = new THREE.Mesh(makeBoxGeo(2), mat);
    const mMultiB = new THREE.Mesh(makeBoxGeo(3), mat);
    mMultiA.renderOrder = 2;
    mMultiB.renderOrder = 2;
    const mSecond = new THREE.Mesh(makeBoxGeo(4), mat);
    const mNear = new THREE.Mesh(makeBoxGeo(5), mat);

    const share: CopyRowsShare = {
      groups: [{ distances: [0], culls: false }],
      meshes: [
        { mesh: mSingle, group: 0, level: 0, near: false, staticAll: true },
        { mesh: mMultiA, group: 0, level: 0, near: false, staticAll: true },
        { mesh: mMultiB, group: 0, level: 0, near: false, staticAll: true },
        { mesh: mSecond, group: 0, level: 0, near: false, staticAll: true },
        { mesh: mNear, group: 0, level: 0, near: true, staticAll: true },
      ],
      world,
    };
    const occ = new InstanceOcclusion(
      renderer,
      { drawing: 1, firstPass: (o) => o !== mSecond },
      undefined,
      undefined,
      undefined,
      true,
    );
    occ.adoptCopies(makeSource({ count: 4, meshes: share.meshes, share, world }));
    const camera = new THREE.PerspectiveCamera();
    const view = makeCullView(camera);
    occ.update([], camera, undefined, view);

    const singleGroup = occ.mergedDraws.groupOfObject(mSingle)!;
    const multiGroup = occ.mergedDraws.groupOfObject(mMultiA)!;
    const secondGroup = occ.mergedDraws.groupOfObject(mSecond)!;
    const nearGroup = occ.mergedDraws.groupOfObject(mNear)!;
    expect(singleGroup.memberList.length).toBe(1);
    expect(multiGroup.memberList.length).toBe(2);
    expect(secondGroup.keyParts.occlusionRole).toBe('second');
    expect(nearGroup.keyParts.nearShadow).toBe(true);

    // Inline Pass-1 path with ran=true keeps single active member and first of multi, hides second & near.
    occ.runEarly();
    occ.mergedDraws.beginPass('first');
    const hiddenFirst: THREE.Object3D[] = [];
    occ.mergedDraws.hideSuppressedForPass('first', hiddenFirst);
    expect(mSingle.visible).toBe(true);
    expect(mMultiA.visible).toBe(true);
    expect(mMultiB.visible).toBe(false);
    expect(mSecond.visible).toBe(false);
    expect(mNear.visible).toBe(false);
    expect(singleGroup.offsets.first.length).toBe(1);
    expect(multiGroup.offsets.first.length).toBe(2);

    // Restore and test inline Pass-1 with ran=false (view.camera=null runs copyRows.run early-out, resetting ran=false).
    for (const o of hiddenFirst) o.visible = true;
    const savedCam = view.camera;
    view.camera = null;
    occ.update([], camera, undefined, view);
    view.camera = savedCam;
    occ.mergedDraws.beginPass('first');
    const hiddenEmpty: THREE.Object3D[] = [];
    occ.mergedDraws.hideSuppressedForPass('first', hiddenEmpty);
    expect(mSingle.visible).toBe(false);
    expect(mMultiA.visible).toBe(false);
    expect(mMultiB.visible).toBe(false);
    expect(mSecond.visible).toBe(false);
    expect(mNear.visible).toBe(false);

    // Restore and test Pass-2 hiding uses only secondHideGroups (first-role and nearShadow hidden, second-role kept).
    for (const o of hiddenEmpty) o.visible = true;
    occ.mergedDraws.beginPass('second');
    const hiddenSecond: THREE.Object3D[] = [];
    occ.mergedDraws.hideSuppressedForPass('second', hiddenSecond);
    expect(mSingle.visible).toBe(false);
    expect(mMultiA.visible).toBe(false);
    expect(mMultiB.visible).toBe(false);
    expect(mSecond.visible).toBe(true);
    expect(mNear.visible).toBe(false);

    // Direct sync() with bothLateSame toggles occlusionRole between 'first' and 'both' without invoking closures.
    for (const o of hiddenSecond) o.visible = true;
    let closureCalls = 0;
    const rowSingle = singleGroup.memberList[0]!;
    rowSingle.row = 0;
    rowSingle.firstPass = true;
    const failOpts = {
      firstPass: () => {
        closureCalls += 1;
        throw new Error('should not call firstPass');
      },
      bothPasses: () => {
        closureCalls += 1;
        throw new Error('should not call bothPasses');
      },
      bothLateSame: true,
    };
    occ.mergedDraws.sync([rowSingle], failOpts);
    expect(closureCalls).toBe(0);
    expect(occ.mergedDraws.groupOfObject(mSingle)!.keyParts.occlusionRole).toBe('both');
    // Now a 'both' group is NOT hidden in pass 'second'.
    occ.mergedDraws.beginPass('second');
    const hiddenBothSecond: THREE.Object3D[] = [];
    occ.mergedDraws.hideSuppressedForPass('second', hiddenBothSecond);
    expect(mSingle.visible).toBe(true);

    failOpts.bothLateSame = false;
    occ.mergedDraws.sync([rowSingle], failOpts);
    expect(closureCalls).toBe(0);
    expect(occ.mergedDraws.groupOfObject(mSingle)!.keyParts.occlusionRole).toBe('first');
    occ.mergedDraws.beginPass('second');
    const hiddenFirstAgain: THREE.Object3D[] = [];
    occ.mergedDraws.hideSuppressedForPass('second', hiddenFirstAgain);
    expect(mSingle.visible).toBe(false);

    occ.dispose();
  });

  it('skips getPassContext for non-member meshes and skips hidden single/multi groups in hideSuppressedForPass(first)', () => {
    let ctxCalls = 0;
    const merged = new CopyMergedDraws(
      () => null,
      'first-instance',
      () => {
        ctxCalls += 1;
        return {
          argsBuffer: new IndirectStorageBufferAttribute(new Uint32Array(32), 1),
          staticArgsBuffer: new IndirectStorageBufferAttribute(new Uint32Array(32), 1),
          ranEarly: true,
          ranLate: false,
        };
      },
      () => ({ argsStride: ARGS_STRIDE, argsPass: ARGS_PASS, argsOther: ARGS_OTHER, argsPooled: ARGS_POOLED, ran: true, ranEarly: true, ranLate: false, bothPasses: () => false }),
    );
    const foreign = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    expect(merged.takeForPass(foreign, 'first')).toBe('none');
    expect(ctxCalls).toBe(0);

    const g1 = new THREE.BufferGeometry();
    g1.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    const chunk = { id: 1, layout: { key: 'pos' }, geometry: g1 } as never;
    const sharedMat = new THREE.MeshBasicMaterial();
    const makeRow = (name: string, world: THREE.Matrix4, rowIndex: number): CopyRow => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(), sharedMat);
      m.name = name;
      return {
        mesh: m,
        poolLease: { chunk, rangeStart: 0, rangeCount: 3 } as never,
        depth: null,
        world,
        sharedWorld: false,
        staticAll: true,
        otherOnly: false,
        cap: 1,
        copies: 0,
        row: rowIndex,
        place: rowIndex,
        namedAt: -1,
        firstPass: true,
      } as unknown as CopyRow;
    };

    const rowSingle = makeRow('single', new THREE.Matrix4(), 0);
    const multiWorld = new THREE.Matrix4();
    const rowMultiA = makeRow('multiA', multiWorld, 1);
    const rowMultiB = makeRow('multiB', multiWorld, 2);
    merged.sync([rowSingle, rowMultiA, rowMultiB], { firstPass: () => true, bothPasses: () => false, bothLateSame: false });

    // Pre-hide single and multi groups: hideSuppressedForPass('first') skips refilling offsets.
    rowSingle.mesh.visible = false;
    rowMultiA.mesh.visible = false;
    rowMultiB.mesh.visible = false;
    const sg = merged.groupOfObject(rowSingle.mesh)!;
    const mg = merged.groupOfObject(rowMultiA.mesh)!;
    sg.offsets.first.push(999);
    mg.offsets.first.push(888);
    merged.beginPass('first');
    const hiddenPre: THREE.Object3D[] = [];
    merged.hideSuppressedForPass('first', hiddenPre);
    expect(hiddenPre).toHaveLength(0);
    expect(sg.offsets.first).toEqual([999]);
    expect(mg.offsets.first).toEqual([888]);

    // Visible single and multi groups emit offsets and hide duplicate multi members.
    rowSingle.mesh.visible = true;
    rowMultiA.mesh.visible = true;
    rowMultiB.mesh.visible = true;
    merged.beginPass('first');
    const hiddenVis: THREE.Object3D[] = [];
    merged.hideSuppressedForPass('first', hiddenVis);
    expect(rowSingle.mesh.visible).toBe(true);
    // Each row's arguments from its pool's buffers, which a group draws from.
    const pooledAt = (row: number): number => (row * ARGS_STRIDE + ARGS_POOLED) * 4;
    expect(sg.offsets.first).toEqual([pooledAt(0)]);
    expect(mg.offsets.first).toEqual([pooledAt(1), pooledAt(2)]);
    expect(rowMultiA.mesh.visible).toBe(true);
    expect(rowMultiB.mesh.visible).toBe(false);

    // A group whose draw a recording has: none of its members is drawn, or draws the group.
    for (const row of [rowSingle, rowMultiA, rowMultiB]) row.mesh.visible = true;
    rowMultiB.mesh.add(new THREE.Object3D());
    merged.beginPass('first');
    const hiddenRecorded: THREE.Object3D[] = [];
    const asked: THREE.Mesh[] = [];
    merged.hideSuppressedForPass('first', hiddenRecorded, (mesh) => asked.push(mesh) > 0);
    expect(asked).toEqual([sg.mesh, mg.mesh]);
    expect(hiddenRecorded).toEqual([rowSingle.mesh, rowMultiA.mesh]);
    expect(merged.takeForPass(rowMultiB.mesh, 'first')).toBe('suppress');
    // Its mesh is set up as that pass has it, whatever a shadow map drawn since had.
    const drawnFrom = mg.geometry as THREE.InstancedBufferGeometry & { indirectOffset: unknown };
    merged.beginPass('other');
    expect(merged.takeForPass(rowMultiB.mesh, 'other')).toBe(mg);
    expect(drawnFrom.indirectOffset).toBe(mg.offsets.other);
    expect(mg.binding).toMatchObject({ mode: 2, list: 0 });
    (mg.mesh.userData[SET_UP_AGAIN_KEY] as () => void)();
    expect(drawnFrom.indirectOffset).toBe(mg.offsets.first);
    expect(mg.binding).toMatchObject({ mode: 0, list: 1 });
    // One no recording has is drawn by its first member, as ever.
    for (const row of [rowSingle, rowMultiA, rowMultiB]) row.mesh.visible = true;
    rowMultiB.mesh.clear();
    merged.beginPass('first');
    const hiddenOne: THREE.Object3D[] = [];
    merged.hideSuppressedForPass('first', hiddenOne, (mesh) => mesh === sg.mesh);
    expect(hiddenOne).toEqual([rowSingle.mesh, rowMultiB.mesh]);
    expect(merged.takeForPass(rowMultiA.mesh, 'first')).toBe(mg);
    for (const row of [rowSingle, rowMultiB]) row.mesh.visible = true;

    // A row no frame lists: its group draws nothing (its list stays for when it is back), and its mesh is hidden.
    rowSingle.row = -1;
    merged.beginPass('first');
    const hiddenBad: THREE.Object3D[] = [];
    merged.hideSuppressedForPass('first', hiddenBad);
    expect([sg.offsets.first, sg.inView, merged.takeForPass(rowSingle.mesh, 'first')]).toEqual([[pooledAt(0)], 0, 'suppress']);
    expect(rowSingle.mesh.visible).toBe(false);
    expect(hiddenBad).toContain(rowSingle.mesh);

    merged.dispose();
  });

  it('merges plain MeshStandardMaterials differing only in color into one white group with per-row linear tints', () => {
    const renderer = rendererWithFeature(true);
    const occ = new InstanceOcclusion(renderer, { drawing: 1, firstPass: () => true }, undefined, undefined, undefined, true);
    const drawTable = (occ as unknown as { copyRows: { drawTable: CopyDrawTable } }).copyRows.drawTable;
    const world = new THREE.Matrix4();
    const camera = new THREE.PerspectiveCamera();
    const view = makeCullView(camera);

    const sharedTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const matUntintA = new THREE.MeshStandardMaterial({ color: 0xff0000 });
    const matUntintB = new THREE.MeshStandardMaterial({ color: 0x0080ff });
    const matTexA = new THREE.MeshStandardMaterial({ color: 0x80ff00, map: sharedTex });
    const matTexB = new THREE.MeshStandardMaterial({ color: 0x334455, map: sharedTex });

    const meshes = [matUntintA, matUntintB, matTexA, matTexB].map((mat, i) => new THREE.Mesh(makeBoxGeo(i + 1), mat));
    const shares = meshes.map((mesh, i) => {
      const share: CopyRowsShare = {
        name: `color-${i}`,
        groups: [{ distances: [0], culls: false }],
        meshes: [{ mesh, group: 0, level: 0, near: false, staticAll: true }],
        world,
      };
      occ.adoptCopies(makeSource({ count: 2, meshes: share.meshes, share, world }));
      return share;
    });
    const rows = shares.map((s, i) => occ.copySets.sharedRowOf(s, meshes[i]!)!);

    occ.update([], camera, undefined, view);

    // 2 groups: untextured pair + shared-texture pair.
    expect(occ.mergedDraws.size).toBe(2);
    const untexGroup = occ.mergedDraws.groupOfObject(meshes[0]!)!;
    const texGroup = occ.mergedDraws.groupOfObject(meshes[2]!)!;
    expect(occ.mergedDraws.groupOfObject(meshes[1]!)).toBe(untexGroup);
    expect(occ.mergedDraws.groupOfObject(meshes[3]!)).toBe(texGroup);
    expect(texGroup).not.toBe(untexGroup);

    for (const g of [untexGroup, texGroup]) {
      expect(g.ownsMaterial).toBe(true);
      expect(g.keyParts.colorMerged).toBe(true);
      const gm = g.material as THREE.MeshStandardMaterial;
      expect(gm.color.r).toBe(1);
      expect(gm.color.g).toBe(1);
      expect(gm.color.b).toBe(1);
    }

    const expectedMats = [matUntintA, matUntintB, matTexA, matTexB];
    rows.forEach((row, i) => {
      const c = drawTable.readRow(row.tableIndex).color;
      expect(c[0]).toBeCloseTo(expectedMats[i]!.color.r, 5);
      expect(c[1]).toBeCloseTo(expectedMats[i]!.color.g, 5);
      expect(c[2]).toBeCloseTo(expectedMats[i]!.color.b, 5);
    });

    // Mutating member color updates CopyDrawTable in place without changing group identity.
    matUntintA.color.setRGB(0.2, 0.4, 0.6);
    occ.update([], camera, undefined, view);
    expect(occ.mergedDraws.groupOfObject(meshes[0]!)).toBe(untexGroup);
    const updated = drawTable.readRow(rows[0]!.tableIndex).color;
    expect(updated[0]).toBeCloseTo(0.2, 5);
    expect(updated[1]).toBeCloseTo(0.4, 5);
    expect(updated[2]).toBeCloseTo(0.6, 5);

    // Mutating roughness moves row out to its own group.
    matUntintA.roughness = 0.35;
    occ.update([], camera, undefined, view);
    expect(occ.mergedDraws.size).toBe(3);
    expect(occ.mergedDraws.groupOfObject(meshes[0]!)).not.toBe(untexGroup);

    // Mutating map moves row into the textured group.
    matUntintA.roughness = matTexA.roughness;
    matUntintA.map = sharedTex;
    occ.update([], camera, undefined, view);
    expect(occ.mergedDraws.size).toBe(2);
    expect(occ.mergedDraws.groupOfObject(meshes[0]!)).toBe(texGroup);

    // Clearing resets row tints back to (1,1,1) and disposes cloned group materials without touching originals or textures.
    const matDisposeSpy = vi.spyOn(matTexA, 'dispose');
    const texDisposeSpy = vi.spyOn(sharedTex, 'dispose');
    const groupDisposeSpy = vi.spyOn(texGroup.material, 'dispose');
    occ.mergedDraws.clear();
    expect(groupDisposeSpy).toHaveBeenCalledTimes(1);
    expect(matDisposeSpy).not.toHaveBeenCalled();
    expect(texDisposeSpy).not.toHaveBeenCalled();
    for (const row of rows) {
      expect(drawTable.readRow(row.tableIndex).color).toEqual([1, 1, 1]);
    }

    sharedTex.dispose();
    occ.dispose();
  });

  it('keeps distinct textures, non-color props, and non-inert userData materials in separate groups with neutral tint', () => {
    const renderer = rendererWithFeature(true);
    const occ = new InstanceOcclusion(renderer, { drawing: 1, firstPass: () => true }, undefined, undefined, undefined, true);
    const drawTable = (occ as unknown as { copyRows: { drawTable: CopyDrawTable } }).copyRows.drawTable;
    const world = new THREE.Matrix4();
    const camera = new THREE.PerspectiveCamera();
    const view = makeCullView(camera);

    const tex1 = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const tex2 = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
    const matBase = new THREE.MeshStandardMaterial({ color: 0x336699, map: tex1 });
    const matOtherTex = new THREE.MeshStandardMaterial({ color: 0x336699, map: tex2 });
    const matRough = new THREE.MeshStandardMaterial({ color: 0x336699, map: tex1, roughness: 0.4 });
    const matMetal = new THREE.MeshStandardMaterial({ color: 0x336699, map: tex1, metalness: 0.8 });
    const matEmissive = new THREE.MeshStandardMaterial({ color: 0x336699, map: tex1, emissive: 0x112233 });
    const matAlpha = new THREE.MeshStandardMaterial({ color: 0x336699, map: tex1, alphaTest: 0.5 });
    const matWind = new THREE.MeshStandardMaterial({ color: 0x336699, map: tex1 });
    matWind.userData[WIND_REACH_KEY] = 10;
    const matRoot = new THREE.MeshStandardMaterial({ color: 0x336699, map: tex1 });
    matRoot.userData[ROOT_COLOUR_KEY] = true;

    const mats = [matBase, matOtherTex, matRough, matMetal, matEmissive, matAlpha, matWind, matRoot];
    const meshes = mats.map((mat, i) => new THREE.Mesh(makeBoxGeo(i + 1), mat));
    const shares = meshes.map((mesh, i) => {
      const share: CopyRowsShare = {
        name: `sep-${i}`,
        groups: [{ distances: [0], culls: false }],
        meshes: [{ mesh, group: 0, level: 0, near: false, staticAll: true }],
        world,
      };
      occ.adoptCopies(makeSource({ count: 2, meshes: share.meshes, share, world }));
      return share;
    });
    const rows = shares.map((s, i) => occ.copySets.sharedRowOf(s, meshes[i]!)!);

    occ.update([], camera, undefined, view);

    expect(occ.mergedDraws.size).toBe(mats.length);
    const windGroup = occ.mergedDraws.groupOfObject(meshes[6]!)!;
    const rootGroup = occ.mergedDraws.groupOfObject(meshes[7]!)!;
    expect(windGroup.keyParts.colorMerged).toBe(false);
    expect(windGroup.ownsMaterial).toBe(false);
    expect(windGroup.material).toBe(matWind);
    expect(drawTable.readRow(rows[6]!.tableIndex).color).toEqual([1, 1, 1]);
    expect(rootGroup.keyParts.colorMerged).toBe(false);
    expect(rootGroup.ownsMaterial).toBe(false);
    expect(rootGroup.material).toBe(matRoot);
    expect(drawTable.readRow(rows[7]!.tableIndex).color).toEqual([1, 1, 1]);

    // Detaching a color-merged row resets its tint back to (1,1,1).
    const bSrc = makeSource({
      count: 2,
      meshes: [{ mesh: meshes[0]!, group: 0, level: 0, near: false, staticAll: true }],
      world,
    });
    expect(occ.adoptCopies(bSrc)).toBe(true);
    const ownRow = occ.copySets.rowOf(bSrc, meshes[0]!)!;
    occ.update([], camera, undefined, view);
    expect(drawTable.readRow(ownRow.tableIndex).color[0]).toBeCloseTo(matBase.color.r, 5);
    const baseStateMap = (occ.mergedDraws as unknown as { rowState: Map<CopyRow, { colorMerged: boolean }> }).rowState;
    expect(baseStateMap.get(ownRow)?.colorMerged).toBe(true);
    // Hiding the row detaches it and resets color to (1,1,1).
    occ.mergedDraws.sync([], { firstPass: () => true, bothPasses: () => false });
    expect(drawTable.readRow(ownRow.tableIndex).color).toEqual([1, 1, 1]);

    tex1.dispose();
    tex2.dispose();
    occ.dispose();
  });

  it('does not overwrite a newly adopted row tint when a freed color-merged row reuses its LIFO slot in the same frame or on clear()', () => {
    const renderer = rendererWithFeature(true);
    const occ = new InstanceOcclusion(renderer, { drawing: 1, firstPass: () => true }, undefined, undefined, undefined, true);
    const drawTable = (occ as unknown as { copyRows: { drawTable: CopyDrawTable } }).copyRows.drawTable;
    const world = new THREE.Matrix4();
    const camera = new THREE.PerspectiveCamera();
    const view = makeCullView(camera);

    const matRed = new THREE.MeshStandardMaterial({ color: 0xcc2222 });
    const matBlue = new THREE.MeshStandardMaterial({ color: 0x2244dd });
    const meshA = new THREE.Mesh(makeBoxGeo(1), matRed);
    const meshB = new THREE.Mesh(makeBoxGeo(2), matBlue);
    const srcA = makeSource({
      count: 2,
      meshes: [{ mesh: meshA, group: 0, level: 0, near: false, staticAll: true }],
      world,
    });
    expect(occ.adoptCopies(srcA)).toBe(true);
    const rowA = occ.copySets.rowOf(srcA, meshA)!;
    const slot = rowA.tableIndex;
    occ.update([], camera, undefined, view);
    expect(drawTable.readRow(slot).color[0]).toBeCloseTo(matRed.color.r, 5);

    // Dispose A and adopt B in the same frame before the next sync.
    occ.forgetCopies(srcA);
    expect(rowA.tableIndex).toBe(-1);
    const srcB = makeSource({
      count: 2,
      meshes: [{ mesh: meshB, group: 0, level: 0, near: false, staticAll: true }],
      world,
    });
    expect(occ.adoptCopies(srcB)).toBe(true);
    const rowB = occ.copySets.rowOf(srcB, meshB)!;
    expect(rowB.tableIndex).toBe(slot);

    occ.update([], camera, undefined, view);
    expect(drawTable.readRow(slot).color[0]).toBeCloseTo(matBlue.color.r, 5);
    expect(drawTable.readRow(slot).color[2]).toBeCloseTo(matBlue.color.b, 5);

    occ.update([], camera, undefined, view);
    expect(drawTable.readRow(slot).color[0]).toBeCloseTo(matBlue.color.r, 5);
    expect(drawTable.readRow(slot).color[2]).toBeCloseTo(matBlue.color.b, 5);

    // Even on a standalone CopyMergedDraws holding a stale freed row, clear() must not reset the reused slot.
    const standalone = new CopyMergedDraws(() => null, 'first-instance', undefined, undefined, (row, r, g, b) => {
      drawTable.writeRowColor(row.tableIndex, r, g, b);
    });
    const staleRow: CopyRow = Object.assign(Object.create(Object.getPrototypeOf(rowB) as object) as CopyRow, rowB, { tableIndex: slot });
    standalone.sync([staleRow], { firstPass: () => true, bothPasses: () => false });
    staleRow.tableIndex = -1;
    drawTable.writeRowColor(slot, matBlue.color.r, matBlue.color.g, matBlue.color.b);
    standalone.clear();
    expect(drawTable.readRow(slot).color[0]).toBeCloseTo(matBlue.color.r, 5);
    expect(drawTable.readRow(slot).color[2]).toBeCloseTo(matBlue.color.b, 5);

    occ.dispose();
  });

  it('a still frame groups its rows as going through them all does: what a row wears, casts or is hidden by in the same frame, the rest within a few', () => {
    const world = new THREE.Matrix4();
    /** The same rows twice: one table left to itself, one made to sync them all every frame. */
    const build = (all: boolean) => {
      const occ = new InstanceOcclusion(rendererWithFeature(true), { drawing: 1, firstPass: () => true, stamp: 1 }, undefined, undefined, undefined, true);
      const mats = [new THREE.MeshStandardMaterial({ roughness: 0.3 }), new THREE.MeshStandardMaterial({ roughness: 0.3, color: 0xff0000 }), new THREE.MeshStandardMaterial({ roughness: 0.8 })];
      const meshes = Array.from({ length: 12 }, (_, i) => ({ mesh: new THREE.Mesh(makeBoxGeo(i), mats[i % 3]!), group: 0, level: 0, near: false, staticAll: true }));
      const share: CopyRowsShare = { groups: [{ distances: [0], culls: false }], meshes, world };
      occ.adoptCopies(makeSource({ count: 4, meshes, share, world }));
      const camera = new THREE.PerspectiveCamera();
      const view = makeCullView(camera);
      const syncStill = vi.spyOn(occ.mergedDraws, 'syncStill');
      if (all) syncStill.mockReturnValue(false);
      return {
        occ, mats, meshes, syncStill,
        frame: () => occ.update([], camera, undefined, view),
        /** Which meshes are drawn together, and each one's tint in the table. */
        look: () => ({
          groups: [...occ.mergedDraws.groups()].map((g) => [...g.members].map((r) => meshes.findIndex((m) => m.mesh === r.mesh)).sort((x, y) => x - y).join()).sort(),
          tints: meshes.map((m) => {
            const row = occ.copySets.sharedRowOf(share, m.mesh) as unknown as CopyRow;
            return Array.from((occ.copySets as unknown as { drawTable: CopyDrawTable }).drawTable.readRow(row.tableIndex).color).slice(0, 3);
          }),
        }),
      };
    };
    const own = build(false);
    const want = build(true);
    const step = (what: string, change: (s: typeof own) => void, within = 1): void => {
      for (const s of [own, want]) change(s);
      for (let i = 0; i < within; i += 1) for (const s of [own, want]) s.frame();
      expect(own.look(), what).toEqual(want.look());
    };
    for (let i = 0; i < 6; i += 1) step(`still ${i}`, () => undefined);
    expect(own.syncStill.mock.results.at(-1)!.value, 'it goes on from the last frame').toBe(true);
    const groups = own.occ.mergedDraws.size;
    const settle = (): void => {
      for (let i = 0; i < 3; i += 1) step('settle', () => undefined);
      expect(own.syncStill.mock.results.at(-1)!.value).toBe(true);
    };
    const changes: [string, (s: typeof own) => void][] = [
      ['colour', (s) => s.mats[1]!.color.set(0x00ff00)],
      ['another value of a material', (s) => (s.mats[2]!.metalness = 0.7)],
      ['side', (s) => (s.mats[0]!.side = THREE.DoubleSide)],
      ['blending', (s) => (s.mats[0]!.transparent = true)],
      ['no blending', (s) => (s.mats[0]!.transparent = false)],
      ['worn material', (s) => (s.meshes[4]!.mesh.material = s.mats[2]!)],
      ['a new material', (s) => (s.meshes[5]!.mesh.material = new THREE.MeshStandardMaterial({ roughness: 0.1 }))],
      ['layers', (s) => s.meshes[6]!.mesh.layers.set(3)],
      ['casts', (s) => (s.meshes[7]!.mesh.castShadow = true)],
      ['receives', (s) => (s.meshes[8]!.mesh.receiveShadow = true)],
      ['order', (s) => (s.meshes[9]!.mesh.renderOrder = 4)],
    ];
    for (const [what, change] of changes) {
      step(what, change);
      settle();
    }
    expect(own.occ.mergedDraws.size).toBeGreaterThan(groups);
    step('painted', (s) => (s.meshes[10]!.mesh.userData[PAINT_STREAM_KEY] = {}), 5);
    for (const s of [own, want]) s.occ.dispose();
  });
});
