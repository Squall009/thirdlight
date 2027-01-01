/**
 * Integration tests for merged copy-row draws:
 * - Refresh rules (`static-draws` + `copy-rows` via `setupObserver`): first pass FULL,
 *   row join/leave NO FULL, pool/storage buffer replacement exactly one FULL.
 * - Both key-light shadow maps (`CachedShadowNode`): static pass over 50 static rows
 *   hands one merged draw per group containing only in-reach rows (including
 *   `staticOnly` rows via `withEmptyInstanceDraws`); dynamic pass omits held static rows.
 * - Other-camera routing (`beginPass('other')` / `takeForPass(..., 'other')`).
 * - Program warmer keys merged draws by `(material, layoutKey, mergedPath)`.
 * - Picking finds exact set and copy index with `rowMerge` on and off.
 * - Wind-mark attribute addition/removal relocates row lease, table offsets, and group.
 * - Decal-layer opt-out and member-derived group bounding spheres.
 */
import * as THREE from 'three';
import { LightsNode, MeshStandardNodeMaterial, RenderObjectRefreshType, ShadowNode, StorageBufferAttribute } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { INSTANCE_FLOATS } from '@thirdlight/project-model';

import { CULLED_COPIES_KEY, INSTANCE_CULLER_KEY, showForStaticPass } from './attribute-instancing';
import { CachedShadowNode } from './cached-shadow';
import type { MapCasters } from './cached-shadow-casters';
import { buildGpuCopySet, installGpuCopies } from './copies-gpu';
import { COPY_DRAW_STRIDE, type CopyDrawTable } from './copy-draw-table';
import { COPY_MERGED_GROUP_KEY, type CopyMergedGroup } from './copy-merged-draws';
import { type CopyRowsShare, type CopyRowsSource } from './copy-rows';
import { COPY_ROW_KEY, type CopyRowDraw } from './copy-rows-draw';
import { ModelShares, ownDrawKeys } from './copy-share';
import { INSTANCE_SET_KEY } from './instancing';
import { LodTuning } from './lod-switch';
import { MATERIAL_IDS_KEY } from './material-graph';
import { SOURCE_MATERIAL_KEY } from './material-keys';
import { InstanceOcclusion } from './occlusion-instances';
import { DECAL_LAYERS_KEY } from './projected-decals';
import { hiddenWarmDraw, oneByProgramKey, programKeyOf, ProgramWarmer, shadowKeyOf } from './program-warmer';
import { STATIC_CASTER_KEY, StaticShadowRevision } from './shadow-casters';
import { fragmentWgslOf, litScene, wgslOf, wgslRenderer } from './test-wgsl';
import { CullView, ViewCuller } from './view-cull';
import type { ModelInstance } from './visual';
import { syncWindStill, WIND_REACH_KEY, WIND_STILL_ATTRIBUTE } from './wind-reach';
import { shadowInside } from './shadow-renderer-fixture';

function rendererWithFeature(hasFirstInstance: boolean) {
  const r = wgslRenderer();
  (r as unknown as { compute: () => void }).compute = () => undefined;
  (r as unknown as { backend: { device?: { features?: { has(name: string): boolean } } } }).backend.device = {
    features: { has: (name: string) => name === 'indirect-first-instance' && hasFirstInstance },
  };
  return r;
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

describe('copy merged draws integration', () => {
  it('refresh rules: FULL only on first pass, NO FULL on row join/leave, one FULL on buffer replacement', () => {
    installGpuCopies();
    const renderer = rendererWithFeature(true);
    const occ = new InstanceOcclusion(renderer, { drawing: 1, firstPass: () => true }, undefined, undefined, undefined, true);
    const mat = new MeshStandardNodeMaterial();
    const world = new THREE.Matrix4();
    const baseMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
    baseMesh.castShadow = true;

    const shareMeshes = [{ mesh: baseMesh, group: 0, level: 0, near: false, staticAll: true }];
    const share: CopyRowsShare = { name: 's1', groups: [{ distances: [0], culls: false }], meshes: shareMeshes, world };
    const src1 = makeSource({ count: 4, meshes: shareMeshes, share, world });
    occ.adoptCopies(src1);

    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 200);
    const view = makeCullView(camera);
    occ.update([], camera, undefined, view);
    occ.mergedDraws.beginPass('first');
    const group = occ.mergedDraws.takeForPass(baseMesh, 'first') as CopyMergedGroup;
    expect(group).toBeTruthy();
    expect(group.mesh.userData[COPY_MERGED_GROUP_KEY]).toBe(group);

    // Wire real NodeMaterial.setupObserver over the merged group's mesh.
    const observer = mat.setupObserver({
      object: group.mesh,
      material: mat,
      geometry: group.geometry,
      context: { width: 1280, height: 720 },
    } as never) as unknown as { needsRefresh(ro: unknown, frame: unknown): number };
    const lightsNode = new LightsNode();
    const scene = new THREE.Scene();
    const canvas = {};
    const obsRenderer = { getMRT: () => null, getRenderTarget: () => null, getOutputRenderTarget: () => null, getCanvasTarget: () => canvas };
    const attributes = { disposeVersion: 0, has: () => true };
    const ro = {
      object: group.mesh,
      camera,
      material: mat,
      geometry: group.geometry,
      scene,
      lightsNode,
      bundle: null,
      renderer: obsRenderer,
      _geometries: { attributes },
      getVertexBuffers: () => [],
      getIndex: () => null,
      context: { width: 1280, height: 720 },
    };
    let renderId = 0;
    const ask = () => observer.needsRefresh(ro, { renderer: obsRenderer, renderId: ++renderId });

    // First pass: FULL.
    expect(ask()).toBe(RenderObjectRefreshType.FULL);
    // Still passes: NO FULL (SHARED once a renderId, never FULL).
    expect(ask()).not.toBe(RenderObjectRefreshType.FULL);
    expect(ask()).not.toBe(RenderObjectRefreshType.FULL);

    // A second row joining the same group (same pool chunk & buffers, only offsets + table entries updated): NO FULL.
    const joinMesh = new THREE.Mesh(baseMesh.geometry, mat);
    joinMesh.castShadow = true;
    const joinShareMeshes = [{ mesh: joinMesh, group: 0, level: 0, near: false, staticAll: true }];
    const joinShare: CopyRowsShare = { name: 's2', groups: [{ distances: [0], culls: false }], meshes: joinShareMeshes, world };
    const src2 = makeSource({ count: 4, meshes: joinShareMeshes, share: joinShare, world });
    occ.adoptCopies(src2);
    occ.update([], camera, undefined, view);
    expect(occ.mergedDraws.groupOfObject(joinMesh)).toBe(group);
    expect(group.members.size).toBe(2);
    expect(ask()).not.toBe(RenderObjectRefreshType.FULL);

    // First row leaving the group (even swapping binding.row): NO FULL.
    occ.forgetCopies(src1);
    occ.update([], camera, undefined, view);
    expect(occ.mergedDraws.groupOfObject(baseMesh)).toBeNull();
    expect(occ.mergedDraws.groupOfObject(joinMesh)).toBe(group);
    expect(group.members.size).toBe(1);
    expect(ask()).not.toBe(RenderObjectRefreshType.FULL);

    // Replacing a bound storage buffer (draws buffer replaced): exactly one FULL, then NO FULL again.
    const prevDraw = group.mesh.userData[COPY_ROW_KEY] as CopyRowDraw;
    const origPools = prevDraw.pools;
    const replacedDraws = new StorageBufferAttribute(new Uint32Array(COPY_DRAW_STRIDE * 4), 1);
    (prevDraw as { pools: CopyRowDraw['pools'] }).pools = () => {
      const p = origPools();
      return p === null ? null : { ...p, draws: replacedDraws };
    };
    expect(ask()).toBe(RenderObjectRefreshType.FULL);
    expect(ask()).not.toBe(RenderObjectRefreshType.FULL);

    // Replacing a geometry buffer attribute version (pool chunk upload/growth): exactly one FULL, then NO FULL again.
    group.geometry.getAttribute('position').needsUpdate = true;
    expect(ask()).toBe(RenderObjectRefreshType.FULL);
    expect(ask()).not.toBe(RenderObjectRefreshType.FULL);

    occ.dispose();
  });

  it('cached shadow maps: static pass draws one merged object per group with only in-reach rows; dynamic pass leaves static rows out', () => {
    const renderer = rendererWithFeature(true);
    const scene = new THREE.Scene();
    const occ = new InstanceOcclusion(renderer, { drawing: 1, firstPass: () => true }, undefined, undefined, undefined, true);
    scene.userData[INSTANCE_CULLER_KEY] = occ;

    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 200);
    const view = makeCullView(camera);

    const matA = new MeshStandardNodeMaterial();
    const matB = new MeshStandardNodeMaterial();
    const world = new THREE.Matrix4();

    // 50 static rows across 2 groups (25 per material). Even indices near origin (in reach), odd far away (out of reach).
    // Some in-reach rows are hidden `staticOnly` sets registered via `showForStaticPass`.
    const staticMeshes: THREE.Mesh[] = [];
    const expectedInReach = { A: 0, B: 0 };
    const inReachSet = new Set<THREE.Object3D>();
    const outReachSet = new Set<THREE.Object3D>();

    for (let g = 0; g < 2; g += 1) {
      const mat = g === 0 ? matA : matB;
      const key = g === 0 ? 'A' : 'B';
      for (let i = 0; i < 25; i += 1) {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(1 + i * 0.01, 1, 1), mat);
        mesh.castShadow = true;
        mesh.userData[STATIC_CASTER_KEY] = true;
        const inReach = i < 15;
        const staticOnly = inReach && i >= 10;
        if (inReach) {
          inReachSet.add(mesh);
          expectedInReach[key] += 1;
        } else {
          outReachSet.add(mesh);
        }
        if (staticOnly) {
          mesh.visible = false;
          showForStaticPass(mesh, true);
        }
        scene.add(mesh);
        staticMeshes.push(mesh);

        const shareMeshes = [{ mesh, group: 0, level: 0, near: false, staticAll: true }];
        const share: CopyRowsShare = { name: `st-${key}-${i}`, groups: [{ distances: [0], culls: false }], meshes: shareMeshes, world };
        const src = makeSource({
          count: 4,
          meshes: shareMeshes,
          share,
          world,
          shown: () => true,
          drawn: () => !staticOnly,
          castsStatic: () => true,
        });
        expect(occ.adoptCopies(src)).toBe(true);
        mesh.userData[CULLED_COPIES_KEY] = occ.copySets.sharedRowOf(share, mesh);
      }
    }

    // Add 3 moving (non-static) rows sharing matA.
    const movingMeshes: THREE.Mesh[] = [];
    for (let i = 0; i < 3; i += 1) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.5 + i * 0.01, 0.5, 0.5), matA);
      mesh.castShadow = true;
      scene.add(mesh);
      movingMeshes.push(mesh);
      const shareMeshes = [{ mesh, group: 0, level: 0, near: false, staticAll: false }];
      const share: CopyRowsShare = { name: `mv-${i}`, groups: [{ distances: [0], culls: false }], meshes: shareMeshes, world };
      occ.adoptCopies(makeSource({ count: 4, meshes: shareMeshes, share, world }));
      mesh.userData[CULLED_COPIES_KEY] = occ.copySets.sharedRowOf(share, mesh);
    }

    occ.update([], camera, undefined, view);
    expect(expectedInReach.A).toBe(15);
    expect(expectedInReach.B).toBe(15);

    const drawTableOf = (o: InstanceOcclusion): CopyDrawTable => (o as unknown as { copyRows: { drawTable: CopyDrawTable } }).copyRows.drawTable;
    // Every staticOnly row must have staticArgs populated with instanceCount = cap (> 0).
    for (const m of staticMeshes) {
      const r = m.userData[CULLED_COPIES_KEY] as { tableIndex: number; cap: number };
      const sArgs = drawTableOf(occ).readStaticArgs(r.tableIndex);
      expect(sArgs.instanceCount).toBe(r.cap);
      expect(sArgs.instanceCount).toBeGreaterThan(0);
    }

    // Set up CachedShadowNode with a mock render loop capturing drawn objects, materials, and indirect offsets.
    const sun = new THREE.DirectionalLight();
    sun.castShadow = true;
    const rev = new StaticShadowRevision();
    const cached = new CachedShadowNode(sun, rev, {
      mapSize: 512,
      halfExtent: 20,
      near: 1,
      far: 100,
      distance: 50,
      bias: 0,
      normalBias: 0,
      turnDegrees: 1,
    });
    cached.follow(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, -1, 0).normalize());

    const staticDraws: Array<{ obj: THREE.Object3D; mat: THREE.Material; offsets: number[] }> = [];
    const dynamicDraws: Array<{ obj: THREE.Object3D; mat: THREE.Material; offsets: number[] }> = [];
    let currentPass: 'static' | 'dynamic' = 'static';
    let roFn: ((...a: unknown[]) => void) | null = null;
    const mockRenderer = {
      shadowMap: { enabled: true, type: THREE.PCFShadowMap },
      reversedDepthBuffer: false,
      autoClear: true,
      getRenderObjectFunction: () => roFn,
      setRenderObjectFunction: (fn: typeof roFn) => { roFn = fn; },
      getRenderTarget: () => null,
      setRenderTarget: () => undefined,
      getMRT: () => null,
      setMRT: () => undefined,
      getViewport: () => new THREE.Vector4(),
      setViewport: () => undefined,
      getScissor: () => new THREE.Vector4(),
      setScissor: () => undefined,
      getScissorTest: () => false,
      setScissorTest: () => undefined,
      getClearColor: () => new THREE.Color(),
      getClearAlpha: () => 1,
      setClearColor: () => undefined,
      renderObject: (obj: THREE.Object3D, _s: unknown, _c: unknown, geo: THREE.BufferGeometry, mat: THREE.Material) => {
        const g = geo as THREE.BufferGeometry & { indirectOffset?: number | number[] };
        const rec = { obj, mat, offsets: Array.isArray(g.indirectOffset) ? g.indirectOffset.slice() : [] };
        if (currentPass === 'static') staticDraws.push(rec);
        else dynamicDraws.push(rec);
      },
      render: (s: THREE.Scene, c: THREE.Camera) => {
        s.traverseVisible((o) => {
          const m = o as THREE.Mesh;
          if (m.isMesh !== true || !m.castShadow) return;
          roFn?.(m, s, c, m.geometry, m.material, null, null, null, null);
        });
      },
    };

    // Wire PassShadowNode directly via setup() and override target/updateShadow to run mockRenderer.render.
    const builder = { renderer: mockRenderer, camera };
    const priv = shadowInside<{
      staticNode: { shadowMap: THREE.RenderTarget; casters: MapCasters; drawn: number; drawnWith: { has(o: THREE.Object3D): boolean }; updateShadow: (f: unknown) => void; draw: (f: unknown) => void };
      dynamicNode: { shadowMap: THREE.RenderTarget; casters: MapCasters; drawn: number; updateShadow: (f: unknown) => void; draw: (f: unknown) => void };
      underlay: { mesh: THREE.Mesh; offset: { value: THREE.Vector2 }; scale: { value: number }; shift: { value: number } };
    }>(cached);
    const origSetup = cached.setup.bind(cached);
    // Call setup once with a minimal ensureTarget override via temporary spy on ShadowNode.prototype.setupRenderTarget.
    const snProto = ShadowNode.prototype as unknown as { setupRenderTarget?: () => unknown; updateShadow?: (f: unknown) => void };
    const origRT = snProto.setupRenderTarget;
    const origUpdateShadow = snProto.updateShadow;
    const fakeRT = new THREE.RenderTarget(512, 512, { depthTexture: new THREE.DepthTexture(512, 512) });
    snProto.setupRenderTarget = () => ({ shadowMap: fakeRT, depthTexture: fakeRT.depthTexture });
    snProto.updateShadow = function (this: { getShadowRenderObjectFunction(r: unknown): typeof roFn; shadow: { camera: THREE.Camera } }, f: unknown) {
      const fr = f as { renderer: typeof mockRenderer; scene: THREE.Scene };
      const saved = fr.renderer.getRenderObjectFunction();
      fr.renderer.setRenderObjectFunction(this.getShadowRenderObjectFunction(fr.renderer));
      try {
        fr.renderer.render(fr.scene, this.shadow.camera);
      } finally {
        fr.renderer.setRenderObjectFunction(saved);
      }
    };
    try {
      origSetup(builder as never);
      const reachFn = (o: THREE.Object3D) => !outReachSet.has(o);
      priv.staticNode.casters.reach = reachFn;
      priv.dynamicNode.casters.reach = reachFn;

      currentPass = 'static';
      priv.staticNode.draw({ renderer: mockRenderer, scene, camera, frameId: 1 });
      currentPass = 'dynamic';
      priv.dynamicNode.draw({ renderer: mockRenderer, scene, camera, frameId: 1 });
    } finally {
      snProto.setupRenderTarget = origRT;
      snProto.updateShadow = origUpdateShadow;
      for (const m of staticMeshes) showForStaticPass(m, false);
      fakeRT.depthTexture?.dispose();
      fakeRT.dispose();
    }

    // Static pass: exactly 2 merged group draws (one for matA, one for matB), each with 15 in-reach offsets,
    // routed through shadowSourceOf (plain shadow source, NOT matA/matB directly).
    expect(staticDraws.length).toBe(2);
    for (const d of staticDraws) {
      expect(d.obj.userData[COPY_MERGED_GROUP_KEY]).toBeDefined();
      expect(d.offsets.length).toBe(15);
      expect(d.mat).not.toBe(matA);
      expect(d.mat).not.toBe(matB);
      expect(d.mat.name).toBe('shadow-source-plain');
    }
    // Every in-reach static row is recorded as held by drawnWith; none of the out-of-reach rows are.
    for (const m of inReachSet) expect(priv.staticNode.drawnWith.has(m)).toBe(true);
    for (const m of outReachSet) expect(priv.staticNode.drawnWith.has(m)).toBe(false);

    // Dynamic pass: leaves ALL static rows out; draws the 3 moving rows as 1 merged group with 3 offsets.
    expect(priv.dynamicNode.casters.missed).toBe(false);
    expect(dynamicDraws.length).toBe(1);
    expect(dynamicDraws[0]!.obj.userData[COPY_MERGED_GROUP_KEY]).toBeDefined();
    expect(dynamicDraws[0]!.offsets.length).toBe(3);

    occ.dispose();
  });

  it('program warmer builds one program per merged group key (material + layout + path), not one per row', () => {
    const renderer = rendererWithFeature(true);
    const occ = new InstanceOcclusion(renderer, { drawing: 1, firstPass: () => true }, undefined, undefined, undefined, true);
    const matA = new MeshStandardNodeMaterial();
    const matB = new MeshStandardNodeMaterial();
    const world = new THREE.Matrix4();

    const rowMeshes: THREE.Mesh[] = [];
    for (let i = 0; i < 20; i += 1) {
      const mat = i < 10 ? matA : matB;
      const m = new THREE.Mesh(new THREE.BoxGeometry(1 + i * 0.02, 1, 1), mat);
      m.castShadow = true;
      // Vary receiveShadow/renderOrder across rows: color/shadow warmer key still collapses by (material, layout, path).
      m.receiveShadow = i % 2 === 0;
      m.renderOrder = i % 3;
      rowMeshes.push(m);
      const shareMeshes = [{ mesh: m, group: 0, level: 0, near: false, staticAll: true }];
      const share: CopyRowsShare = { name: `w-${i}`, groups: [{ distances: [0], culls: false }], meshes: shareMeshes, world };
      occ.adoptCopies(makeSource({ count: 2, meshes: shareMeshes, share, world }));
      const row = occ.copySets.sharedRowOf(share, m)!;
      m.userData[COPY_ROW_KEY] = { binding: { mode: 0, list: 0, row }, local: new THREE.Matrix4(), bend: 1, mergedPath: 'first-instance', pools: () => null };
    }

    const camera = new THREE.PerspectiveCamera();
    occ.update([], camera, undefined, makeCullView(camera));

    const built = new Set<string>();
    const colorGroups: THREE.Object3D[][] = [];
    const shadowGroups: THREE.Object3D[][] = [];
    const warmer = new ProgramWarmer({
      idle: () => true,
      want: () => undefined,
      wantGroups: () => undefined,
      wantBackground: (gs, done) => {
        colorGroups.push(...gs.map((g) => [...g]));
        done?.();
      },
      wantShadows: (gs, _presents, done) => {
        shadowGroups.push(...gs.map((g) => [...g]));
        done?.();
      },
    });

    // Collect merged group meshes AND individual row meshes: both share the same 2 `(material, layout, path)` keys.
    const groupMeshes = [...occ.mergedDraws.groups()].map((g) => g.mesh);
    expect(groupMeshes.length).toBeGreaterThan(2);
    const allObjects = [...groupMeshes, ...rowMeshes];
    warmer.add(
      hiddenWarmDraw(allObjects, () => oneByProgramKey(allObjects, programKeyOf, built), {
        kind: 'copies',
        built,
      }),
    );
    warmer.frame();

    expect(colorGroups.flat().length).toBe(2);
    expect(new Set(colorGroups.flat().map((o) => programKeyOf(o as THREE.Mesh))).size).toBe(2);
    // Both MeshStandardNodeMaterial instances share the same plain shadow source, so shadow key collapses to 1.
    expect(shadowGroups.flat().length).toBe(1);
    expect(new Set(shadowGroups.flat().map((o) => shadowKeyOf(o as THREE.Mesh))).size).toBe(1);

    // Changing mergedPath changes the key.
    const otherPathMesh = new THREE.Mesh(groupMeshes[0]!.geometry, groupMeshes[0]!.material);
    otherPathMesh.userData = { ...groupMeshes[0]!.userData, [COPY_ROW_KEY]: { ...(groupMeshes[0]!.userData[COPY_ROW_KEY] as CopyRowDraw), mergedPath: 'per-row' } };
    expect(programKeyOf(otherPathMesh)).not.toBe(programKeyOf(groupMeshes[0]!));

    occ.dispose();
  });

  it('the first program built already leaves out the pixels a fading copy does not keep; a shadow stays whole', () => {
    installGpuCopies();
    const renderer = rendererWithFeature(true);
    const occ = new InstanceOcclusion(renderer, { drawing: 1, firstPass: () => true }, undefined, undefined, undefined, true);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new MeshStandardNodeMaterial());
    const world = new THREE.Matrix4();
    const meshes = [{ mesh, group: 0, level: 0, near: false, staticAll: true }];
    occ.adoptCopies(makeSource({ count: 4, meshes, share: { groups: [{ distances: [0], culls: false }], meshes, world }, world }));
    const camera = new THREE.PerspectiveCamera();
    occ.update([], camera, undefined, makeCullView(camera));
    const merged = [...occ.mergedDraws.groups()][0]!.mesh;
    const scene = litScene();
    // Built once: three keeps the first program of a kind for every draw of it.
    const pixels = fragmentWgslOf(renderer, scene, merged);
    expect(pixels).toMatch(/tlCopyFade[^;]*vec3<f32>/);
    expect(pixels.match(/\bdiscard\b/g)).toHaveLength(1);
    expect(fragmentWgslOf(renderer, scene, mesh)).not.toMatch(/tlCopyFade|\bdiscard\b/);

    const shadow = new MeshStandardNodeMaterial();
    (shadow as unknown as { isShadowPassMaterial: boolean }).isShadowPassMaterial = true;
    const caster = new THREE.Mesh(merged.geometry, shadow);
    caster.userData = merged.userData;
    const cast = wgslOf(renderer, scene, caster);
    expect(cast).toMatch(/instanceIndex/);
    expect(cast).not.toMatch(/tlCopyFade|\bdiscard\b/);
    occ.dispose();
  });

  it('a group let go while its program waits to be built still builds the one its kind draws with', () => {
    installGpuCopies();
    const renderer = rendererWithFeature(true);
    const occ = new InstanceOcclusion(renderer, { drawing: 1, firstPass: () => true }, undefined, undefined, undefined, true);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new MeshStandardNodeMaterial());
    const world = new THREE.Matrix4();
    const meshes = [{ mesh, group: 0, level: 0, near: false, staticAll: true }];
    const src = makeSource({ count: 4, meshes, share: { groups: [{ distances: [0], culls: false }], meshes, world }, world });
    occ.adoptCopies(src);
    const camera = new THREE.PerspectiveCamera();
    occ.update([], camera, undefined, makeCullView(camera));
    const merged = [...occ.mergedDraws.groups()][0]!.mesh;
    const scene = litScene();
    const drawn = wgslOf(renderer, scene, merged);
    expect(drawn.includes('instanceIndex')).toBe(true);

    let told = 0;
    merged.addEventListener('dispose', () => void (told += 1));

    // Three keeps a program by its material and layout: the next group of this kind draws with what is built now.
    occ.forgetCopies(src);
    expect(occ.mergedDraws.size).toBe(0);
    expect(wgslOf(renderer, scene, merged) === drawn).toBe(true);
    // The renderer lets go of what it made for the draw.
    expect(told).toBe(1);
    occ.dispose();
  });

  it('picking finds exact owning set and copy index with rowMerge on and off', () => {
    for (const rowMerge of [true, false]) {
      const renderer = rendererWithFeature(true);
      const occ = new InstanceOcclusion(renderer, { drawing: 1, firstPass: () => true }, undefined, undefined, undefined, rowMerge);
      const scene = new THREE.Scene();
      scene.userData[INSTANCE_CULLER_KEY] = occ;

      const mat = new MeshStandardNodeMaterial();
      const root = new THREE.Group();
      root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat));
      const template = { glbRoot: root } as unknown as ModelInstance;

      const makeFloats = (positions: readonly [number, number, number][]): Float32Array => {
        const f = new Float32Array(positions.length * INSTANCE_FLOATS);
        positions.forEach(([x, y, z], i) => {
          f.set([x, y, z, 0, 0, 0, 1, 1, 1, 1], i * INSTANCE_FLOATS);
        });
        return f;
      };

      const setA = buildGpuCopySet(template, makeFloats([[0, 0, 0], [5, 0, 0]]), 2, 'set-a');
      const setB = buildGpuCopySet(template, makeFloats([[10, 0, 0], [15, 0, 0]]), 2, 'set-b');
      scene.add(setA.group);
      scene.add(setB.group);
      scene.updateMatrixWorld(true);

      const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100);
      const view = makeCullView(camera);
      // Trigger first draw adoption into table.
      for (const s of [setA, setB]) {
        for (const m of s.drawMeshes) {
          m.onBeforeRender({} as never, scene, camera, m.geometry, m.material as never, null as never);
        }
      }
      occ.update(scene.children, camera, undefined, view);

      const raycaster = new THREE.Raycaster(new THREE.Vector3(15, 0, 5), new THREE.Vector3(0, 0, -1));
      const hits = raycaster.intersectObjects(scene.children, true);
      expect(hits.length).toBeGreaterThanOrEqual(1);
      const hit = hits[0]!;
      expect(setB.copyOf(hit.object, hit.instanceId ?? -1)).toBe(1);
      expect(setA.copyOf(hit.object, hit.instanceId ?? -1)).toBeNull();

      // Merged group meshes never answer rays directly.
      for (const g of occ.mergedDraws.groups()) {
        const gHits: THREE.Intersection[] = [];
        g.mesh.raycast(raycaster, gHits);
        expect(gHits.length).toBe(0);
      }

      setA.dispose();
      setB.dispose();
      occ.dispose();
    }
  });

  it('wind mark added/removed relocates row to the new layout pool, updates table offsets, and moves group', () => {
    const renderer = rendererWithFeature(true);
    const occ = new InstanceOcclusion(renderer, { drawing: 1, firstPass: () => true }, undefined, undefined, undefined, true);
    const mat = new MeshStandardNodeMaterial();
    mat.userData[WIND_REACH_KEY] = 20;
    const world = new THREE.Matrix4();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
    mesh.castShadow = true;

    const shareMeshes = [{ mesh, group: 0, level: 0, near: false, staticAll: true }];
    const share: CopyRowsShare = { name: 'wind', groups: [{ distances: [0], culls: false }], meshes: shareMeshes, world };
    occ.adoptCopies(makeSource({ count: 3, meshes: shareMeshes, share, world }));
    const row = occ.copySets.sharedRowOf(share, mesh)!;

    const camera = new THREE.PerspectiveCamera();
    const view = makeCullView(camera);
    occ.update([], camera, undefined, view);

    const leaseBefore = row.poolLease!;
    const groupBefore = occ.mergedDraws.groupOfObject(mesh)!;
    const chunkBefore = leaseBefore.chunk;
    expect(mesh.geometry.hasAttribute(WIND_STILL_ATTRIBUTE)).toBe(false);
    expect(leaseBefore).toBeTruthy();

    // Add wind-still mark past wind reach (nearest = 50 >= reach 20).
    expect(syncWindStill(mesh, 50)).toBe(true);
    expect(mesh.geometry.hasAttribute(WIND_STILL_ATTRIBUTE)).toBe(true);
    // Updating relocates the row automatically via wind-layout check in CopyRowsTable.list().
    occ.update([], camera, undefined, view);

    const leaseAfter = row.poolLease!;
    const groupAfter = occ.mergedDraws.groupOfObject(mesh)!;
    expect(leaseAfter).not.toBe(leaseBefore);
    expect(leaseAfter.chunk).not.toBe(chunkBefore);
    expect(chunkBefore.disposed).toBe(true);
    expect(leaseAfter.chunk.layout.key).toContain(WIND_STILL_ATTRIBUTE);
    expect(groupAfter).not.toBe(groupBefore);
    expect(groupAfter.geometry.hasAttribute(WIND_STILL_ATTRIBUTE)).toBe(true);

    // Its group draws it from its new place in the pool, its own mesh still from its own geometry.
    const { drawTable } = (occ as unknown as { copyRows: { drawTable: CopyDrawTable } }).copyRows;
    const pooled = drawTable.readStaticArgs(row.tableIndex, true);
    expect([pooled.first, pooled.baseVertex]).toEqual([leaseAfter.firstIndex, leaseAfter.baseVertex]);
    const own = drawTable.readStaticArgs(row.tableIndex);
    expect([own.first, own.baseVertex, own.count]).toEqual([0, 0, mesh.geometry.index!.count]);

    // Removing the wind mark relocates it back cleanly.
    expect(syncWindStill(mesh, 5)).toBe(true);
    occ.update([], camera, undefined, view);
    const leaseBack = row.poolLease!;
    expect(leaseBack.chunk.layout.key).not.toContain(WIND_STILL_ATTRIBUTE);
    expect(leaseAfter.chunk.disposed).toBe(true);
    expect(occ.mergedDraws.groupOfObject(mesh)!.geometry.hasAttribute(WIND_STILL_ATTRIBUTE)).toBe(false);

    occ.dispose();
  });

  it('opts out custom decal-layer rows and keeps merged group bounds derived from members', () => {
    const renderer = rendererWithFeature(true);
    const occ = new InstanceOcclusion(renderer, { drawing: 1, firstPass: () => true }, undefined, undefined, undefined, true);
    const mat = new MeshStandardNodeMaterial();
    const world = new THREE.Matrix4();

    const mOk = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), mat);
    const mDecal = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), mat);
    mDecal.userData[DECAL_LAYERS_KEY] = 1 << 2;
    const meshes = [
      { mesh: mOk, group: 0, level: 0, near: false, staticAll: true },
      { mesh: mDecal, group: 0, level: 0, near: false, staticAll: true },
    ];
    const share: CopyRowsShare = { name: 'decal', groups: [{ distances: [0], culls: false }], meshes, world };
    occ.adoptCopies(makeSource({ count: 2, meshes, share, world }));
    const rOk = occ.copySets.sharedRowOf(share, mOk)!;
    const rDecal = occ.copySets.sharedRowOf(share, mDecal)!;
    expect(rOk.poolLease).not.toBeNull();
    expect(rDecal.poolLease).toBeNull();

    const camera = new THREE.PerspectiveCamera();
    occ.update([], camera, undefined, makeCullView(camera));
    expect(occ.mergedDraws.groupOfObject(mDecal)).toBeNull();
    const group = occ.mergedDraws.groupOfObject(mOk)!;
    expect(group.mesh.userData[INSTANCE_SET_KEY]).toBe(true);

    // Prepare pass syncs bounding sphere from member geometry (not raw 65,536-vertex pool buffer).
    occ.mergedDraws.beginPass('first');
    occ.mergedDraws.takeForPass(mOk, 'first');
    mOk.geometry.computeBoundingSphere();
    expect(group.geometry.boundingSphere!.radius).toBeCloseTo(mOk.geometry.boundingSphere!.radius, 5);

    occ.dispose();
  });

  it('merges distinct models wearing the same shared graph material across ModelShares into one CopyMergedGroup', () => {
    const keys = ownDrawKeys();
    expect(keys.size).toBe(11);
    for (const k of keys) {
      expect(typeof k).toBe('string');
      expect(k.length).toBeGreaterThan(0);
    }
    installGpuCopies();
    const renderer = rendererWithFeature(true);
    const scene = new THREE.Scene();
    const occ = new InstanceOcclusion(renderer, { drawing: 1, firstPass: () => true }, undefined, undefined, undefined, true);
    occ.attach(scene);
    const tuning = new LodTuning();
    const culler = new ViewCuller();
    const shares = new ModelShares({
      place: (root, shown) => {
        if (shown) {
          scene.add(root);
          culler.listed(root);
        } else {
          culler.unlisted(root);
          root.removeFromParent();
        }
      },
      tuningRevision: () => 0,
    });
    const sharedMat = new MeshStandardNodeMaterial();
    const origA = new THREE.MeshStandardMaterial();
    const origB = new THREE.MeshStandardMaterial();

    const makeFloats = (x: number): Float32Array => {
      const f = new Float32Array(2 * INSTANCE_FLOATS);
      f.set([x, 0, -10, 0, 0, 0, 1, 1, 1, 1], 0);
      f.set([x + 2, 0, -10, 0, 0, 0, 1, 1, 1, 1], INSTANCE_FLOATS);
      return f;
    };
    const addModelSet = (id: string, modelKey: string, geom: THREE.BufferGeometry, orig: THREE.Material, x: number) => {
      const root = new THREE.Group();
      const mesh = new THREE.Mesh(geom, sharedMat);
      root.add(mesh);
      const set = buildGpuCopySet({ glbRoot: root } as unknown as ModelInstance, makeFloats(x), 2, id, { chunkSize: 16, tuning });
      for (const m of set.meshes) {
        m.userData[SOURCE_MATERIAL_KEY] = orig;
        m.userData[MATERIAL_IDS_KEY] = { 'digest-shared': 'mat-shared-atlas' };
      }
      scene.add(set.group);
      culler.listed(set.group);
      const key = set.shareKey();
      expect(key).not.toBeNull();
      const share = shares.join(`${modelKey}|${key}`, set.member);
      set.joinShare(share);
      for (const m of share.meshes) m.onBeforeRender(null as never, scene, new THREE.PerspectiveCamera(), m.geometry, sharedMat, null as never);
      return share;
    };

    const shareA = addModelSet('set-a', 'model-a', new THREE.BoxGeometry(1, 1, 1), origA, -4);
    const shareB = addModelSet('set-b', 'model-b', new THREE.BoxGeometry(2, 2, 2), origB, 4);
    expect(shareA).not.toBe(shareB);
    expect(shares.size).toBe(2);

    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 200);
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix();
    culler.update(camera);
    occ.update([], camera, undefined, culler.view);

    const rowA = occ.copySets.sharedRowOf(shareA.rows, shareA.meshes[0]!)!;
    const rowB = occ.copySets.sharedRowOf(shareB.rows, shareB.meshes[0]!)!;
    expect(rowA.sharedWorld).toBe(true);
    expect(rowB.sharedWorld).toBe(true);

    const groupA = occ.mergedDraws.groupOfObject(shareA.meshes[0]!);
    const groupB = occ.mergedDraws.groupOfObject(shareB.meshes[0]!);
    expect(groupA).not.toBeNull();
    expect(groupB).toBe(groupA);
    expect(occ.mergedDraws.size).toBe(1);

    shares.dispose();
    occ.dispose();
  });
});
