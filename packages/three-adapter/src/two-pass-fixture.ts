/**
 * Test-only: a two-pass frame over the culled-instance table's copy-set rows, and three's render stood in for (every
 * visible mesh through the render-object function the pass set).
 * NOT part of the public surface — imported only by .test.ts files.
 */
import * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';

import { CULLED_COPIES_KEY } from './attribute-instancing';
import type { CopyRowsSource } from './copy-rows';
import { LodTuning } from './lod-switch';
import { OccludeeRegistry } from './occludees';
import { NOT_OCCLUDER_KEY } from './occluders';
import { InstanceOcclusion } from './occlusion-instances';
import type { LateCopies } from './occlusion-instances-rule';
import { TwoPassFrame } from './occlusion-passes';
import { wgslRenderer } from './test-wgsl';

/** What builds a dispatch over `occ`'s table (occlusion-dispatches.ts), for a test to read its program. */
export function kernelsOf(occ: InstanceOcclusion): (...a: unknown[]) => { node: unknown } {
  const { dispatches } = occ as unknown as { dispatches: { kernel(...a: unknown[]): { node: unknown } } };
  return dispatches.kernel.bind(dispatches);
}

/** A set of `count` copies drawn by two meshes (one list: its first mesh compacts it, the second shares it). */
function copySet(group: THREE.Group): CopyRowsSource {
  const meshes = [0, 1].map(() => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    mesh.castShadow = true;
    group.add(mesh);
    return { mesh, group: 0, level: 0, near: false, staticAll: false };
  });
  return {
    count: 8,
    groups: [{ distances: [0], culls: false }],
    meshes,
    copiesVersion: 1,
    writeCopies: (target, at) => {
      for (let i = 0; i < 8; i += 1) target.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, i * 3, 0, -10, 1], (at + i) * 16);
      return null;
    },
    world: new THREE.Matrix4(),
    modelReach: 1,
    modelCentre: [0, 0, 0],
    density: null,
    nearReach: null,
    blockLevels: () => null,
    tuning: new LodTuning(),
    vertexReach: () => 0,
    shown: () => true,
    released: () => undefined,
  };
}

export interface TwoPassScene {
  readonly renderer: WebGPURenderer;
  readonly occ: InstanceOcclusion;
  readonly frame: TwoPassFrame;
  readonly s: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly rows: readonly THREE.Mesh[];
  readonly glass: THREE.Mesh;
  readonly cutout: THREE.Mesh;
}

/** A two-pass frame over 25 copy sets (50 both-pass rows), one transparent draw, one draw that is no occluder, and a shadowed light. */
export function twoPassScene(mode: LateCopies): TwoPassScene {
  const renderer = wgslRenderer();
  // No device: the table's dispatches run nothing.
  (renderer as unknown as { compute: () => void }).compute = () => undefined;
  const registry = new OccludeeRegistry();
  let frame: TwoPassFrame | null = null;
  const occ = new InstanceOcclusion(renderer, { get drawing() { return frame?.drawing ?? 0; }, firstPass: (o) => frame === null || !frame.secondPass(o) });
  occ.lateCopies.mode = mode;
  frame = new TwoPassFrame(renderer, registry, occ);
  const s = new THREE.Scene();
  const sets = new THREE.Group();
  s.add(sets);
  const sources = Array.from({ length: 25 }, () => copySet(sets));
  for (const src of sources) if (!occ.adoptCopies(src)) throw new Error('a copy set was not taken');
  // As the copy set does at its first draw: each mesh reads its row.
  for (const src of sources) for (const m of src.meshes) m.mesh.userData[CULLED_COPIES_KEY] = occ.copySets.rowOf(src, m.mesh);
  const glass = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.5 }));
  const cutout = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
  cutout.userData[NOT_OCCLUDER_KEY] = true;
  for (const m of [glass, cutout]) {
    m.castShadow = true;
    s.add(m);
  }
  const sun = new THREE.DirectionalLight();
  sun.castShadow = true;
  s.add(sun);
  registry.sync(s.children);
  if (registry.get(cutout)?.role !== 'none') throw new Error('the draw marked as no occluder is one');
  const camera = new THREE.PerspectiveCamera();
  camera.updateMatrixWorld(true);
  const rows = sources.flatMap((src) => src.meshes.map((m) => m.mesh));
  return { renderer, occ, frame, s, camera, rows, glass, cutout };
}

export interface ThreeStandIn {
  readonly render: (s: THREE.Object3D, c: THREE.Camera) => void;
  /** The meshes each pass was handed, those it drew, and the casters each nested shadow map saw. */
  readonly handed: Record<1 | 2, number>;
  readonly drawn: Record<1 | 2, THREE.Object3D[]>;
  readonly casters: number[];
}

/**
 * Three's render: every visible mesh through the render-object function the pass set; three's own render-object call
 * is counted by pass, and the first one of a render also draws the light's shadow map (a nested render: its walk
 * counts the casters visible then).
 */
export function threeStandIn(renderer: unknown, frame: TwoPassFrame): ThreeStandIn {
  const r = renderer as { renderObject: (...a: unknown[]) => void; getRenderObjectFunction(): ((...a: unknown[]) => void) | null };
  const handed = { 1: 0, 2: 0 } as Record<1 | 2, number>;
  const drawn = { 1: [] as THREE.Object3D[], 2: [] as THREE.Object3D[] };
  const casters: number[] = [];
  let shadowDrawn = false;
  r.renderObject = (object: unknown, scene: unknown) => {
    const pass = frame.drawing as 1 | 2;
    if (!shadowDrawn) {
      shadowDrawn = true;
      let n = 0;
      (scene as THREE.Scene).traverseVisible((o) => {
        if ((o as THREE.Mesh).isMesh === true && o.castShadow) n += 1;
      });
      casters.push(n);
    }
    drawn[pass].push(object as THREE.Object3D);
  };
  const render = (s: THREE.Object3D, c: THREE.Camera): void => {
    const fn = r.getRenderObjectFunction()!;
    const pass = frame.drawing as 1 | 2;
    shadowDrawn = pass === 1 ? shadowDrawn : false;
    s.traverseVisible((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh !== true) return;
      handed[pass] += 1;
      fn(m, s, c, m.geometry, m.material, null, null, null, null);
    });
  };
  return { render, handed, drawn, casters };
}
