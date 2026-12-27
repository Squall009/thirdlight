/**
 * Instance sets' draws are three-static, and the `static-draws` refresh rule answers for what three then stops
 * comparing. Real copy sets (`copies-gpu.ts`), their draws asked by the observer three's real r187 `NodeMaterial` makes
 * for their build (the engine's rules installed through `setupObserver`), drawn as three's renderer hands a render
 * object to it. Counts of full refreshes, never time.
 */
import * as THREE from 'three';
import { LightsNode, MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, NodeMaterial, NodeMaterialObserver, RenderObjectRefreshType } from 'three/webgpu';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';
import { INSTANCE_FLOATS } from '@thirdlight/project-model';

import { createAttributeInstancedMesh, installAttributeInstancing } from './attribute-instancing';
import { cameraRelative, cameraRelativeModelView } from './camera-relative';
import { buildGpuCopySet, type GpuCopySetOptions } from './copies-gpu';
import { installMotionVectors, MOTION_TARGET, motionFrameBegins } from './motion-vectors';
import { NO_FIXED_NODES_KEY } from './observer-refresh';
import { decalVariant, DECAL_LAYERS_KEY, ProjectedDecals } from './projected-decals';
import { SKIN_DRAW_KEY } from './skin-draw';
import { SkinPalettes } from './skin-palettes';
import { FIXED_ORIGIN_WORLD_KEY, markFixedNodes, refreshStaticDraw, staticDrawsFrame } from './static-draws';
import { VoxelPieceTint } from './voxel-piece-tint';
import { createVoxelSurface, VOXEL_CREASE_ATTRIBUTE, VOXEL_SURFACE_KEY } from './voxel-surface';
import type { ModelInstance } from './visual';

const { FULL } = RenderObjectRefreshType;
const COPIES = 6;

type Observer = { needsRefresh(renderObject: object, frame: object): number };

/** A model of one level, two meshes of `material`. */
function template(material: THREE.Material): ModelInstance {
  const root = new THREE.Group();
  root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material), new THREE.Mesh(new THREE.BoxGeometry(0.5, 2, 0.5), material));
  return { glbRoot: root } as unknown as ModelInstance;
}

function copies(): Float32Array {
  const f = new Float32Array(COPIES * INSTANCE_FLOATS);
  for (let c = 0; c < COPIES; c += 1) f.set([c * 3, 0, 0, 0, 0, 0, 1, 1, 1, 1], c * INSTANCE_FLOATS);
  return f;
}

/**
 * A set of `material` under a holder, in a scene with a shadow-casting sun, its draws asked once a pass: each draw's
 * answer through the observer its build made (with the rules), or three's own observer (`own`).
 */
function stage(material: THREE.Material, opts: { motion?: boolean; own?: boolean; set?: GpuCopySetOptions } = {}) {
  installMotionVectors();
  const scene = new THREE.Scene();
  const holder = new THREE.Group();
  scene.add(holder);
  const set = buildGpuCopySet(template(material), copies(), COPIES, 'set', { chunkSize: 8, ...opts.set });
  holder.add(set.group);
  scene.updateMatrixWorld(true);
  const sun = new THREE.DirectionalLight();
  sun.castShadow = true;
  const lightsNode = new LightsNode().setLights([sun]);
  const mrt = opts.motion === true ? TSL.mrt({ output: TSL.vec4(1), [MOTION_TARGET]: TSL.vec4(0) }) : null;
  const canvas = {};
  const renderer = { getMRT: () => mrt, getRenderTarget: () => null, getOutputRenderTarget: () => null, getCanvasTarget: () => canvas };
  const context = { width: 64, height: 64 };
  const draws = set.drawMeshes.map((mesh) => {
    const m = mesh.material as THREE.Material;
    const builder = { material: m, object: mesh, geometry: mesh.geometry, context: {} };
    const observer: Observer = opts.own === true ? (new NodeMaterialObserver(builder as never) as unknown as Observer) : ((m as unknown as { setupObserver(b: object): Observer }).setupObserver(builder));
    const attributes = { disposeVersion: 0, has: () => true };
    const renderObject = { object: mesh, material: m, geometry: mesh.geometry, lightsNode, bundle: null, scene, context, renderer, _geometries: { attributes }, getVertexBuffers: () => [], getIndex: () => null };
    return { mesh, observer, renderObject };
  });
  let renderId = 0;
  return {
    set,
    holder,
    scene,
    sun,
    context,
    draws,
    /** One frame of one pass: how many of the set's draws were refreshed fully. */
    pass(): number {
      staticDrawsFrame(renderer);
      motionFrameBegins();
      renderId += 1;
      let full = 0;
      for (const d of draws) if (d.observer.needsRefresh(d.renderObject, { renderer, renderId }) === FULL) full += 1;
      return full;
    },
    /** `n` passes' full refreshes, pass by pass. */
    passes(n: number): number[] {
      return Array.from({ length: n }, () => this.pass());
    },
  };
}

describe('static set draws', () => {
  it('are three-static, refreshed fully only at their first passes while nothing changes', () => {
    const s = stage(new MeshStandardNodeMaterial());
    const n = s.draws.length;
    expect(n).toBeGreaterThan(0);
    expect(s.draws.every((d) => d.mesh.static)).toBe(true);
    expect(s.passes(6)).toEqual([n, 0, 0, 0, 0, 0]);
    // Under a motion target: three's first full refresh and the motion vectors' one more, then none.
    const m = stage(new MeshStandardNodeMaterial(), { motion: true });
    expect(m.passes(6)).toEqual([n, n, 0, 0, 0, 0]);
    // A set that moves by itself is left to three's compare.
    const moving = stage(new MeshStandardNodeMaterial(), { set: { movesByItself: true } });
    expect(moving.draws.some((d) => d.mesh.static)).toBe(false);
  });

  it('are refreshed once for each change three no longer compares, where three alone would not', () => {
    const changes: Array<[string, (s: ReturnType<typeof stage>, m: MeshStandardNodeMaterial) => void]> = [
      ['a material value', (_s, m) => m.color.set(0x336699)],
      ['a material version', (_s, m) => void (m.needsUpdate = true)],
      ['a texture given', (_s, m) => void (m.map = new THREE.Texture())],
      ['an attribute version', (s) => s.draws.forEach((d) => void (d.mesh.geometry.getAttribute('normal').needsUpdate = true))],
      ['the index', (s) => s.draws.forEach((d) => d.mesh.geometry.setIndex([0, 1, 2]))],
      ['the draw range', (s) => s.draws.forEach((d) => d.mesh.geometry.setDrawRange(0, 3))],
      ['the shadow map size', (s) => s.sun.shadow.mapSize.set(2048, 2048)],
      ['the environment', (s) => void (s.scene.environment = new THREE.Texture())],
      ['the environment intensity', (s) => void (s.scene.environmentIntensity = 0.5)],
      ['the target size', (s) => void (s.context.width = 128)],
      ['the holder moved', (s) => {
        s.holder.position.x += 2;
        s.scene.updateMatrixWorld(true);
      }],
    ];
    for (const [what, change] of changes) {
      const m = new MeshStandardNodeMaterial();
      const s = stage(m);
      const n = s.draws.length;
      s.passes(2);
      change(s, m);
      expect([what, ...s.passes(3)]).toEqual([what, n, 0, 0]);
    }
    // Texture transitions (texture -> offset -> matrix -> null) and in-place Color mutation.
    const tm = new MeshStandardNodeMaterial();
    tm.map = new THREE.Texture();
    const ts = stage(tm);
    const tn = ts.draws.length;
    ts.passes(2);
    tm.map.offset.set(0.5, 0.25);
    expect(ts.passes(2)).toEqual([tn, 0]);
    tm.map.matrix.elements[6] = 0.75;
    expect(ts.passes(2)).toEqual([tn, 0]);
    tm.map = null;
    expect(ts.passes(2)).toEqual([tn, 0]);
    tm.map = new THREE.Texture();
    expect(ts.passes(2)).toEqual([tn, 0]);
    tm.color.setRGB(0.2, 0.4, 0.6);
    expect(ts.passes(2)).toEqual([tn, 0]);
    // three's own observer for the same static draws sees none of a value change, a version bump or a move.
    const m = new MeshStandardNodeMaterial();
    const own = stage(m, { own: true });
    own.passes(2);
    m.color.set(0x336699);
    m.needsUpdate = true;
    own.holder.position.x += 2;
    own.scene.updateMatrixWorld(true);
    expect(own.passes(2)).toEqual([0, 0]);
  });

  it('are refreshed fully twice after a move under a motion target, so the last world matrix catches up', () => {
    const s = stage(new MeshStandardNodeMaterial(), { motion: true });
    const n = s.draws.length;
    s.passes(3);
    s.holder.position.z -= 1;
    s.scene.updateMatrixWorld(true);
    expect(s.passes(4)).toEqual([n, n, 0, 0]);
    // A value change under the same target: two as well (the object's uniforms roll over with it).
    (s.draws[0]!.mesh.material as MeshStandardNodeMaterial).roughness = 0.3;
    expect(s.passes(3)).toEqual([n, n, 0]);
  });

  it('leave a set whose material moves its vertices (wind) refreshed fully every pass, as three does', () => {
    const wind = new MeshStandardNodeMaterial();
    wind.positionNode = TSL.positionLocal.add(TSL.vec3(TSL.sin(TSL.time), 0, 0));
    const s = stage(wind);
    const n = s.draws.length;
    expect(s.draws.every((d) => d.mesh.static)).toBe(true);
    expect(s.passes(4)).toEqual([n, n, n, n]);
    const own = stage(wind, { own: true });
    expect(own.passes(4)).toEqual([n, n, n, n]);
  });

  it('tracks every MeshStandardNodeMaterial field on the specialized path and keeps MeshPhysicalNodeMaterial on the fallback path', () => {
    const m = new MeshStandardNodeMaterial();
    const s = stage(m);
    const n = s.draws.length;
    s.passes(2);

    const scalars: Array<[string, () => void]> = [
      ['alphaTest', () => void (m.alphaTest = 0.25)],
      ['aoMapIntensity', () => void (m.aoMapIntensity = 0.4)],
      ['bumpScale', () => void (m.bumpScale = 2)],
      ['displacementBias', () => void (m.displacementBias = 0.1)],
      ['displacementScale', () => void (m.displacementScale = 0.5)],
      ['emissiveIntensity', () => void (m.emissiveIntensity = 1.5)],
      ['envMapIntensity', () => void (m.envMapIntensity = 0.7)],
      ['lightMapIntensity', () => void (m.lightMapIntensity = 0.8)],
      ['metalness', () => void (m.metalness = 0.6)],
      ['opacity', () => void (m.opacity = 0.9)],
      ['roughness', () => void (m.roughness = 0.35)],
      ['wireframe', () => void (m.wireframe = true)],
      ['color', () => void m.color.setRGB(0.1, 0.2, 0.3)],
      ['emissive', () => void m.emissive.setRGB(0.3, 0.2, 0.1)],
      ['normalScale', () => void m.normalScale.set(0.5, 1.5)],
      ['envMapRotation', () => void m.envMapRotation.set(0.1, 0.2, 0.3, 'YXZ')],
    ];
    for (const [what, mutate] of scalars) {
      mutate();
      expect([what, ...s.passes(2)]).toEqual([what, n, 0]);
    }

    const texFields: Array<
      'alphaMap' | 'aoMap' | 'bumpMap' | 'displacementMap' | 'emissiveMap' | 'envMap' | 'lightMap' | 'map' | 'metalnessMap' | 'normalMap' | 'roughnessMap'
    > = ['alphaMap', 'aoMap', 'bumpMap', 'displacementMap', 'emissiveMap', 'envMap', 'lightMap', 'map', 'metalnessMap', 'normalMap', 'roughnessMap'];
    for (const field of texFields) {
      const t1 = new THREE.Texture();
      const t2 = new THREE.Texture();
      m[field] = t1;
      expect([`${field}:set`, ...s.passes(2)]).toEqual([`${field}:set`, n, 0]);
      m[field] = t2;
      expect([`${field}:swap`, ...s.passes(2)]).toEqual([`${field}:swap`, n, 0]);
      t2.offset.set(0.25, 0.5);
      expect([`${field}:offset`, ...s.passes(2)]).toEqual([`${field}:offset`, n, 0]);
      t2.needsUpdate = true;
      expect([`${field}:version`, ...s.passes(2)]).toEqual([`${field}:version`, n, 0]);
      t2.dispose();
      expect([`${field}:dispose`, ...s.passes(2)]).toEqual([`${field}:dispose`, n, 0]);
      m[field] = null;
      expect([`${field}:clear`, ...s.passes(2)]).toEqual([`${field}:clear`, n, 0]);
    }

    // MeshPhysicalNodeMaterial must keep using the generic partitioned path (tracking physical-only properties).
    const pm = new MeshPhysicalNodeMaterial();
    const ps = stage(pm);
    const pn = ps.draws.length;
    ps.passes(2);
    pm.clearcoat = 0.8;
    expect(ps.passes(2)).toEqual([pn, 0]);
  });

  it('skips world-matrix comparison for FIXED_ORIGIN_WORLD_KEY only when matrix auto updates are off, while still tracking other changes', () => {
    const lockedMat = new MeshStandardNodeMaterial();
    const locked = stage(lockedMat);
    const ln = locked.draws.length;
    for (const d of locked.draws) {
      d.mesh.userData[FIXED_ORIGIN_WORLD_KEY] = true;
      d.mesh.matrixAutoUpdate = false;
      d.mesh.matrixWorldAutoUpdate = false;
    }
    locked.passes(2);
    // Direct world matrix write is skipped on an origin-locked static draw.
    for (const d of locked.draws) d.mesh.matrixWorld.elements[12] = 99;
    expect(locked.passes(2)).toEqual([0, 0]);
    // Material, geometry, light, environment, and target size changes still trigger a full refresh.
    lockedMat.roughness = 0.2;
    expect(locked.passes(2)).toEqual([ln, 0]);
    locked.draws.forEach((d) => void (d.mesh.geometry.getAttribute('normal').needsUpdate = true));
    expect(locked.passes(2)).toEqual([ln, 0]);
    locked.sun.shadow.mapSize.set(1024, 1024);
    expect(locked.passes(2)).toEqual([ln, 0]);
    locked.scene.environmentIntensity = 0.25;
    expect(locked.passes(2)).toEqual([ln, 0]);
    locked.context.height = 128;
    expect(locked.passes(2)).toEqual([ln, 0]);

    // When matrixAutoUpdate or matrixWorldAutoUpdate is true, FIXED_ORIGIN_WORLD_KEY does not skip matrix checks.
    const unlocked = stage(new MeshStandardNodeMaterial());
    const un = unlocked.draws.length;
    for (const d of unlocked.draws) {
      d.mesh.userData[FIXED_ORIGIN_WORLD_KEY] = true;
      d.mesh.matrixAutoUpdate = true;
      d.mesh.matrixWorldAutoUpdate = false;
    }
    unlocked.passes(2);
    for (const d of unlocked.draws) d.mesh.matrixWorld.elements[12] = 42;
    expect(unlocked.passes(2)).toEqual([un, 0]);
  });

  it('keeps skinned batches static and uploads a shared SkinPalettes buffer at most once per version across colour and plain shadow passes', () => {
    installMotionVectors();
    installAttributeInstancing();
    const { SHARED, NONE } = RenderObjectRefreshType;
    const pool = new SkinPalettes();
    const skels = Array.from({ length: 4 }, () => {
      const b = new THREE.Bone();
      b.updateMatrixWorld(true);
      const s = new THREE.Skeleton([b], [new THREE.Matrix4()]);
      pool.attach(s);
      return s;
    });
    /** Every character moved on, and its palette written. */
    const poseFrame = (): void => {
      for (const s of skels) {
        s.bones[0]!.position.x += 1;
        s.bones[0]!.updateMatrixWorld(true);
      }
      pool.write();
    };
    pool.write();

    const makeSkinnedGeo = (): THREE.BufferGeometry => {
      const g = new THREE.BoxGeometry(1, 1, 1);
      const n = g.getAttribute('position').count;
      g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4), 4));
      const weights = new Float32Array(n * 4);
      for (let i = 0; i < n; i += 1) weights[i * 4] = 1;
      g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
      return g;
    };

    const scene = new THREE.Scene();
    const sun = new THREE.DirectionalLight();
    sun.castShadow = true;
    const lightsNode = new LightsNode().setLights([sun]);
    const mrt = TSL.mrt({ output: TSL.vec4(1), [MOTION_TARGET]: TSL.vec4(0) });
    const canvas = {};
    const colorRenderer = { getMRT: () => mrt, getRenderTarget: () => null, getOutputRenderTarget: () => null, getCanvasTarget: () => canvas };
    const shadowRenderer = { getMRT: () => null, getRenderTarget: () => null, getOutputRenderTarget: () => null, getCanvasTarget: () => canvas };
    const context = { width: 64, height: 64 };
    const colorMat = new MeshStandardNodeMaterial();
    const shadowMat = new NodeMaterial() as NodeMaterial & { isShadowPassMaterial: boolean };
    shadowMat.isShadowPassMaterial = true;
    shadowMat.colorNode = TSL.vec4(0, 0, 0, 1);

    const rawInsts = skels.map((s) => {
      const inst = createAttributeInstancedMesh(makeSkinnedGeo(), colorMat, 4, { paletteBases: true, sphere: new THREE.Sphere(new THREE.Vector3(), 1) });
      inst.count = 1;
      inst.paletteBases![0] = pool.baseOf(s)!;
      inst.markChanged();
      inst.mesh.userData[SKIN_DRAW_KEY] = { pool, bind: new THREE.Matrix4() };
      expect(inst.mesh.static).toBe(true);
      expect(inst.mesh.matrixAutoUpdate).toBe(false);
      expect(inst.mesh.matrixWorldAutoUpdate).toBe(false);
      expect(inst.mesh.userData[FIXED_ORIGIN_WORLD_KEY]).toBe(true);
      return inst;
    });
    const makeObserver = (mat: THREE.Material) => {
      const sample = rawInsts[0]!.mesh;
      const builder = { material: mat, object: sample, geometry: sample.geometry, context: {} };
      return (mat as unknown as { setupObserver(b: object): Observer }).setupObserver(builder);
    };
    const colorObserver = makeObserver(colorMat);
    const shadowObserver = makeObserver(shadowMat);
    const batches = rawInsts.map((inst) => {
      const attributes = { disposeVersion: 0, has: () => true };
      const buildPass = (mat: THREE.Material, observer: Observer, renderer: object) => {
        const renderObject = { object: inst.mesh, material: mat, geometry: inst.mesh.geometry, lightsNode, bundle: null, scene, context, renderer, _geometries: { attributes }, getVertexBuffers: () => [], getIndex: () => null };
        return { observer, renderObject };
      };
      return { inst, color: buildPass(colorMat, colorObserver, colorRenderer), shadow: buildPass(shadowMat, shadowObserver, shadowRenderer) };
    });

    let renderId = 0;
    const runPass = (kind: 'color' | 'shadow', renderer: object, tickFrame = true): number[] => {
      if (tickFrame) {
        staticDrawsFrame(renderer);
        motionFrameBegins();
      }
      renderId += 1;
      return batches.map((b) => b[kind].observer.needsRefresh(b[kind].renderObject, { renderer, renderId }));
    };
    const countOf = (answers: number[], want: number): number => answers.filter((a) => a === want).length;

    // Frame 1: first draw initializes every batch in colour and shadow passes.
    expect(runPass('shadow', shadowRenderer)).toEqual([FULL, FULL, FULL, FULL]);
    expect(runPass('color', colorRenderer, false)).toEqual([FULL, FULL, FULL, FULL]);

    // Frame 2: motion target rolls over after Frame 1's FULL refresh.
    poseFrame();
    expect(runPass('color', colorRenderer)).toEqual([FULL, FULL, FULL, FULL]);

    // Frames 3-5: palette updates toggle frameValue and bump attribute.version; only 1 batch uploads per renderer.
    for (let f = 0; f < 3; f += 1) {
      poseFrame();
      const answers = runPass('color', colorRenderer);
      expect(countOf(answers, FULL)).toBe(1);
      expect(countOf(answers, SHARED)).toBeLessThanOrEqual(1);
      expect(countOf(answers, NONE)).toBeGreaterThanOrEqual(2);
    }

    // Everyone stands still: the other half catches up in one more upload, then no batch uploads anything.
    pool.write();
    expect(countOf(runPass('color', colorRenderer), FULL)).toBe(1);
    pool.write();
    expect(countOf(runPass('color', colorRenderer), FULL)).toBe(0);

    // Two-pass frame sharing one renderer: shadow uploads once; colour gets 0 FULL, 1 SHARED, 3 NONE.
    poseFrame();
    const sharedRenderer = colorRenderer;
    const shadowAnswers = runPass('shadow', sharedRenderer);
    expect(countOf(shadowAnswers, FULL)).toBe(1);
    expect(countOf(shadowAnswers, NONE)).toBe(3);
    const colorAnswers = runPass('color', sharedRenderer, false);
    expect(countOf(colorAnswers, FULL)).toBe(0);
    expect(countOf(colorAnswers, SHARED)).toBe(1);
    expect(countOf(colorAnswers, NONE)).toBe(3);

    // Pool growth swaps StorageBufferAttribute identity: all 4 batches rebind once, then settle back to <= 1 FULL.
    const bigSkels = Array.from({ length: 20 }, () => {
      const bones = Array.from({ length: 16 }, () => new THREE.Bone());
      bones.forEach((b) => b.updateMatrixWorld(true));
      const s = new THREE.Skeleton(bones, bones.map(() => new THREE.Matrix4()));
      pool.attach(s);
      return s;
    });
    expect(bigSkels.length).toBe(20);
    pool.write();
    expect(runPass('color', colorRenderer)).toEqual([FULL, FULL, FULL, FULL]);
    poseFrame();
    const afterGrow = runPass('color', colorRenderer);
    expect(countOf(afterGrow, FULL)).toBe(1);
    expect(countOf(afterGrow, NONE)).toBeGreaterThanOrEqual(2);

    // Updating one batch's instance buffer refreshes only that batch (draw 0 takes SHARED once per renderId).
    batches[2]!.inst.markChanged();
    const oneDirty = runPass('color', colorRenderer);
    expect(oneDirty).toEqual([SHARED, NONE, FULL, NONE]);
    // Motion rollover follows on the next frame for that one batch only.
    const oneRoll = runPass('color', colorRenderer);
    expect(oneRoll).toEqual([SHARED, NONE, FULL, NONE]);
    pool.dispose();
  });

  it('goes on with a shadow pass\'s draws when a light that casts shadows comes: they read no light', () => {
    installMotionVectors();
    installAttributeInstancing();
    const scene = new THREE.Scene();
    const casting = (): THREE.DirectionalLight => Object.assign(new THREE.DirectionalLight(), { castShadow: true });
    const sun = casting();
    const lightsNode = new LightsNode().setLights([sun]);
    const canvas = {};
    const renderer = { getMRT: () => null, getRenderTarget: () => null, getOutputRenderTarget: () => null, getCanvasTarget: () => canvas };
    const shadow = new NodeMaterial() as NodeMaterial & { isShadowPassMaterial?: boolean };
    shadow.isShadowPassMaterial = true;
    shadow.colorNode = TSL.vec4(0, 0, 0, 1);
    // One that moves by itself (three compares it) and one of a set (the rule here does).
    const draws = [false, true].map((still) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), shadow);
      mesh.static = still;
      scene.add(mesh);
      const observer = (shadow as unknown as { setupObserver(b: object): Observer }).setupObserver({ material: shadow, object: mesh, geometry: mesh.geometry, context: {} });
      const renderObject = { object: mesh, material: shadow, geometry: mesh.geometry, lightsNode, bundle: null, scene, context: { width: 64, height: 64 }, renderer, _geometries: { attributes: { disposeVersion: 0, has: () => true } }, getVertexBuffers: () => [], getIndex: () => null };
      return (renderId: number): number => observer.needsRefresh(renderObject, { renderer, renderId });
    });
    const pass = (renderId: number): number[] => (staticDrawsFrame(renderer), draws.map((refresh) => refresh(renderId)));
    for (let i = 1; i <= 3; i += 1) pass(i);
    lightsNode.setLights([sun, casting()]);
    // The pass's shared values once, and no draw made again.
    expect(pass(4)).toEqual([RenderObjectRefreshType.SHARED, RenderObjectRefreshType.SHARED]);
    lightsNode.setLights([]);
    expect(pass(5)).toEqual([RenderObjectRefreshType.SHARED, RenderObjectRefreshType.SHARED]);
  });

  it('clears hasNode only on plain constant-color ShadowMaterial passes and keeps FULL for cutout, displaced, or depth shadow passes', () => {
    installMotionVectors();
    installAttributeInstancing();
    const { NONE } = RenderObjectRefreshType;
    const scene = new THREE.Scene();
    const sun = new THREE.DirectionalLight();
    sun.castShadow = true;
    const lightsNode = new LightsNode().setLights([sun]);
    const canvas = {};
    const renderer = { getMRT: () => null, getRenderTarget: () => null, getOutputRenderTarget: () => null, getCanvasTarget: () => canvas };
    const context = { width: 64, height: 64 };
    const buildShadow = (mat: NodeMaterial & { isShadowPassMaterial?: boolean }) => {
      mat.isShadowPassMaterial = true;
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
      mesh.static = true;
      scene.add(mesh);
      const builder = { material: mat, object: mesh, geometry: mesh.geometry, context: {} };
      const observer = (mat as unknown as { setupObserver(b: object): Observer & { hasNode?: boolean } }).setupObserver(builder);
      const attributes = { disposeVersion: 0, has: () => true };
      const renderObject = { object: mesh, material: mat, geometry: mesh.geometry, lightsNode, bundle: null, scene, context, renderer, _geometries: { attributes }, getVertexBuffers: () => [], getIndex: () => null };
      return { observer, renderObject };
    };

    const plainMat = new NodeMaterial();
    plainMat.colorNode = TSL.vec4(0, 0, 0, 1);
    const plain = buildShadow(plainMat);
    expect(plain.observer.hasNode).toBe(false);
    staticDrawsFrame(renderer);
    // First call returns FULL before recording renderId; next call records renderId (SHARED); subsequent calls return NONE.
    expect(plain.observer.needsRefresh(plain.renderObject, { renderer, renderId: 1 })).toBe(FULL);
    staticDrawsFrame(renderer);
    expect(plain.observer.needsRefresh(plain.renderObject, { renderer, renderId: 1 })).toBe(RenderObjectRefreshType.SHARED);
    expect(plain.observer.needsRefresh(plain.renderObject, { renderer, renderId: 1 })).toBe(NONE);
    expect(plain.observer.needsRefresh(plain.renderObject, { renderer, renderId: 2 })).toBe(RenderObjectRefreshType.SHARED);
    expect(plain.observer.needsRefresh(plain.renderObject, { renderer, renderId: 2 })).toBe(NONE);

    const displacedMat = new NodeMaterial();
    displacedMat.colorNode = TSL.vec4(0, 0, 0, 1);
    displacedMat.positionNode = TSL.positionLocal;
    const displaced = buildShadow(displacedMat);
    expect(displaced.observer.hasNode).toBe(true);
    staticDrawsFrame(renderer);
    expect(displaced.observer.needsRefresh(displaced.renderObject, { renderer, renderId: 3 })).toBe(FULL);
    staticDrawsFrame(renderer);
    expect(displaced.observer.needsRefresh(displaced.renderObject, { renderer, renderId: 4 })).toBe(FULL);

    const depthMat = new NodeMaterial();
    depthMat.colorNode = TSL.vec4(0, 0, 0, 1);
    depthMat.depthNode = TSL.float(0.5);
    const depth = buildShadow(depthMat);
    expect(depth.observer.hasNode).toBe(true);
    staticDrawsFrame(renderer);
    expect(depth.observer.needsRefresh(depth.renderObject, { renderer, renderId: 5 })).toBe(FULL);
    staticDrawsFrame(renderer);
    expect(depth.observer.needsRefresh(depth.renderObject, { renderer, renderId: 6 })).toBe(FULL);

    const cutoutMat = new NodeMaterial();
    cutoutMat.colorNode = TSL.vec4(TSL.vec3(0), TSL.float(1));
    const cutout = buildShadow(cutoutMat);
    expect(cutout.observer.hasNode).toBe(true);
    staticDrawsFrame(renderer);
    expect(cutout.observer.needsRefresh(cutout.renderObject, { renderer, renderId: 7 })).toBe(FULL);
    staticDrawsFrame(renderer);
    expect(cutout.observer.needsRefresh(cutout.renderObject, { renderer, renderId: 8 })).toBe(FULL);
  });

  it('keeps frame polling isolated per renderer so an unticked renderer polls by renderId', () => {
    const mat = new MeshStandardNodeMaterial();
    const s = stage(mat);
    const otherCanvas = {};
    const otherRenderer = { getMRT: () => null, getRenderTarget: () => null, getOutputRenderTarget: () => null, getCanvasTarget: () => otherCanvas };
    const ro = { ...s.draws[0]!.renderObject, renderer: otherRenderer };
    const obs = s.draws[0]!.observer;
    // Tick the stage's own renderer, never `otherRenderer`.
    s.passes(2);
    expect(obs.needsRefresh(ro, { renderer: otherRenderer, renderId: 10 })).toBe(FULL);
    expect(obs.needsRefresh(ro, { renderer: otherRenderer, renderId: 11 })).toBe(RenderObjectRefreshType.SHARED);
    ro.geometry.getAttribute('position').needsUpdate = true;
    expect(obs.needsRefresh(ro, { renderer: otherRenderer, renderId: 12 })).toBe(FULL);
  });

  it('keeps VoxelSurface static chunks at NONE on camera moves and no-op updates, refreshing once on real edits and scoping reliefFocus to relief meshes', () => {
    installMotionVectors();
    const { SHARED, NONE } = RenderObjectRefreshType;
    const surface = createVoxelSurface(
      { cellMetres: 0.5, side: 34, border: 1, materialBits: 12, wetnessMax: 7, readDepthCells: 0.1 },
      { look: () => ({ colour: 0x808080, pattern: 0 }), blendMetres: 0.25, relief: true },
    );
    const scene = new THREE.Scene();
    const sun = new THREE.DirectionalLight();
    sun.castShadow = true;
    const lightsNode = new LightsNode().setLights([sun]);
    const canvas = {};
    const renderer = { getMRT: () => null, getRenderTarget: () => null, getOutputRenderTarget: () => null, getCanvasTarget: () => canvas };
    const context = { width: 64, height: 64 };
    const attributes = { disposeVersion: 0, has: () => true };

    const plainGeo = new THREE.BoxGeometry(1, 1, 1);
    const plainMesh = new THREE.Mesh(plainGeo, surface.material);
    plainMesh.static = true;
    plainMesh.userData[VOXEL_SURFACE_KEY] = surface.objectValues();
    scene.add(plainMesh);

    const siblingMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), surface.material);
    siblingMesh.static = true;
    siblingMesh.userData[VOXEL_SURFACE_KEY] = surface.objectValues();
    scene.add(siblingMesh);

    const reliefGeo = new THREE.BoxGeometry(1, 1, 1);
    reliefGeo.setAttribute(VOXEL_CREASE_ATTRIBUTE, new THREE.BufferAttribute(new Float32Array(reliefGeo.getAttribute('position').count), 1));
    const reliefMesh = new THREE.Mesh(reliefGeo, surface.material);
    reliefMesh.static = true;
    reliefMesh.userData[VOXEL_SURFACE_KEY] = surface.objectValues();
    scene.add(reliefMesh);
    scene.updateMatrixWorld(true);

    const builder = { material: surface.material, object: plainMesh, geometry: plainGeo, context: { modelViewMatrix: cameraRelativeModelView } };
    const observer = (surface.material as unknown as { setupObserver(b: object): Observer & { hasNode?: boolean } }).setupObserver(builder);
    expect(observer.hasNode).toBe(false);

    const roOf = (mesh: THREE.Mesh) => ({
      object: mesh,
      material: surface.material,
      geometry: mesh.geometry,
      lightsNode,
      bundle: null,
      scene,
      context,
      renderer,
      _geometries: { attributes },
      getVertexBuffers: () => [],
      getIndex: () => null,
    });
    const draws = [roOf(plainMesh), roOf(siblingMesh), roOf(reliefMesh)];
    let renderId = 0;
    const pass = (): number[] => {
      staticDrawsFrame(renderer);
      renderId += 1;
      return draws.map((ro) => observer.needsRefresh(ro, { renderer, renderId }));
    };

    // First draw initializes all three meshes; steady frames give SHARED on first draw of renderId, NONE on siblings.
    expect(pass()).toEqual([FULL, FULL, FULL]);
    expect(pass()).toEqual([SHARED, NONE, NONE]);
    expect(pass()).toEqual([SHARED, NONE, NONE]);

    // No-op setCoverReach / setBlendMetres / setRelief trigger no FULL refreshes.
    surface.setBlendMetres(0.25);
    surface.setCoverReach(1e9);
    surface.setRelief({ n: 4 });
    expect(pass()).toEqual([SHARED, NONE, NONE]);

    // Slot edit refreshes only the edited chunk.
    (siblingMesh.userData[VOXEL_SURFACE_KEY] as { slot: THREE.Vector4 }).slot.set(1, 2, 3, -1);
    expect(pass()).toEqual([SHARED, FULL, NONE]);
    expect(pass()).toEqual([SHARED, NONE, NONE]);

    // DECAL_LAYERS_KEY change refreshes only that chunk.
    plainMesh.userData[DECAL_LAYERS_KEY] = 2;
    expect(pass()).toEqual([FULL, NONE, NONE]);
    expect(pass()).toEqual([SHARED, NONE, NONE]);

    // Matrix rebase refreshes only the moved chunk.
    plainMesh.position.x += 16;
    scene.updateMatrixWorld(true);
    expect(pass()).toEqual([FULL, NONE, NONE]);
    expect(pass()).toEqual([SHARED, NONE, NONE]);

    // Relief focus move refreshes only meshes carrying VOXEL_CREASE_ATTRIBUTE.
    surface.setRelief({ focus: new THREE.Vector3(10, 0, 0) });
    expect(pass()).toEqual([SHARED, NONE, FULL]);
    expect(pass()).toEqual([SHARED, NONE, NONE]);

    // Several players, a ring round each: a picture's draw reads the one its camera is nearest to, another when that changes.
    const pictures = [10, 200].map((x) => {
      const camera = new THREE.PerspectiveCamera();
      camera.position.x = x;
      camera.updateMatrixWorld();
      return { ...roOf(reliefMesh), camera };
    });
    const each = (): number[] => {
      staticDrawsFrame(renderer);
      return pictures.map((ro) => observer.needsRefresh(ro, { renderer, renderId: ++renderId }));
    };
    surface.setRelief({ focus: [new THREE.Vector3(12, 0, 0), new THREE.Vector3(204, 0, 0)] });
    each();
    expect(each()).toEqual([SHARED, SHARED]);
    pictures[1]!.camera.position.x = 120;
    pictures[1]!.camera.updateMatrixWorld();
    expect(each()).toEqual([SHARED, SHARED]);
    pictures[1]!.camera.position.x = 40;
    pictures[1]!.camera.updateMatrixWorld();
    expect(each()).toEqual([SHARED, FULL]);
    expect(each()).toEqual([SHARED, SHARED]);
    surface.setRelief({ focus: new THREE.Vector3(10, 0, 0) });
    pass();

    // Table upload (setLooks), grids.onTexture, setBlendMetres, and setCoverReach refresh all chunks once.
    surface.setLooks(() => ({ colour: 0x404040, pattern: 1 }));
    expect(pass()).toEqual([FULL, FULL, FULL]);
    expect(pass()).toEqual([SHARED, NONE, NONE]);

    surface.grids.onTexture?.(surface.grids.texture);
    expect(pass()).toEqual([FULL, FULL, FULL]);
    expect(pass()).toEqual([SHARED, NONE, NONE]);

    surface.setBlendMetres(0.4);
    expect(pass()).toEqual([FULL, FULL, FULL]);
    expect(pass()).toEqual([SHARED, NONE, NONE]);

    surface.setCoverReach(80);
    expect(pass()).toEqual([FULL, FULL, FULL]);
    expect(pass()).toEqual([SHARED, NONE, NONE]);

    surface.dispose();
  });

  it('tracks VoxelPieceTint end/table changes and refuses FIXED_NODES_KEY hasNode clearing with unsupported builder context hooks', () => {
    installMotionVectors();
    const { SHARED, NONE } = RenderObjectRefreshType;
    let tableVer = 1;
    const tint = new VoxelPieceTint(() => TSL.vec3(1, 1, 1), () => tableVer);
    const base = new MeshStandardNodeMaterial();
    const mat = tint.of(base);
    expect(mat).not.toBe(base);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
    mesh.static = true;
    const scene = new THREE.Scene();
    scene.add(mesh);
    scene.updateMatrixWorld(true);
    const lightsNode = new LightsNode();
    const canvas = {};
    const renderer = { getMRT: () => null, getRenderTarget: () => null, getOutputRenderTarget: () => null, getCanvasTarget: () => canvas };
    const context = { width: 64, height: 64 };
    const attributes = { disposeVersion: 0, has: () => true };
    const ro = { object: mesh, material: mat, geometry: mesh.geometry, lightsNode, bundle: null, scene, context, renderer, _geometries: { attributes }, getVertexBuffers: () => [], getIndex: () => null };
    const obs = (mat as unknown as { setupObserver(b: object): Observer & { hasNode?: boolean } }).setupObserver({ material: mat, object: mesh, geometry: mesh.geometry, context: { modelViewMatrix: cameraRelativeModelView } });
    expect(obs.hasNode).toBe(false);

    staticDrawsFrame(renderer);
    expect(obs.needsRefresh(ro, { renderer, renderId: 1 })).toBe(FULL);
    staticDrawsFrame(renderer);
    tint.setEnd(1e9, 0);
    expect(obs.needsRefresh(ro, { renderer, renderId: 2 })).toBe(SHARED);
    expect(obs.needsRefresh(ro, { renderer, renderId: 2 })).toBe(NONE);
    tint.setEnd(120, 0.25);
    staticDrawsFrame(renderer);
    expect(obs.needsRefresh(ro, { renderer, renderId: 3 })).toBe(FULL);
    staticDrawsFrame(renderer);
    tint.setEnd(120, 0.25);
    expect(obs.needsRefresh(ro, { renderer, renderId: 4 })).toBe(SHARED);
    tableVer = 2;
    staticDrawsFrame(renderer);
    expect(obs.needsRefresh(ro, { renderer, renderId: 5 })).toBe(FULL);
    tint.dispose();

    // Unsupported context hooks must keep observer.hasNode = true even when FIXED_NODES_KEY is set.
    const tracker = { changed: () => false };
    const custom = cameraRelative(new MeshStandardNodeMaterial());
    markFixedNodes(custom, tracker);
    const badContexts: Array<Record<string, unknown>> = [
      { modelViewMatrix: TSL.uniform(new THREE.Matrix4()) },
      { modelNormalViewMatrix: TSL.uniform(new THREE.Matrix3()) },
      { getAO: () => TSL.float(1) },
      { getShadow: () => TSL.float(1) },
      { getGI: () => TSL.vec3(0) },
    ];
    for (const ctx of badContexts) {
      const badObs = (custom as unknown as { setupObserver(b: object): Observer & { hasNode?: boolean } }).setupObserver({ material: custom, object: mesh, geometry: mesh.geometry, context: ctx });
      expect(badObs.hasNode).toBe(true);
    }
    const okObs = (custom as unknown as { setupObserver(b: object): Observer & { hasNode?: boolean } }).setupObserver({ material: custom, object: mesh, geometry: mesh.geometry, context: { modelViewMatrix: cameraRelativeModelView } });
    expect(okObs.hasNode).toBe(false);
  });

  it('tracks FIXED_NODES_KEY on non-static meshes and opts NO_FIXED_NODES_KEY / decalVariant out of hasNode clearing', () => {
    installMotionVectors();
    const { SHARED, NONE } = RenderObjectRefreshType;
    const layout = { cellMetres: 0.5, side: 34, border: 1, materialBits: 12, wetnessMax: 7, readDepthCells: 0.1 };
    const surface = createVoxelSurface(layout, {
      blendMetres: 0.25,
      look: () => ({ colour: 0x808080, pattern: 0 }),
    });
    const scene = new THREE.Scene();
    const lightsNode = new LightsNode();
    const canvas = {};
    const mrt = { has: (name: string) => name === MOTION_TARGET };
    const renderer = {
      getMRT: () => null,
      getRenderTarget: () => null,
      getOutputRenderTarget: () => null,
      getCanvasTarget: () => canvas,
    };
    const context = { width: 64, height: 64 };
    const attributes = { disposeVersion: 0, has: () => true };

    const warmMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), surface.material);
    warmMesh.name = 'voxel warm colour';
    warmMesh.static = false;
    warmMesh.userData[VOXEL_SURFACE_KEY] = surface.objectValues();
    scene.add(warmMesh);
    scene.updateMatrixWorld(true);

    const builder = { material: surface.material, object: warmMesh, geometry: warmMesh.geometry, context: { modelViewMatrix: cameraRelativeModelView } };
    const observer = (surface.material as unknown as { setupObserver(b: object): Observer & { hasNode?: boolean } }).setupObserver(builder);
    expect(observer.hasNode).toBe(false);

    const ro = {
      object: warmMesh,
      material: surface.material,
      geometry: warmMesh.geometry,
      lightsNode,
      bundle: null,
      scene,
      context,
      renderer,
      _geometries: { attributes },
      getVertexBuffers: () => [],
      getIndex: () => null,
    };
    let renderId = 0;
    const pass = (): number => {
      staticDrawsFrame(renderer);
      renderId += 1;
      return observer.needsRefresh(ro, { renderer, renderId });
    };

    // First draw initializes; steady frames settle.
    expect(pass()).toBe(FULL);
    expect(pass()).toBe(SHARED);
    expect(observer.needsRefresh(ro, { renderer, renderId })).toBe(NONE);

    // Grid texture swap must refresh the non-static warm mesh once, then settle.
    surface.grids.onTexture?.(surface.grids.texture);
    expect(pass()).toBe(FULL);
    expect(pass()).toBe(SHARED);

    // Material pool texture swap must refresh the non-static warm mesh once, then settle.
    const arr = new THREE.DataArrayTexture(new Uint8Array(4 * 4 * 4), 4, 4, 1);
    surface.setTextures({ quarter: arr }, () => null);
    expect(pass()).toBe(FULL);
    expect(pass()).toBe(SHARED);
    arr.dispose();

    // Under a motion target, a tracked change on a non-static FIXED_NODES_KEY draw returns FULL and owes one follow-up FULL.
    const motionRenderer = { getMRT: () => mrt };
    let v = 1;
    const mat = cameraRelative(new MeshStandardNodeMaterial());
    markFixedNodes(mat, {
      changed(_obj, state) {
        if (state.length === 1 && state[0] === v) return false;
        state[0] = v;
        state.length = 1;
        return true;
      },
    });
    const dynMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
    dynMesh.static = false;
    dynMesh.updateMatrixWorld(true);
    const dynRo = { object: dynMesh, camera: new THREE.PerspectiveCamera(), material: mat, geometry: dynMesh.geometry, lightsNode, bundle: null, scene, context, renderer: motionRenderer };
    const wrapped = refreshStaticDraw(() => NONE);
    expect(wrapped(dynRo, { renderer: motionRenderer, renderId: 1 })).toBe(NONE);
    v = 2;
    expect(wrapped(dynRo, { renderer: motionRenderer, renderId: 2 })).toBe(FULL);
    expect(wrapped(dynRo, { renderer: motionRenderer, renderId: 3 })).toBe(FULL);
    expect(wrapped(dynRo, { renderer: motionRenderer, renderId: 4 })).toBe(NONE);
    // Flipping static false -> true preserves fixedState and reports a change immediately.
    v = 3;
    dynMesh.static = true;
    expect(wrapped(dynRo, { renderer: motionRenderer, renderId: 5 })).toBe(FULL);
    expect(wrapped(dynRo, { renderer: motionRenderer, renderId: 6 })).toBe(FULL);
    expect(wrapped(dynRo, { renderer: motionRenderer, renderId: 7 })).toBe(NONE);
    // Flipping static true -> false preserves fixedState and reports a change immediately.
    v = 4;
    dynMesh.static = false;
    expect(wrapped(dynRo, { renderer: motionRenderer, renderId: 8 })).toBe(FULL);
    expect(wrapped(dynRo, { renderer: motionRenderer, renderId: 9 })).toBe(FULL);
    expect(wrapped(dynRo, { renderer: motionRenderer, renderId: 10 })).toBe(NONE);

    const decals = new ProjectedDecals();
    const variant = decalVariant(surface.material, decals);
    expect((variant as unknown as Record<string, unknown>)[NO_FIXED_NODES_KEY]).toBe(true);
    const variantObs = (variant as unknown as { setupObserver(b: object): Observer & { hasNode?: boolean } }).setupObserver({
      material: variant,
      object: warmMesh,
      geometry: warmMesh.geometry,
      context: { modelViewMatrix: cameraRelativeModelView },
    });
    expect(variantObs.hasNode).toBe(true);
    decals.dispose();
    surface.dispose();
  });
});
