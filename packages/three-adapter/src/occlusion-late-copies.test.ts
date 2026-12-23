/**
 * Copies the depth pyramid admits after the first pass: drawn by the next frame's first pass (the default), so the
 * second render hands three only what draws after the pyramid; `lateCopies=same` keeps them in the frame's second
 * pass. A real two-pass frame over the culled-instance table's copy-set rows (three's walk stood in for: every visible
 * mesh through the render-object function the pass set), and the table's compute passes as WGSL.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { StorageBufferAttribute } from 'three/webgpu';

import { CULLED_COPIES_KEY } from './attribute-instancing';
import type { CopyRowsSource } from './copy-rows';
import { LodTuning } from './lod-switch';
import { OccludeeRegistry } from './occludees';
import { NOT_OCCLUDER_KEY } from './occluders';
import { InstanceOcclusion } from './occlusion-instances';
import type { LateCopies } from './occlusion-instances-rule';
import { TwoPassFrame } from './occlusion-passes';
import { computeWgsl, wgslRenderer } from './test-wgsl';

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

/** A two-pass frame over 25 copy sets (50 both-pass rows), one transparent draw, one draw that is no occluder, and a shadowed light. */
function scene(mode: LateCopies) {
  const renderer = wgslRenderer();
  // No device: the table's dispatches are only recorded (their WGSL is read below).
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
  for (const src of sources) expect(occ.adoptCopies(src)).toBe(true);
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
  expect(registry.get(cutout)?.role).toBe('none');
  const camera = new THREE.PerspectiveCamera();
  camera.updateMatrixWorld(true);
  const rows = sources.flatMap((src) => src.meshes.map((m) => m.mesh));
  return { renderer, occ, frame, s, camera, rows, glass, cutout };
}

/**
 * Three's render: every visible mesh through the render-object function the pass set; three's own render-object call
 * is counted by pass, and the first one of a render also draws the light's shadow map (a nested render: its walk
 * counts the casters visible then).
 */
function threeStandIn(renderer: unknown, frame: TwoPassFrame) {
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

describe('late copies', () => {
  it('by default the second render is handed only what draws after the pyramid: the rows are lifted, shown again before its first draw, and its nested shadow map sees every caster', () => {
    const { renderer, occ, frame, s, camera, rows, glass, cutout } = scene('next');
    occ.update([], camera, undefined, null);
    const t = threeStandIn(renderer, frame);
    frame.draw(t.render, s, camera, { depthTexture: null } as unknown as THREE.RenderTarget);
    // The first pass: the 50 rows (the transparent draw and the cut-out are walked, not drawn).
    expect(t.handed[1]).toBe(52);
    expect(t.drawn[1]).toHaveLength(50);
    // The second: the render-object function called for the two view draws only.
    expect(t.handed[2]).toBe(2);
    expect(new Set(t.drawn[2])).toEqual(new Set([glass, cutout]));
    // The second render's shadow map (a nested render at its first draw) saw all 52 casters: the rows were shown again.
    expect(t.casters).toEqual([52, 52]);
    // And after the frame every row is shown.
    expect(rows.every((m) => m.visible)).toBe(true);
    for (const m of rows) expect(occ.bothPasses(m)).toBe(false);
    frame.dispose();
    occ.dispose();
  });

  it('with lateCopies=same the rows are handed to the second render too (drawn in both passes, as today)', () => {
    const { renderer, occ, frame, s, camera, rows } = scene('same');
    occ.update([], camera, undefined, null);
    const t = threeStandIn(renderer, frame);
    frame.draw(t.render, s, camera, { depthTexture: null } as unknown as THREE.RenderTarget);
    expect(t.drawn[1]).toHaveLength(50);
    expect(t.handed[2]).toBe(52);
    expect(t.drawn[2]).toHaveLength(52);
    for (const m of rows) expect(t.drawn[2]).toContain(m);
    expect(t.casters).toEqual([52, 52]);
    frame.dispose();
    occ.dispose();
  });

  it('builds its tests on the kept stamp: the first list leaves out only the stamp it is told, the late test keeps this frame\'s stamp and grows each sphere by the travel', () => {
    const occ = new InstanceOcclusion(wgslRenderer(), { drawing: 0, firstPass: () => true });
    const kernel = (occ as unknown as { kernel(...a: unknown[]): { node: unknown } }).kernel.bind(occ);
    const pyramid = { storage: () => new StorageBufferAttribute(new Float32Array(16), 1), generation: 0 };
    const early = computeWgsl(kernel('early', null, false, false, true).node);
    const late = computeWgsl(kernel('late', pyramid, false, false, true, false, false).node);
    // Both lists ask the same of a kept answer: non-zero and equal to the stamp the pass hides, or any under `same`.
    const hides = /!= 0u \) && \( \( \w+ == object\.(\w+) \) \|\| \( object\.\1 == 4294967295u \)/;
    expect(early).toMatch(hides);
    expect(late).toMatch(hides);
    // The late test keeps 0 (visible, or off the screen) or this frame's stamp (a uniform), no longer 1 or 0.
    expect(late).toMatch(/if \( \( \w+ \|\| \w+ \) \) \{\s*(\w+) = 0u;\s*\}\s*else\s*\{\s*\1 = object\.\w+;\s*\}\s*\w+\.value\[[^\]]+\] = \1;/);
    // The sphere's radius grows by the travel (a uniform) before its corners are taken.
    expect(late).toMatch(/\]\.w \+ object\.\w+ \)/);
    occ.dispose();
  });
});
