/**
 * The material-graph compiler (no GPU: it builds TSL node trees;
 * the pixels are checked by the material-graph e2e and the shader-parity
 * harness on WebGL 2 and WebGPU).
 */
import * as THREE from 'three';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';

import { applyGraphNodes, buildGraphMaterial, COMPILER_NODES, compileMaterialGraph, handDecodedNormals, LIGHTING_TYPES, digestOf, materialGraphCanonical, materialGraphProblems, OVERRIDES_KEY, resolveMaterialGraphPorts, type GraphCompileEnv, type MaterialFunctionLike, type MaterialGraphLike } from './material-graph';
import { createResourceManager } from '@thirdlight/runtime';

import { createMaterialLibrary, GRAPH_SURFACE_KEY, MATERIAL_NO_SHADOW_KEY, type MaterialDefLike } from './material-library';
import { SAMPLED_TEXTURES_KEY } from './material-textures';
import { fragmentWgslOf, glslRenderer, graphDef as wornGraph, libraryScene, wgslRenderer } from './test-wgsl';

const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
const env = (fns: MaterialFunctionLike[] = [], extra: Partial<GraphCompileEnv> = {}): GraphCompileEnv => ({
  globals: { time: TSL.uniform(0), windDir: TSL.uniform(new THREE.Vector2(1, 0)), strength: TSL.uniform(1), gust: TSL.uniform(0), gustFreq: TSL.uniform(0), turb: TSL.uniform(0), wetness: TSL.uniform(0) },
  texture: (id) => (id === 'tex' ? tex : id === 'later' ? 'loading' : null),
  fn: (id) => fns.find((f) => f.graphId === id) ?? null,
  ...extra,
});
const isNode = (n: unknown): boolean => (n as { isNode?: boolean } | null)?.isNode === true;

/** Node types that are outputs, interfaces or need a declaration (tested on their own). */
const SPECIAL = new Set(['pbr', 'unlit', 'customLit', 'vertexOffset', 'functionInput', 'functionOutput', 'call', 'parameter']);
const SAMPLING = new Set(['sampleTexture', 'normalMap', 'triplanar', 'projectedSample']);

describe('material graph compiler: every node kind', () => {
  for (const type of Object.keys(COMPILER_NODES).filter((t) => !SPECIAL.has(t))) {
    it(`${type} compiles in the fragment and the vertex stage`, () => {
      const spec = COMPILER_NODES[type]!;
      const out = spec.outputs[0]!;
      // Lighting inputs read light under a Custom-lit output.
      const lit = LIGHTING_TYPES.has(type);
      const graph: MaterialGraphLike = {
        nodes: [
          { id: 'out', type: lit ? 'customLit' : 'pbr', position: [400, 0] },
          { id: 'vo', type: 'vertexOffset', position: [400, 200] },
          { id: 'x', type, position: [0, 0], ...(SAMPLING.has(type) ? { data: { texture: 'tex' } } : {}) },
        ],
        edges: [
          { id: 'e1', from: { node: 'x', port: out.id }, to: { node: 'out', port: 'emissive' } },
          { id: 'e2', from: { node: 'x', port: out.id }, to: { node: 'vo', port: 'offset' } },
        ],
      };
      const c = compileMaterialGraph({ graph }, env());
      const errors = c.problems.filter((p) => p.severity === 'error');
      expect(errors, JSON.stringify(errors)).toEqual([]);
      expect(c.surface).toBe(lit ? 'customLit' : 'pbr');
      expect(isNode(lit ? c.slots.litEmissive : c.slots.emissive)).toBe(true);
      expect(isNode(c.slots.position)).toBe(true);
      expect(isNode(lit ? c.slots.litColor : c.slots.color)).toBe(true);
      expect(c.slots.normal).toBeNull();
      expect(c.usesLight).toBe(lit);
      // Pixel-only inputs say so in a vertex offset (a warning, with a stand-in value).
      if (['screenUV', 'dither', 'parallax', ...LIGHTING_TYPES].includes(type)) expect(c.problems.some((p) => p.nodeId === 'x' && p.severity === 'warning')).toBe(true);
      if (SAMPLING.has(type)) expect(c.textures).toEqual(['tex']);
    });
  }

  it('fills the PBR slots only from what is wired (unwired: three defaults)', () => {
    const c = compileMaterialGraph({ graph: { nodes: [{ id: 'out', type: 'pbr', position: [0, 0], data: { doubleSided: true, transparent: true, castShadows: false } }], edges: [] } }, env());
    expect(isNode(c.slots.color)).toBe(true);
    expect(isNode(c.slots.roughness)).toBe(true);
    expect(isNode(c.slots.metalness)).toBe(true);
    for (const k of ['normal', 'emissive', 'ao', 'opacity', 'alphaTest', 'position'] as const) expect(c.slots[k], k).toBeNull();
    expect(c.flags).toEqual({ doubleSided: true, transparent: true, castShadows: false });
    expect(c.animated).toBe(false);
  });

  it('says when it reads what only a draw of the object\'s own gives: its own space, its number in the draw', () => {
    const node = (type: string, space?: string): MaterialGraphLike['nodes'][number] => ({ id: type, type, position: [0, 0], ...(space !== undefined ? { data: { space } } : {}) });
    const readBy = (from: string, port: string, space?: string): boolean =>
      compileMaterialGraph({ graph: { nodes: [node('pbr'), node(from, space)], edges: [{ id: 'e', from: { node: from, port }, to: { node: 'pbr', port: 'emissive' } }] } }, env()).ownDraw;
    expect(readBy('position', 'position', 'object')).toBe(true);
    expect(readBy('normal', 'normal', 'object')).toBe(true);
    // The world's space, the view's and the copy's own origin are the same however it is drawn.
    for (const space of ['world', 'view']) {
      expect(readBy('position', 'position', space)).toBe(false);
      expect(readBy('normal', 'normal', space)).toBe(false);
    }
    expect(readBy('objectPosition', 'position')).toBe(false);
    expect(readBy('instanceIndex', 'index')).toBe(true);
    const movedBy = (from: string, port: string, space: string): boolean =>
      compileMaterialGraph({ graph: { nodes: [node('pbr'), node('vertexOffset', space), node(from)], edges: [{ id: 'e', from: { node: from, port }, to: { node: 'vertexOffset', port: 'offset' } }] } }, env()).ownDraw;
    expect(movedBy('position', 'position', 'object')).toBe(true);
    expect(movedBy('position', 'position', 'world')).toBe(false);
    // Along the object's own normal, unless it is given another way.
    expect(movedBy('displace', 'offset', 'world')).toBe(true);
  });

  it('an unlit output fills colour, opacity and alpha clip only', () => {
    const c = compileMaterialGraph(
      {
        graph: {
          nodes: [
            { id: 'out', type: 'unlit', position: [0, 0] },
            { id: 'a', type: 'float', position: [-200, 0], data: { value: 0.3 } },
          ],
          edges: [{ id: 'e', from: { node: 'a', port: 'value' }, to: { node: 'out', port: 'alphaClip' } }],
        },
      },
      env(),
    );
    expect(c.surface).toBe('unlit');
    expect(c.slots.metalness).toBeNull();
    expect(isNode(c.slots.alphaTest)).toBe(true);
  });

  it('no surface output is a warning (a plain surface)', () => {
    const c = compileMaterialGraph({ graph: { nodes: [], edges: [] } }, env());
    expect(c.surface).toBeNull();
    expect(c.problems.some((p) => p.severity === 'warning' && p.nodeId === undefined)).toBe(true);
  });

  it('time and wind make the material animated', () => {
    for (const type of ['time', 'wind']) {
      const c = compileMaterialGraph({ graph: { nodes: [{ id: 'out', type: 'pbr', position: [0, 0] }, { id: 't', type, position: [0, 0] }], edges: [{ id: 'e', from: { node: 't', port: COMPILER_NODES[type]!.outputs[0]!.id }, to: { node: 'out', port: 'roughness' } }] } }, env());
      expect(c.animated, type).toBe(true);
    }
  });

  it('hands a pixel what is the same all over its copy as it is (interpolated, a pick by it would change in single pixels)', async () => {
    const picks = { objectPosition: 'position', instanceIndex: 'index' };
    const { scene, meshes } = await libraryScene(Object.entries(picks).map(([type, port]) => wornGraph(type, {
      nodes: [{ id: 'out', type: 'unlit', position: [400, 0] }, { id: 'x', type, position: [0, 0] }],
      edges: [{ id: 'e', from: { node: 'x', port }, to: { node: 'out', port: 'color' } }],
    })));
    for (const type of Object.keys(picks)) {
      expect(fragmentWgslOf(wgslRenderer(), scene, meshes[type]!), type).toMatch(/@interpolate\( ?flat[^)]*\) \w+ : (f32|vec3)/);
      expect(fragmentWgslOf(glslRenderer(), scene, meshes[type]!), type).toMatch(/flat +in (float|vec3) /);
    }
  });

  it("the fluid node compiles on any draw with every output zero and no problem (no draw hands a graph its fluid yet)", () => {
    const outs = COMPILER_NODES['fluid']!.outputs;
    expect(outs.map((o) => `${o.id}:${o.t}`)).toEqual(['flowDirection:vec2', 'flowSpeed:float', 'depth:float', 'shoreDistance:float', 'foam:float', 'rippleHeight:float', 'rippleNormal:vec3', 'waveHeight:float', 'waveNormal:vec3', 'below:float']);
    for (const port of ['flowSpeed', 'depth', 'below']) {
      const c = compileMaterialGraph({ graph: { nodes: [{ id: 'out', type: 'pbr', position: [0, 0] }, { id: 'f', type: 'fluid', position: [0, 0] }], edges: [{ id: 'e', from: { node: 'f', port }, to: { node: 'out', port: 'roughness' } }] } }, env());
      expect(c.problems, port).toEqual([]);
      expect(isNode(c.slots.roughness), port).toBe(true);
    }
  });

  it('reports missing textures, parameters and functions on their nodes', () => {
    const graph: MaterialGraphLike = {
      nodes: [
        { id: 'out', type: 'pbr', position: [0, 0] },
        { id: 's', type: 'sampleTexture', position: [0, 0], data: { texture: 'gone' } },
        { id: 'p', type: 'parameter', position: [0, 0], data: { key: 'nope' } },
        { id: 'c', type: 'call', position: [0, 0], data: { function: 'missing' } },
        { id: 'l', type: 'sampleTexture', position: [0, 0], data: { texture: 'later' } },
      ],
      edges: [
        { id: 'e1', from: { node: 's', port: 'rgb' }, to: { node: 'out', port: 'baseColor' } },
        { id: 'e2', from: { node: 'p', port: 'value' }, to: { node: 'out', port: 'roughness' } },
        { id: 'e4', from: { node: 'l', port: 'r' }, to: { node: 'out', port: 'metalness' } },
      ],
    };
    const c = compileMaterialGraph({ graph }, env());
    const at = (id: string): string[] => c.problems.filter((p) => p.nodeId === id).map((p) => p.message);
    expect(at('s').join()).toContain('"gone" is not available');
    expect(at('p').join()).toContain('no parameter "nope"');
    // An unwired call is never compiled (nothing reads it).
    expect(at('c')).toEqual([]);
    expect(c.pending).toEqual(['later']);
    // The editor's variant: known textures are fine, others are problems.
    const probs = materialGraphProblems({ graph }, [], new Set(['later']));
    expect(probs.some((p) => p.nodeId === 's')).toBe(true);
    expect(probs.some((p) => p.nodeId === 'l')).toBe(false);
  });
});

describe('material graph compiler: lighting inputs and the Custom-lit output', () => {
  /** A two-band cel graph: N·L of the main light stepped at 0 picks one of two colours; the shadow darkens it. */
  const bands = (surface: string, extra: Partial<MaterialGraphLike> = {}): MaterialGraphLike => ({
    nodes: [
      { id: 'out', type: surface, position: [600, 0] },
      { id: 'main', type: 'mainLight', position: [0, 0] },
      { id: 'sh', type: 'lightShadow', position: [0, 100] },
      { id: 'st', type: 'step', position: [200, 0] },
      { id: 'dark', type: 'color', position: [200, 100], data: { color: '#202020' } },
      { id: 'lite', type: 'color', position: [200, 200], data: { color: '#e0e0e0' } },
      { id: 'mix', type: 'lerp', position: [400, 0] },
      { id: 'dim', type: 'multiply', position: [500, 0] },
      ...(extra.nodes ?? []),
    ],
    edges: [
      { id: 'e1', from: { node: 'main', port: 'ndotl' }, to: { node: 'st', port: 'x' } },
      { id: 'e2', from: { node: 'dark', port: 'rgb' }, to: { node: 'mix', port: 'a' } },
      { id: 'e3', from: { node: 'lite', port: 'rgb' }, to: { node: 'mix', port: 'b' } },
      { id: 'e4', from: { node: 'st', port: 'out' }, to: { node: 'mix', port: 't' } },
      { id: 'e5', from: { node: 'mix', port: 'out' }, to: { node: 'dim', port: 'a' } },
      { id: 'e6', from: { node: 'sh', port: 'shadow' }, to: { node: 'dim', port: 'b' } },
      { id: 'e7', from: { node: 'dim', port: 'out' }, to: { node: 'out', port: 'color' } },
      ...(extra.edges ?? []),
    ],
  });

  it('a Custom-lit output fills the lit colour (not the base colour) and reads light', () => {
    const c = compileMaterialGraph({ graph: bands('customLit') }, env());
    expect(c.problems).toEqual([]);
    expect(c.surface).toBe('customLit');
    expect(c.usesLight).toBe(true);
    expect(isNode(c.slots.litColor)).toBe(true);
    for (const k of ['color', 'metalness', 'roughness', 'emissive', 'ao', 'opacity', 'alphaTest', 'litEmissive', 'litOpacity', 'litAlphaTest', 'normal'] as const) expect(c.slots[k], k).toBeNull();
    expect(c.flags).toEqual({ doubleSided: false, transparent: false, castShadows: true });
  });

  it('lighting inputs under a PBR or Unlit output are errors on their nodes (they read no light)', () => {
    for (const surface of ['pbr', 'unlit']) {
      const port = surface === 'pbr' ? 'baseColor' : 'color';
      const g = bands(surface);
      const graph = { nodes: g.nodes, edges: g.edges.map((e) => (e.to.node === 'out' ? { ...e, to: { node: 'out', port } } : e)) };
      const c = compileMaterialGraph({ graph }, env());
      const errs = c.problems.filter((p) => p.severity === 'error');
      expect(errs.map((p) => p.nodeId).sort(), surface).toEqual(['main', 'sh']);
      expect(errs[0]!.message).toContain('Custom-lit output');
      expect(c.usesLight).toBe(false);
    }
  });

  it('a lighting input inside a function reports on the call; a Custom-lit caller is fine', () => {
    const fn: MaterialFunctionLike = {
      graphId: 'lum',
      kind: 'material-function',
      graph: { nodes: [{ id: 'd', type: 'diffuseLight', position: [0, 0] }, { id: 'o', type: 'functionOutput', position: [200, 0], data: { name: 'l', type: 'float' } }], edges: [{ id: 'e', from: { node: 'd', port: 'luminance' }, to: { node: 'o', port: 'value' } }] },
    };
    const graph = (surface: string, port: string): MaterialGraphLike => ({
      nodes: [{ id: 'out', type: surface, position: [400, 0] }, { id: 'call', type: 'call', position: [0, 0], data: { function: 'lum' } }],
      edges: [{ id: 'e', from: { node: 'call', port: 'o' }, to: { node: 'out', port } }],
    });
    const bad = compileMaterialGraph({ graph: graph('pbr', 'roughness') }, env([fn]));
    expect(bad.problems.map((p) => [p.nodeId, p.severity])).toEqual([['call', 'error']]);
    expect(bad.problems[0]!.message).toMatch(/^in the function: lighting inputs need/);
    const good = compileMaterialGraph({ graph: graph('customLit', 'color') }, env([fn]));
    expect(good.problems).toEqual([]);
    expect(good.usesLight).toBe(true);
  });

  it('a normal that reads lighting inputs is refused (they are computed from it); a plain normal map is used', () => {
    const loop = bands('customLit', { edges: [{ id: 'n', from: { node: 'main', port: 'direction' }, to: { node: 'out', port: 'normal' } }] });
    const c = compileMaterialGraph({ graph: loop }, env());
    expect(c.problems.map((p) => [p.nodeId, p.severity])).toEqual([['out', 'error']]);
    expect(c.slots.normal).toBeNull();
    const map = bands('customLit', { nodes: [{ id: 'nm', type: 'normalMap', position: [0, 300], data: { texture: 'tex' } }], edges: [{ id: 'n', from: { node: 'nm', port: 'normal' }, to: { node: 'out', port: 'normal' } }] });
    const ok = compileMaterialGraph({ graph: map }, env());
    expect(ok.problems).toEqual([]);
    expect(isNode(ok.slots.normal)).toBe(true);
  });

  it('alpha: plain values stay on the material (before the lights); values that read light move after them, together', () => {
    const plain = bands('customLit', { nodes: [{ id: 'a', type: 'float', position: [0, 300], data: { value: 0.5 } }], edges: [{ id: 'o', from: { node: 'a', port: 'value' }, to: { node: 'out', port: 'alphaClip' } }] });
    const p = compileMaterialGraph({ graph: plain }, env());
    expect(isNode(p.slots.alphaTest)).toBe(true);
    expect(p.slots.litAlphaTest).toBeNull();
    const litAlpha = bands('customLit', { nodes: [{ id: 'a', type: 'float', position: [0, 300], data: { value: 0.5 } }], edges: [{ id: 'o', from: { node: 'a', port: 'value' }, to: { node: 'out', port: 'alphaClip' } }, { id: 'q', from: { node: 'sh', port: 'shadow' }, to: { node: 'out', port: 'opacity' } }] });
    const l = compileMaterialGraph({ graph: litAlpha }, env());
    expect(l.slots.alphaTest).toBeNull();
    expect(l.slots.opacity).toBeNull();
    expect(isNode(l.slots.litAlphaTest)).toBe(true);
    expect(isNode(l.slots.litOpacity)).toBe(true);
  });

  it('the library builds a custom-lit node material that follows three\'s pipeline (lights on, own emissive, lightmap slot, clones keep the graph)', async () => {
    const lib = createMaterialLibrary({ loadTexture: async () => null });
    const def: MaterialDefLike = { materialId: 'cel', name: 'Cel', shader: 'standard', params: {}, textures: {}, graph: bands('customLit') };
    lib.setMaterials([def]);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    lib.apply(mesh, { '*': 'cel' });
    const m = mesh.material as THREE.Material & { isMeshCustomLitNodeMaterial?: boolean; lights?: boolean; litColorNode?: unknown; emissive?: THREE.Color; lightMap?: unknown; customProgramCacheKey(): string };
    expect(m.isMeshCustomLitNodeMaterial).toBe(true);
    expect(m.type).toBe('MeshCustomLitNodeMaterial');
    expect(m.lights).toBe(true);
    expect(isNode(m.litColorNode)).toBe(true);
    expect(m.emissive?.getHex()).toBe(0);
    expect('lightMap' in m).toBe(true);
    const copy = m.clone() as typeof m;
    expect(copy.litColorNode).toBe(m.litColorNode);
    expect(copy.isMeshCustomLitNodeMaterial).toBe(true);
    // Two graphs never share a program: the lit colour is part of the cache key.
    const g2 = bands('customLit');
    const other = buildGraphMaterial(compileMaterialGraph({ graph: { nodes: g2.nodes.map((n) => (n.id === 'lite' ? { ...n, data: { color: '#ff0000' } } : n)), edges: g2.edges } }, env()), 'other') as typeof m;
    expect(other.customProgramCacheKey()).not.toBe(m.customProgramCacheKey());
  });
});

describe('material graph compiler: types', () => {
  it('resolves auto widths from the wires, swizzle widths and parameter types', () => {
    const graph: MaterialGraphLike = {
      nodes: [
        { id: 'c', type: 'color', position: [0, 0] },
        { id: 'f', type: 'float', position: [0, 0] },
        { id: 'm', type: 'multiply', position: [0, 0] },
        { id: 'n', type: 'add', position: [0, 0] },
        { id: 'fixed', type: 'add', position: [0, 0], data: { type: 'vec4' } },
        { id: 'sw', type: 'swizzle', position: [0, 0], data: { mask: 'xy' } },
        { id: 'p', type: 'parameter', position: [0, 0], data: { key: 'tint' } },
      ],
      edges: [
        { id: 'e1', from: { node: 'c', port: 'rgb' }, to: { node: 'm', port: 'a' } },
        { id: 'e2', from: { node: 'f', port: 'value' }, to: { node: 'm', port: 'b' } },
      ],
    };
    const ports = resolveMaterialGraphPorts(graph, [{ key: 'tint', type: 'color', default: '#ffffff' }], () => null);
    expect(ports.get('m')!.outputs[0]!.t).toBe('vec3');
    expect(ports.get('n')!.outputs[0]!.t).toBe('float');
    expect(ports.get('fixed')!.inputs.map((p) => p.t)).toEqual(['vec4', 'vec4']);
    expect(ports.get('sw')!.outputs[0]!.t).toBe('vec2');
    expect(ports.get('p')!.outputs[0]!.t).toBe('vec3');
  });
});

describe('material graph compiler: functions and parameters', () => {
  const FN: MaterialFunctionLike = {
    graphId: 'brighten',
    kind: 'material-function',
    graph: {
      nodes: [
        { id: 'inC', type: 'functionInput', position: [0, 0], data: { name: 'color', type: 'vec3', default: [0.5, 0.5, 0.5, 0] } },
        { id: 'inK', type: 'functionInput', position: [0, 100], data: { name: 'k', type: 'float', default: [2, 0, 0, 0] } },
        { id: 'mul', type: 'multiply', position: [200, 0] },
        { id: 'res', type: 'functionOutput', position: [400, 0], data: { name: 'result', type: 'vec3' } },
      ],
      edges: [
        { id: 'a', from: { node: 'inC', port: 'value' }, to: { node: 'mul', port: 'a' } },
        { id: 'b', from: { node: 'inK', port: 'value' }, to: { node: 'mul', port: 'b' } },
        { id: 'c', from: { node: 'mul', port: 'out' }, to: { node: 'res', port: 'value' } },
      ],
    },
  };
  const GRAPH: MaterialGraphLike = {
    nodes: [
      { id: 'out', type: 'pbr', position: [0, 0] },
      { id: 'call', type: 'call', position: [0, 0], data: { function: 'brighten' } },
      { id: 'tint', type: 'parameter', position: [0, 0], data: { key: 'tint' } },
    ],
    edges: [
      { id: 'e1', from: { node: 'tint', port: 'value' }, to: { node: 'call', port: 'inC' } },
      { id: 'e2', from: { node: 'call', port: 'res' }, to: { node: 'out', port: 'baseColor' } },
    ],
  };

  it('inlines a function call (its ports are the interface nodes)', () => {
    const c = compileMaterialGraph({ graph: GRAPH, parameters: [{ key: 'tint', type: 'color', default: '#ff0000' }] }, env([FN]));
    expect(c.problems).toEqual([]);
    expect(isNode(c.slots.color)).toBe(true);
    // The function body compiled once per call: 3 material nodes' worth + the body.
    expect(c.nodeCount).toBeGreaterThanOrEqual(4);
  });

  it('a public parameter reads an object\'s override per drawn object', () => {
    const c = compileMaterialGraph(
      {
        graph: { nodes: [{ id: 'out', type: 'pbr', position: [0, 0] }, { id: 'r', type: 'parameter', position: [0, 0], data: { key: 'rough' } }], edges: [{ id: 'e', from: { node: 'r', port: 'value' }, to: { node: 'out', port: 'roughness' } }] },
        parameters: [{ key: 'rough', type: 'float', default: 0.25 }],
      },
      env([], { overrideKey: 'digest-1' }),
    );
    const u = c.slots.roughness as { value: number; update: (frame: { object: THREE.Object3D | null }) => void };
    expect(u.value).toBe(0.25);
    const obj = new THREE.Mesh();
    obj.userData[OVERRIDES_KEY] = { 'digest-1': { rough: 0.9 } };
    u.update({ object: obj });
    expect(u.value).toBe(0.9);
    u.update({ object: new THREE.Mesh() });
    expect(u.value).toBe(0.25);
  });

  it('digests ignore positions but not data, wires, parameters or called functions', () => {
    const fn = (id: string): MaterialFunctionLike | null => (id === 'brighten' ? FN : null);
    const d = (g: MaterialGraphLike, p = [{ key: 'tint', type: 'color', default: '#ff0000' }], f = fn): string => digestOf(materialGraphCanonical({ graph: g, parameters: p }, f));
    const base = d(GRAPH);
    const moved = { ...GRAPH, nodes: GRAPH.nodes.map((n) => ({ ...n, position: [n.position![0]! + 50, 9] as [number, number] })) };
    expect(d(moved)).toBe(base);
    expect(d(GRAPH, [{ key: 'tint', type: 'color', default: '#00ff00' }])).not.toBe(base);
    expect(d({ ...GRAPH, edges: GRAPH.edges.slice(1) })).not.toBe(base);
    const changedFn: MaterialFunctionLike = { ...FN, graph: { ...FN.graph, nodes: FN.graph.nodes.map((n) => (n.id === 'inK' ? { ...n, data: { ...n.data, default: [3, 0, 0, 0] } } : n)) } };
    expect(d(GRAPH, undefined, (id) => (id === 'brighten' ? changedFn : null))).not.toBe(base);
  });
});

describe('material library: graph materials', () => {
  const graphDef = (materialId: string, graph: MaterialGraphLike, parameters: MaterialDefLike['parameters'] = []): MaterialDefLike => ({ materialId, name: materialId, shader: 'standard', params: {}, textures: {}, graph, parameters });
  const TINT: MaterialGraphLike = {
    nodes: [
      { id: 'out', type: 'pbr', position: [0, 0], data: { castShadows: false } },
      { id: 'p', type: 'parameter', position: [0, 0], data: { key: 'tint' } },
      { id: 't', type: 'parameter', position: [0, 0], data: { key: 'map' } },
      { id: 's', type: 'sampleTexture', position: [0, 0] },
    ],
    edges: [
      { id: 'e', from: { node: 'p', port: 'value' }, to: { node: 'out', port: 'baseColor' } },
      { id: 'e2', from: { node: 't', port: 'value' }, to: { node: 's', port: 'tex' } },
      { id: 'e3', from: { node: 's', port: 'r' }, to: { node: 'out', port: 'roughness' } },
    ],
  };
  const PARAMS: MaterialDefLike['parameters'] = [
    { key: 'tint', type: 'color', default: '#ff0000' },
    { key: 'map', type: 'texture', default: 'a' },
  ];

  it('shares one compiled material per digest; value overrides stay on the object; a texture override is a variant', () => {
    const lib = createMaterialLibrary({ loadTexture: async () => new THREE.Texture() });
    lib.setMaterials([graphDef('g1', TINT, PARAMS), graphDef('g2', TINT, PARAMS)]);
    const a = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    const b = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    const c = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    a.castShadow = true;
    const undoA = lib.apply(a, { '*': 'g1' }, { g1: { tint: '#00ff00' } });
    lib.apply(b, { '*': 'g2' });
    lib.apply(c, { '*': 'g1' }, { g1: { map: 'b' } });
    expect(a.material).toBe(b.material);
    expect((a.material as THREE.Material).type).toBe('MeshStandardNodeMaterial');
    // The value override is the object's (per-object uniform), not the material's.
    const values = a.userData[OVERRIDES_KEY] as Record<string, Record<string, unknown>>;
    expect(Object.values(values)).toEqual([{ tint: '#00ff00' }]);
    expect(b.userData[OVERRIDES_KEY]).toBeUndefined();
    // A texture override needs its own material.
    expect(c.material).not.toBe(a.material);
    // "Casts shadows" off: the mesh casts none while it wears the material, and gets its flag back after.
    expect(a.castShadow).toBe(false);
    expect(a.userData[MATERIAL_NO_SHADOW_KEY]).toBe(true);
    undoA();
    expect(a.castShadow).toBe(true);
    expect((a.material as THREE.Material).type).toBe('MeshStandardMaterial');
    expect(lib.graphProblems('g2')).toEqual([]);
    expect(lib.graphProblems('nope')).toBeNull();
  });

  it('a compiled graph and the textures it samples go with the last mesh wearing it, and come back with the next', async () => {
    const resources = createResourceManager();
    let decodes = 0;
    const lib = createMaterialLibrary({ resources, loadTexture: async () => (decodes++, new THREE.Texture()) });
    lib.setMaterials([graphDef('g', TINT, PARAMS)]);
    const flush = async (): Promise<void> => {
      for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
      resources.settle();
    };
    const a = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    const b = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    const undoA = lib.apply(a, { '*': 'g' });
    const undoB = lib.apply(b, { '*': 'g' });
    await flush();
    expect(lib.graphMaterialCount()).toBe(1);
    expect(resources.observe().resident['texture']?.count).toBe(1);
    // One of two meshes goes: the compiled graph and its texture stay.
    undoA();
    await flush();
    expect(lib.graphMaterialCount()).toBe(1);
    expect(resources.observe().resident['texture']?.count).toBe(1);
    // The last one goes: both are freed.
    undoB();
    await flush();
    expect(lib.graphMaterialCount()).toBe(0);
    expect(resources.observe().resident).toEqual({});
    // Worn again: compiled again and its texture decoded again.
    lib.apply(a, { '*': 'g' });
    await flush();
    expect(lib.graphMaterialCount()).toBe(1);
    expect(resources.observe().resident['texture']?.count).toBe(1);
    expect(decodes).toBe(2);
    expect((a.material as THREE.Material & { roughnessNode: unknown }).roughnessNode).toBeDefined();
  });

  it('recompiles when a texture arrives, and when the graph changes (not when a node moves)', async () => {
    const lib = createMaterialLibrary({ loadTexture: async () => new THREE.Texture() });
    const g = graphDef('g', TINT, PARAMS);
    lib.setMaterials([g]);
    const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    lib.apply(m, { '*': 'g' });
    const first = m.material as THREE.Material & { roughnessNode: unknown };
    // Compiled again it draws through the same nodes, so what it samples tells.
    const sampled = (): number => (first.userData[SAMPLED_TEXTURES_KEY] as unknown[] | undefined)?.length ?? 0;
    const before = first.roughnessNode;
    expect(sampled()).toBe(0);
    for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
    expect(m.material).toBe(first);
    expect(sampled()).toBeGreaterThan(0);
    expect(first.roughnessNode).toBe(before);
    lib.setMaterials([graphDef('g', { ...TINT, nodes: TINT.nodes.map((n) => ({ ...n, position: [5, 5] as [number, number] })) }, PARAMS)]);
    expect(m.material).toBe(first);
    lib.setMaterials([graphDef('g', TINT, [{ key: 'tint', type: 'color', default: '#0000ff' }, PARAMS[1]!])]);
    expect(m.material).not.toBe(first);
  });
});

describe('material graph compiler: old kit graphs', () => {
  /** The kit template's normal as made before it used Normal map nodes: texture rgb × 2 − 1 by hand. */
  const oldKit = (): MaterialGraphLike => ({
    nodes: [
      { id: 'out', type: 'pbr', position: [600, 0] },
      { id: 'detailNormal', type: 'sampleTexture', position: [0, 0], data: { texture: 'tex', colorSpace: 'linear' } },
      { id: 'detailTwo', type: 'float', position: [0, 100], data: { value: 2 } },
      { id: 'detailScaled', type: 'multiply', position: [200, 0] },
      { id: 'detailOne', type: 'float', position: [200, 100], data: { value: 1 } },
      { id: 'detailDecoded', type: 'subtract', position: [400, 0] },
    ],
    edges: [
      { id: 'e1', from: { node: 'detailNormal', port: 'rgb' }, to: { node: 'detailScaled', port: 'a' } },
      { id: 'e2', from: { node: 'detailTwo', port: 'value' }, to: { node: 'detailScaled', port: 'b' } },
      { id: 'e3', from: { node: 'detailScaled', port: 'out' }, to: { node: 'detailDecoded', port: 'a' } },
      { id: 'e4', from: { node: 'detailOne', port: 'value' }, to: { node: 'detailDecoded', port: 'b' } },
      { id: 'e5', from: { node: 'detailDecoded', port: 'out' }, to: { node: 'out', port: 'normal' } },
    ],
  });

  it('finds the hand decode of the old kit template only in its exact shape, and compiles it', () => {
    const old = oldKit();
    expect([...handDecodedNormals(old)].map((n) => n.id)).toEqual(['detailDecoded']);
    // Another id, another constant, or a source that is not a texture's rgb: a graph wired by hand keeps what it says.
    expect(handDecodedNormals({ ...old, nodes: old.nodes.map((n) => (n.id === 'detailDecoded' ? { ...n, id: 'mine' } : n)), edges: old.edges.map((e) => ({ ...e, to: { ...e.to, node: e.to.node === 'detailDecoded' ? 'mine' : e.to.node }, from: { ...e.from, node: e.from.node === 'detailDecoded' ? 'mine' : e.from.node } })) }).size).toBe(0);
    expect(handDecodedNormals({ ...old, nodes: old.nodes.map((n) => (n.id === 'detailTwo' ? { ...n, data: { value: 3 } } : n)) }).size).toBe(0);
    expect(handDecodedNormals({ ...old, edges: old.edges.map((e) => (e.id === 'e1' ? { ...e, from: { node: 'detailNormal', port: 'rgba' } } : e)) }).size).toBe(0);
    const compiled = compileMaterialGraph({ graph: old }, env());
    expect(compiled.problems.filter((p) => p.severity === 'error')).toEqual([]);
    expect(isNode(compiled.slots.normal)).toBe(true);
  });
});

describe('material graph compiler: a surface that places its own vertices', () => {
  const graph: MaterialGraphLike = {
    nodes: [
      { id: 'out', type: 'pbr', position: [400, 0] },
      { id: 'vo', type: 'vertexOffset', position: [400, 200] },
      { id: 'uv', type: 'uv', position: [0, 0] },
      { id: 'paint', type: 'vertexColor', position: [0, 100], data: { absent: 'first' } },
      { id: 'wet', type: 'vertexColor', position: [0, 200], data: { set: 'COLOR_1', absent: 'zero' } },
      { id: 's', type: 'sampleTexture', position: [200, 0], data: { texture: 'tex' } },
      { id: 'add', type: 'add', position: [300, 100] },
    ],
    edges: [
      { id: 'e1', from: { node: 'uv', port: 'uv' }, to: { node: 's', port: 'uv' } },
      { id: 'e2', from: { node: 'paint', port: 'rgb' }, to: { node: 'add', port: 'a' } },
      { id: 'e3', from: { node: 'wet', port: 'rgb' }, to: { node: 'add', port: 'b' } },
      { id: 'e4', from: { node: 'add', port: 'out' }, to: { node: 'out', port: 'baseColor' } },
      { id: 'e5', from: { node: 's', port: 'rgb' }, to: { node: 'out', port: 'emissive' } },
      { id: 'e6', from: { node: 'paint', port: 'rgb' }, to: { node: 'vo', port: 'offset' } },
    ],
  };

  it('reads its UVs and vertex colours, takes its position and mask, and leaves the graph\'s vertex offset out', () => {
    const asked: string[] = [];
    const surface = {
      key: 'terrain:test',
      uv: (set: 0 | 1) => {
        asked.push(`uv${set}`);
        return TSL.vec2(0.25, 0.75);
      },
      vertexColor: (name: 'color' | 'color_1') => {
        asked.push(name);
        return name === 'color' ? TSL.vec4(0, 1, 0, 0) : null;
      },
      position: TSL.vec3(1, 2, 3),
      mask: TSL.bool(true),
    };
    const c = compileMaterialGraph({ graph }, env([], { surface }));
    expect(c.slots.position).toBe(surface.position);
    expect(c.slots.mask).toBe(surface.mask);
    expect(c.steadyShape).toBe(true);
    expect(asked.sort()).toEqual(['color', 'color_1', 'uv0']);
    expect(c.problems.some((p) => p.nodeId === 'vo' && p.severity === 'warning' && /places its own vertices/.test(p.message))).toBe(true);
    const m = buildGraphMaterial(c, 'terrain') as unknown as { positionNode: unknown; maskNode: unknown; userData: Record<string, unknown> };
    expect(m.positionNode).toBe(surface.position);
    expect(m.maskNode).toBe(surface.mask);
    // Its shape is the surface's data, not the clock: it casts into the cached static shadow.
    expect(Object.values(m.userData)).toContain(true);
    // Without a surface: no mask, the graph's own vertex offset.
    const plain = compileMaterialGraph({ graph }, env());
    expect(plain.slots.mask).toBeNull();
    expect(plain.steadyShape).toBe(false);
    expect(isNode(plain.slots.position)).toBe(true);
  });

  it('the library compiles a graph material once per surface and leaves a surface mesh its own material for one that is not a graph', () => {
    const lib = createMaterialLibrary({ loadTexture: async () => null });
    const layered: MaterialDefLike = { materialId: 'm-graph', name: 'layers', shader: 'standard', params: {}, textures: {}, graph };
    const plainDef: MaterialDefLike = { materialId: 'm-plain', name: 'plain', shader: 'standard', params: {}, textures: {} };
    lib.setMaterials([layered, plainDef]);
    const surface = { key: 'terrain:a', uv: () => TSL.vec2(0), vertexColor: () => null, position: TSL.vec3(0), mask: null };
    const own = new THREE.MeshStandardMaterial();
    const onSurface = new THREE.Mesh(new THREE.BufferGeometry(), own);
    onSurface.userData[GRAPH_SURFACE_KEY] = surface;
    const ordinary = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial());
    lib.apply(onSurface, { '*': 'm-graph' });
    lib.apply(ordinary, { '*': 'm-graph' });
    expect(onSurface.material).not.toBe(own);
    expect(onSurface.material).not.toBe(ordinary.material);
    expect((onSurface.material as unknown as { positionNode: unknown }).positionNode).toBe(surface.position);
    expect(lib.graphMaterialCount()).toBe(2);
    const undo = lib.apply(onSurface, { '*': 'm-plain' });
    expect(onSurface.material).toBe(own);
    undo();
    lib.dispose();
  });
});

describe('material graph compiler: transparent depthWrite', () => {
  const surfaceGraph = (outType: 'unlit' | 'pbr', transparent: boolean, decal?: 'blend' | 'add' | 'multiply'): MaterialGraphLike => ({
    nodes: [{ id: 'out', type: outType, position: [0, 0], data: { transparent, ...(decal !== undefined ? { decal } : {}) } }],
    edges: [],
  });

  it('disables depthWrite on transparent non-decal materials and restores it on opaque transitions', () => {
    const unlitTrans = compileMaterialGraph({ graph: surfaceGraph('unlit', true) }, env());
    const pbrTrans = compileMaterialGraph({ graph: surfaceGraph('pbr', true) }, env());
    const unlitOpaque = compileMaterialGraph({ graph: surfaceGraph('unlit', false) }, env());
    const unlitDecal = compileMaterialGraph({ graph: surfaceGraph('unlit', true, 'blend') }, env());

    const mUnlit = buildGraphMaterial(unlitTrans, 'flame');
    expect([mUnlit.transparent, mUnlit.depthWrite]).toEqual([true, false]);

    const mPbr = buildGraphMaterial(pbrTrans, 'glass');
    expect([mPbr.transparent, mPbr.depthWrite]).toEqual([true, false]);

    const mOpaque = buildGraphMaterial(unlitOpaque, 'wall');
    expect([mOpaque.transparent, mOpaque.depthWrite]).toEqual([false, true]);

    // Transparent -> opaque restores depthWrite.
    applyGraphNodes(mUnlit as never, unlitOpaque);
    expect([mUnlit.transparent, mUnlit.depthWrite]).toEqual([false, true]);

    // Opaque -> decal -> transparent non-decal keeps depthWrite false after removeDecalDraw.
    applyGraphNodes(mUnlit as never, unlitDecal);
    expect([mUnlit.transparent, mUnlit.depthWrite]).toEqual([true, false]);
    applyGraphNodes(mUnlit as never, unlitTrans);
    expect([mUnlit.transparent, mUnlit.depthWrite]).toEqual([true, false]);

    // Decal -> opaque restores depthWrite true.
    applyGraphNodes(mUnlit as never, unlitDecal);
    applyGraphNodes(mUnlit as never, unlitOpaque);
    expect([mUnlit.transparent, mUnlit.depthWrite]).toEqual([false, true]);
  });
});
