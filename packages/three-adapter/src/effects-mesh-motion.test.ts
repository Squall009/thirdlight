/**
 * Mesh particles that face the way they go, beat their wings or swim (no
 * GPU): the beat the draw reads, what is measured of the model, which of its
 * meshes are drawn, and the programs their looks are written into.
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { EffectInstance, type CompiledNode } from '@thirdlight/effects';

import { CpuParticleSource, createOutputRenderer, LightPool, type DrawContext, type OutputRenderer } from './effects-draw';
import { BEAT_ROUND, countBeats, measureBody } from './effects-mesh-motion';
import { EffectDrawValues, EffectShapes } from './effects-share';
import { programRenderer } from './test-programs';

const EFFECT = {
  effectId: 'e',
  name: 'e',
  duration: 1,
  loop: true,
  seed: 1,
  bounds: { center: [0, 0, 0], size: [10, 10, 10] },
  systems: [{ systemId: 's', name: 'S', maxParticles: 8, space: 'world', graph: { nodes: ['spawn', 'initialize', 'update', 'output'].map((c) => ({ id: c, type: c, position: [0, 0] })), edges: [] } }],
} as unknown as ConstructorParameters<typeof EffectInstance>[0];

/** A wing's width across and half as long, with a colour a vertex, as a kit's model is. */
function part(name: string, width: number): THREE.Mesh {
  const geometry = new THREE.BoxGeometry(width, 0.1, width / 2);
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(geometry.getAttribute('position').count * 3).fill(1), 3));
  return Object.assign(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true })), { name });
}

const FIELDS = { model: 'bird', orient: 'velocity', motion: 'flap', beats: 4, amount: 1, glide: 0, blend: 'opaque', shading: 'lit' };

async function drawnOf(root: THREE.Object3D, fields: Record<string, unknown> = {}, shapes = new EffectShapes()): Promise<{ r: OutputRenderer; meshes: THREE.Mesh[] }> {
  const ctx: DrawContext = { webgpu: true, loadTexture: async () => null, loadModel: async () => root, projectMaterial: () => null, lights: new LightPool(new THREE.Scene()), shapes };
  const sys = new EffectInstance(EFFECT, {}).systems[0]!;
  const r = createOutputRenderer({ id: 'o', type: 'output.mesh', fields: { ...FIELDS, ...fields }, inputs: {} } as unknown as CompiledNode, new CpuParticleSource(sys), sys, ctx)!;
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
  return { r, meshes: r.object!.children as THREE.Mesh[] };
}

describe('the beat a moving mesh is drawn with', () => {
  it('counts beats by the seconds stepped and starts its round over with no jump', () => {
    const v = new EffectDrawValues();
    const o = { beats: 4, amount: 1, glide: 0.25, seconds: 1 / 30 };
    let total = 0;
    let last = -1;
    for (let k = 1; k <= 30 * 11; k += 1) {
      total = countBeats(v, total, o);
      // Eleven seconds: 44 beats, past two rounds of twenty.
      const beats = (k * 4) / 30;
      expect(Math.abs(Math.sin((v.beat.x - beats) * Math.PI))).toBeLessThan(1e-6);
      expect(Math.abs(Math.sin((v.beat.y - beats / BEAT_ROUND) * Math.PI))).toBeLessThan(1e-6);
      expect(v.beatBefore.x).toBe(Math.max(0, last));
      last = v.beat.x;
    }
    expect(total).toBeLessThan(BEAT_ROUND);
    expect([v.beat.z, v.beat.w]).toEqual([1, 0.25]);
  });

  it('paused, a mesh is where it was a frame back (it leaves no motion behind)', () => {
    const v = new EffectDrawValues();
    let total = countBeats(v, 0, { beats: 3, amount: 1, glide: 0, seconds: 0.1 });
    total = countBeats(v, total, { beats: 3, amount: 1, glide: 0, seconds: 0 });
    expect(v.beatBefore.toArray()).toEqual(v.beat.toArray());
    expect(total).toBeCloseTo(0.3, 12);
  });

  it('measures half the width and where the nose and tail are; a model with nothing to draw leaves a body of one', () => {
    const out = new THREE.Vector3(1, 1, -1);
    measureBody([], out);
    expect(out.toArray()).toEqual([1, 1, -1]);
    measureBody([new THREE.Box3(new THREE.Vector3(-0.4, 0, -0.3), new THREE.Vector3(0.5, 0.1, 0.1)), new THREE.Box3(new THREE.Vector3(-0.1, 0, 0), new THREE.Vector3(0.1, 0.1, 0.25))], out);
    expect(out.toArray()).toEqual([0.5, 0.25, -0.3]);
  });
});

describe('mesh particles of a model asset', () => {
  it('draw its nearest level, and neither the farther ones nor its collision mesh', async () => {
    const root = new THREE.Group().add(part('bird_LOD0', 1), part('bird_LOD1', 1), part('bird_COL', 3));
    const { meshes } = await drawnOf(root);
    expect(meshes).toHaveLength(1);
    // The wing beat goes by what is drawn: the collision mesh would have made the body three times as wide.
    meshes[0]!.geometry.computeBoundingBox();
    expect(meshes[0]!.geometry.boundingBox!.max.x).toBeCloseTo(0.5, 6);
  });

  it('share one program a look, whatever model wears it; another way to stand or move is another', async () => {
    const programOf = await programRenderer();
    const shapes = new EffectShapes();
    const stateOf = async (fields: Record<string, unknown>, width = 1): Promise<object> => programOf((await drawnOf(new THREE.Group().add(part('m', width)), fields, shapes)).meshes[0]!).state;
    const bird = await stateOf({});
    expect(await stateOf({ beats: 9, amount: 0.5, glide: 1 }, 2)).toBe(bird);
    const looks = [bird, await stateOf({ motion: 'swim' }), await stateOf({ motion: 'none' }), await stateOf({ orient: 'upright' })];
    expect(new Set(looks).size).toBe(looks.length);
  });

  it('read no more vertex buffers than WebGPU has to give (8): a coloured, textured model with its particles', async () => {
    const programOf = await programRenderer();
    const { meshes } = await drawnOf(new THREE.Group().add(part('m', 1)));
    const { nodeAttributes } = programOf(meshes[0]!).state as { nodeAttributes: { name: string }[] };
    const names = nodeAttributes.map((a) => a.name);
    expect(names).toEqual(expect.arrayContaining(['position', 'normal', 'color']));
    // It may bring a texture's coordinates too.
    expect(new Set([...names, 'uv']).size).toBeLessThanOrEqual(8);
  });
});
