/**
 * The scene pass's normals behind what is seen through: a puff of smoke overwrote them over the whole square it is
 * drawn on, and ambient occlusion shaded the wall behind it as if it faced the camera there. Read from the programs
 * three writes for the pass's outputs, and from the blend its pipelines are made with.
 */
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial, NoBlending, MaterialBlending, type NodeMaterial } from 'three/webgpu';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { blendedMaterials, blendOver } from './blend-fixture';
import { applyBlend } from './effects-draw';
import { decalDrawOf, installDecalDraw } from './mesh-decals';
import { keepValueOf } from './motion-vectors';
import { keepsNormal } from './scene-normal';
import { sceneOutputs, type SceneOutputsLayout } from './scene-outputs';
import { fragmentWgslOf, wgslRenderer } from './test-wgsl';

const LAYOUTS: readonly SceneOutputsLayout[] = (['view', 'reflections', 'reflections-packed'] as const).flatMap((normal) => [true, false].map((motion) => ({ normal, motion })));

/** What a draw of a material writes to the normals under `layout`, and whether its pipeline blends them. */
function drawnUnder(layout: SceneOutputsLayout) {
  const renderer = wgslRenderer();
  const blends: unknown[] = [];
  type Backend = { createRenderPipeline(ro: { material: THREE.Material }, promises: null): void };
  const { backend } = renderer as unknown as { backend: Backend };
  let outputs: { getBlendMode(name: string): { blending: number } } | null = null;
  // As three's own step asks for it: once a target, while it makes the draw's pipeline.
  backend.createRenderPipeline = () => void blends.push(outputs!.getBlendMode('normal').blending);
  outputs = sceneOutputs(renderer, layout)!.mrt;
  const names = ['output', 'normal', ...(layout.motion ? ['velocity'] : [])];
  const target = new THREE.RenderTarget(1, 1, { count: names.length, type: THREE.HalfFloatType });
  names.forEach((name, i) => void (target.textures[i]!.name = name));
  renderer.setRenderTarget(target);
  renderer.setMRT(outputs as never);
  return (material: NodeMaterial) => {
    const fragment = fragmentWgslOf(renderer, new THREE.Scene(), new THREE.Mesh(new THREE.PlaneGeometry(), material));
    backend.createRenderPipeline({ material }, null);
    const written = /utput\.(?:m1|normal) = ([^;]*);/.exec(fragment)?.[1];
    expect(written, fragment.slice(-900)).toBeDefined();
    // (A constant has a name of its own there.)
    return { written: new RegExp(`${written!}\\b[^=;]*= ([^;]*);`).exec(fragment)?.[1] ?? written!, blend: blends.pop() };
  };
}

const KEPT = /^vec4<f32>\( ([01])\.0(?:, \1\.0, \1\.0, \1\.0)? \)$/;

describe('the normals behind a blended draw', () => {
  it('stay as they are under every blend the engine draws with', () => {
    const behind = [0.12, -0.45, 0.88, 0.3];
    for (const [name, m] of blendedMaterials()) {
      m.depthWrite = false;
      const k = keepValueOf(m);
      expect(keepsNormal(m), name).toBe(decalDrawOf(m) === null);
      blendOver(m, [k, k, k, k], behind).forEach((v, i) => expect(v, `${name} channel ${i}`).toBeCloseTo(behind[i]!, 9));
    }
  });

  it('are kept by its program and its pipeline alike, in every layout of the outputs', () => {
    for (const layout of LAYOUTS) {
      const draw = drawnUnder(layout);
      for (const blend of ['alpha', 'additive', 'premultiplied', 'multiply']) {
        for (const m of [new MeshBasicNodeMaterial(), new MeshStandardNodeMaterial()]) {
          applyBlend(m, blend);
          const { written, blend: of } = draw(m);
          expect(written, `${JSON.stringify(layout)} ${blend}`).toMatch(KEPT);
          expect(of).toBe(MaterialBlending);
        }
      }
    }
  });

  it('are written over by opaque draws, decals and what writes its own depth', () => {
    const decal = new MeshStandardNodeMaterial();
    installDecalDraw(decal, { blend: 'blend', sortOrder: 0 });
    const water = new MeshStandardNodeMaterial();
    water.transparent = water.depthWrite = true;
    for (const layout of LAYOUTS) {
      const draw = drawnUnder(layout);
      for (const m of [new MeshStandardNodeMaterial(), decal, water]) {
        const { written, blend } = draw(m);
        expect(written).not.toMatch(KEPT);
        expect(blend).toBe(NoBlending);
      }
    }
  });
});
