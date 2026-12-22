/**
 * Graph materials over different textures draw through one program: three's own node builder writes the shaders and
 * its own frame updates the bindings; only the GPU device is absent.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { graphBankOf, enterCaster, leaveCaster } from './graph-share';
import type { MaterialGraphLike } from './material-graph';
import { createMaterialLibrary, type MaterialDefLike } from './material-library';
import { cloneMaterial } from './node-materials';
import { makeMaterialVariant } from './material-variant';
import { ProgramWarmer, meshWarmDraw } from './program-warmer';
import { fadeVariant } from './dither-fade';
import { programRenderer as renderer } from './test-programs';
import * as TSL from 'three/tsl';

const graph = (texture: string, o: { wrap?: string; tint?: number } = {}): MaterialGraphLike => ({
  nodes: [
    { id: 'out', type: 'pbr', position: [0, 0] },
    { id: 'tex', type: 'sampleTexture', position: [0, 0], data: { texture, wrap: o.wrap ?? 'repeat', colorSpace: 'srgb', filter: 'linear' } },
    { id: 'k', type: 'float', position: [0, 0], data: { value: o.tint ?? 1 } },
    { id: 'mul', type: 'multiply', position: [0, 0], data: { type: 'vec3' } },
  ],
  edges: [
    { id: 'a', from: { node: 'tex', port: 'rgb' }, to: { node: 'mul', port: 'a' } },
    { id: 'b', from: { node: 'k', port: 'value' }, to: { node: 'mul', port: 'b' } },
    { id: 'c', from: { node: 'mul', port: 'out' }, to: { node: 'out', port: 'emissive' } },
    { id: 'd', from: { node: 'tex', port: 'a' }, to: { node: 'out', port: 'opacity' } },
  ],
});
const def = (id: string, g: MaterialGraphLike, parameters?: MaterialDefLike['parameters']): MaterialDefLike => ({ materialId: id, name: id, shader: 'standard', params: {}, textures: {}, graph: g, ...(parameters !== undefined ? { parameters } : {}) });

async function library(defs: MaterialDefLike[]): Promise<{ lib: ReturnType<typeof createMaterialLibrary>; loaded: Map<string, THREE.Texture>; meshes: THREE.Mesh[] }> {
  const loaded = new Map<string, THREE.Texture>();
  const lib = createMaterialLibrary({
    loadTexture: async (id) => {
      const t = new THREE.DataTexture(new Uint8Array([1, 2, 3, 255]), 1, 1);
      t.name = id;
      loaded.set(id, t);
      return t;
    },
  });
  lib.setMaterials(defs);
  const meshes = defs.map((d) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    lib.apply(m, { '*': d.materialId });
    return m;
  });
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  return { lib, loaded, meshes };
}

describe('graph materials that share a program', () => {
  it('builds one program for one graph over different textures, each drawn with its own', async () => {
    const { meshes } = await library([def('a', graph('ta')), def('b', graph('tb')), def('c', graph('tc'))]);
    const draw = await renderer();
    const drawn = meshes.map((m) => draw(m));
    expect(new Set(drawn.map((d) => d.state)).size).toBe(1);
    expect(drawn.map((d) => d.textures)).toEqual([['ta'], ['tb'], ['tc']]);
    // Drawn again in another order: nothing of the last material stays in the shared nodes.
    expect([meshes[2]!, meshes[0]!, meshes[1]!].map((m) => draw(m).textures)).toEqual([['tc'], ['ta'], ['tb']]);
  });

  it('keeps the program built before a texture arrived: until then its absent value is one texel of the kind it will have', async () => {
    let arrive: (t: THREE.Texture) => void = () => undefined;
    const lib = createMaterialLibrary({ loadTexture: () => new Promise((r) => (arrive = r)) });
    const g = graph('late');
    const late: MaterialGraphLike = {
      nodes: [...g.nodes.map((n) => (n.id === 'tex' ? { ...n, data: { ...n.data, absent: 'orm' } } : n)), { id: 'nm', type: 'normalMap', position: [0, 0], data: { texture: 'late' } }],
      edges: [...g.edges, { id: 'n', from: { node: 'nm', port: 'normal' }, to: { node: 'out', port: 'normal' } }],
    };
    lib.setMaterials([def('a', late)]);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    lib.apply(mesh, { '*': 'a' });
    const draw = await renderer();
    const before = draw(mesh);
    const table = (mesh.material as unknown as { _tlGraphTextures: { textures: THREE.DataTexture[] } })._tlGraphTextures;
    const blanks = [...table.textures];
    // 0.8 in the shader is 231 in a texture the sampler decodes from sRGB; the normal map is read as it is.
    expect(blanks.map((t) => [...(t.image.data as Uint8Array)]).sort((a, b) => b[0]! - a[0]!)).toEqual([[255, 231, 0, 0], [128, 128, 255, 255]]);
    let letGo = 0;
    for (const t of blanks) t.addEventListener('dispose', () => void (letGo += 1));
    const real = new THREE.DataTexture(new Uint8Array(16).fill(9), 2, 2);
    real.name = 'late';
    real.magFilter = THREE.LinearFilter;
    real.minFilter = THREE.LinearMipmapLinearFilter;
    expect(lib.texturesArriving!(mesh)).toBe(true);
    arrive(real);
    await new Promise((r) => setTimeout(r, 0));
    const after = draw(mesh);
    expect(lib.texturesArriving!(mesh)).toBe(false);
    expect(after.state).toBe(before.state);
    // Nothing lights the test's draw, so it binds the colour read alone.
    expect(after.textures).toEqual(['late']);
    expect(letGo).toBe(2);
    lib.dispose();
  });

  it('keeps apart what the shader is written from', async () => {
    const { meshes } = await library([def('a', graph('ta')), def('b', graph('tb', { wrap: 'clamp' })), def('c', graph('tc', { tint: 0.5 }))]);
    expect(new Set(meshes.map((m) => graphBankOf(m.material as THREE.Material))).size).toBe(3);
  });

  it('tells one texture read twice from two textures', async () => {
    const two = (x: string, y: string): MaterialGraphLike => {
      const g = graph(x);
      return { nodes: [...g.nodes, { id: 'n', type: 'sampleTexture', position: [0, 0], data: { texture: y, colorSpace: 'srgb', wrap: 'repeat', filter: 'linear' } }], edges: [...g.edges, { id: 'e', from: { node: 'n', port: 'r' }, to: { node: 'out', port: 'alphaClip' } }] };
    };
    const { meshes } = await library([def('a', two('ta', 'ta')), def('b', two('tb', 'tc')), def('c', two('td', 'te'))]);
    const [a, b, c] = meshes.map((m) => graphBankOf(m.material as THREE.Material));
    expect(a).not.toBe(b);
    expect(b).toBe(c);
    const draw = await renderer();
    expect(meshes.map((m) => [...draw(m).textures].sort())).toEqual([expect.arrayContaining(['ta']), ['tb', 'tc'], ['td', 'te']]);
  });

  it('a clone, a fade variant and a program variant draw their own material\'s texture, and copy no texture as JSON', async () => {
    const { meshes } = await library([def('a', graph('ta')), def('b', graph('tb'))]);
    const draw = await renderer();
    const [a, b] = meshes as [THREE.Mesh, THREE.Mesh];
    const src = b.material as THREE.Material;
    for (const m of [cloneMaterial(src), cloneMaterial(cloneMaterial(src)), makeMaterialVariant(src, { _tlTest: true }, '|t'), fadeVariant(src, TSL.bool(true), 'fade')!]) {
      draw(a);
      const other = new THREE.Mesh(b.geometry, m);
      expect(draw(other).textures).toEqual(['tb']);
      expect((m.userData['sampledTextures'] as THREE.Texture[])[0]).toBe((src.userData['sampledTextures'] as THREE.Texture[])[0]);
    }
  });

  it('a pass drawing with a material of its own reads the caster\'s texture', async () => {
    const { meshes } = await library([def('a', graph('ta')), def('b', graph('tb'))]);
    const [a, b] = meshes.map((m) => m.material as THREE.MeshStandardMaterial & { emissiveNode: unknown }) as [THREE.MeshStandardMaterial & { emissiveNode: unknown }, THREE.MeshStandardMaterial & { emissiveNode: unknown }];
    const pass = new (await import('three/webgpu')).NodeMaterial();
    (pass as unknown as { colorNode: unknown }).colorNode = a.emissiveNode;
    const draw = await renderer();
    expect(draw(meshes[1]!, pass).textures).toEqual(['tb']);
    // Two graph materials of one bank on one mesh: the caster entered decides.
    const both = new THREE.Mesh(meshes[0]!.geometry, [a, b]);
    const before = enterCaster(b);
    expect(draw(both, pass).textures).toEqual(['tb']);
    leaveCaster(before);
  });

  it('an object\'s parameter override reaches the shared uniform under its own material\'s key', async () => {
    const g = (t: string): MaterialGraphLike => {
      const x = graph(t);
      return { nodes: x.nodes.map((n) => (n.id === 'k' ? { id: 'k', type: 'parameter', position: [0, 0], data: { key: 'gain' } } : n)), edges: x.edges };
    };
    const p = [{ key: 'gain', type: 'float', default: 1 }] as unknown as MaterialDefLike['parameters'];
    const { lib, meshes } = await library([def('a', g('ta'), p), def('b', g('tb'), p)]);
    expect(graphBankOf(meshes[0]!.material as THREE.Material)).toBe(graphBankOf(meshes[1]!.material as THREE.Material));
    lib.apply(meshes[1]!, { '*': 'b' }, { b: { gain: 0.25 } });
    const draw = await renderer();
    const gain = (m: THREE.Mesh): unknown => {
      const { state } = draw(m);
      const nodes = (state as { updateNodes: { isUniformNode?: boolean; isTextureNode?: boolean; value?: unknown }[] }).updateNodes;
      return nodes.filter((n) => n.isTextureNode !== true && typeof n.value === 'number').map((n) => n.value);
    };
    expect(gain(meshes[1]!)).toContain(0.25);
    expect(gain(meshes[0]!)).not.toContain(0.25);
  });

  it('is handed to the precompile once a program, not once a material', async () => {
    const { meshes } = await library(['a', 'b', 'c', 'd'].map((x) => def(x, graph(`t${x}`))));
    const scene = new THREE.Scene();
    scene.add(...meshes);
    const groups: (readonly THREE.Object3D[])[] = [];
    const warmer = new ProgramWarmer({ idle: () => false, want: () => undefined, wantGroups: (g) => void groups.push(...g) });
    for (const m of meshes) warmer.add(meshWarmDraw('stamped-model', () => [m], new Set()));
    warmer.frame();
    expect(groups.flat()).toHaveLength(1);
  });
});

describe('foliage materials', () => {
  const plant = (id: string, params: MaterialDefLike['params']): MaterialDefLike => ({ materialId: id, name: id, shader: 'foliage', params, textures: {} });

  it('build one program for every plant, each drawn with its own numbers', async () => {
    const { meshes } = await library([plant('a', { windBend: 0.25, windDistance: 40 }), plant('b', { windBend: 0.5, windDistance: 60 }), plant('c', { windBend: 0.75, windDistance: 80 })]);
    const draw = await renderer();
    const numbers = (m: THREE.Mesh): unknown[] => {
      const nodes = (draw(m).state as { updateNodes: { isTextureNode?: boolean; value?: unknown }[] }).updateNodes;
      return nodes.filter((n) => n.isTextureNode !== true && typeof n.value === 'number').map((n) => n.value);
    };
    expect(new Set(meshes.map((m) => draw(m).state)).size).toBe(1);
    expect(numbers(meshes[1]!)).toEqual(expect.arrayContaining([0.5, 60]));
    expect(numbers(meshes[2]!)).toEqual(expect.arrayContaining([0.75, 80]));
    // Drawn again after another: its own numbers, none of the last plant's.
    expect(numbers(meshes[0]!)).toEqual(expect.arrayContaining([0.25, 40]));
    expect(numbers(meshes[0]!)).not.toContain(80);
  });

  it('with a root colour are kept apart from those without', async () => {
    const { meshes } = await library([plant('a', {}), plant('b', { rootColour: 0.5 }), plant('c', { rootColour: 0.9 })]);
    const [a, b, c] = meshes.map((m) => graphBankOf(m.material as THREE.Material));
    expect(b).toBe(c);
    expect(a).not.toBe(b);
  });
});
