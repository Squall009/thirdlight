/**
 * Instance sets' draws are three-static, and the `static-draws` refresh rule answers for what three then stops
 * comparing. Real copy sets (`copies-gpu.ts`), their draws asked by the observer three's real r187 `NodeMaterial` makes
 * for their build (the engine's rules installed through `setupObserver`), drawn as three's renderer hands a render
 * object to it. Counts of full refreshes, never time.
 */
import * as THREE from 'three';
import { LightsNode, MeshStandardNodeMaterial, NodeMaterialObserver, RenderObjectRefreshType } from 'three/webgpu';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';
import { INSTANCE_FLOATS } from '@thirdlight/project-model';

import { buildGpuCopySet, type GpuCopySetOptions } from './copies-gpu';
import { installMotionVectors, MOTION_TARGET } from './motion-vectors';
import { staticDrawsFrame } from './static-draws';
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
      staticDrawsFrame();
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
});
