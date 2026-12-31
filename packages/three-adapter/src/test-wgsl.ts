/**
 * Test-only: the WGSL three builds for a mesh, without a GPU (the WebGPU
 * backend's node builder runs in Node over a stand-in canvas). NOT part of
 * the public surface — imported only by .test.ts files.
 *
 * Tests digest it to prove that a scene which does not use a feature keeps
 * its programs: a new program is a pipeline compile in the player's first
 * frames.
 */
import * as THREE from 'three';
import * as TSL from 'three/tsl';
import { WebGPURenderer } from 'three/webgpu';

import type { GraphCompileEnv, MaterialGraphLike } from './material-graph';
import { createMaterialLibrary, type MaterialDefLike } from './material-library';
import { registerProbeLighting } from './probe-lighting';
import { FRAGMENT_STAGE, fragmentTextureNamesOf, stageTexturesOf, VERTEX_STAGE } from './texture-unit-guard';

/** What of three's WGSL node builder this reads and sets (its typings stop at the abstract builder). */
interface Builder {
  scene: THREE.Scene;
  camera: THREE.Camera;
  material: THREE.Material;
  lightsNode: unknown;
  fogNode: unknown;
  build(): void;
  getBindings(): ReturnType<Parameters<typeof stageTexturesOf>[0]['getBindings']>;
  readonly vertexShader: string;
  readonly fragmentShader: string;
}

/** A renderer that only builds node programs (no device: it reports no optional features, the same answer for every build compared). */
export function wgslRenderer(): WebGPURenderer {
  const canvas = { style: {}, width: 1, height: 1, addEventListener() {}, removeEventListener() {}, getContext: () => null };
  const renderer = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement });
  (renderer as unknown as { hasFeature: () => boolean }).hasFeature = () => false;
  // The scene's depth copy (the gas and fluid draws read it) asks the backend for the renderer's sample count.
  (renderer as unknown as { backend: { renderer: unknown } }).backend.renderer = renderer;
  return buildOnly(renderer);
}

/** The same for three's WebGL 2 backend: its builds are GLSL (read with {@link fragmentWgslOf}, which takes either). */
export function glslRenderer(): WebGPURenderer {
  const canvas = { style: {}, width: 1, height: 1, addEventListener() {}, removeEventListener() {}, getContext: () => null };
  const renderer = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement, forceWebGL: true });
  // WebGL 2 compares depth in hardware (its backend's answer; it is not initialised here).
  (renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => true;
  return buildOnly(renderer);
}

/**
 * A renderer never initialised builds programs only: it has no bindings component (null), and a build
 * shares its bind groups only through one, so it is marked absent. Nor can it compile a compute pass ahead: one counts
 * as there (compute-passes.ts). A material's own light comes after the scene's lights as in a game (three alone orders
 * them by the numbers of two counters, so its programs would hang on how many objects and nodes were made before).
 */
export function buildOnly<T extends { readonly lighting: { createNode(lights?: THREE.Light[]): unknown } }>(renderer: T): T {
  Object.assign(renderer as object, { _bindings: undefined, compileComputeAsync: undefined });
  registerProbeLighting(renderer);
  return renderer;
}

/** The vertex and fragment WGSL three builds for a mesh in a scene (its lights and its fog node included). */
export function wgslOf(renderer: WebGPURenderer, scene: THREE.Scene, mesh: THREE.Mesh): string {
  const b = builtFor(renderer, scene, mesh);
  return `${b.vertexShader}\n${b.fragmentShader}`;
}

/** The WGSL three builds for a compute node (no GPU). */
export function computeWgsl(node: unknown): string {
  return computeProgram(node).wgsl;
}

/** A compute node's program: its WGSL, and by their names there what its storage buffers hold and its uniforms that are one number. One game's programs share a `renderer`. */
export function computeProgram(node: unknown, renderer: WebGPURenderer = wgslRenderer()): { wgsl: string; buffers: Record<string, ArrayLike<number>>; values: Record<string, number> } {
  type Uniform = { name: string; node: { value: number | { array?: ArrayLike<number> } | null } };
  const b = (renderer as unknown as { backend: { createNodeBuilder(o: unknown, r: unknown): { compute: unknown; build(): void; computeShader: string; uniforms: { compute: Uniform[] } } } }).backend.createNodeBuilder(null, renderer);
  b.compute = node;
  b.build();
  const buffers: Record<string, ArrayLike<number>> = {};
  const values: Record<string, number> = {};
  for (const { name, node: { value } } of b.uniforms.compute) {
    if (typeof value === 'number') values[name] = value;
    else if (value?.array !== undefined) buffers[name] = value.array;
  }
  return { wgsl: b.computeShader, buffers, values };
}

/**
 * Run a compute node's program here, as often as it is dispatched (its `dispatchSize`), over the arrays its storage
 * buffers hold: a workgroup's threads in step, each as far as its next barrier. For passes that count, pick and compare
 * single numbers: no vectors, textures or atomics, and no whole one that wraps below zero.
 */
export function runCompute(node: unknown): void {
  const { wgsl, buffers, values } = computeProgram(node);
  const threads = Number(/@workgroup_size\( (\d+), 1, 1 \)/.exec(wgsl)![1]);
  const shared = [...wgsl.matchAll(/var<workgroup> (\w+): array< (u32|f32), (\d+) >/g)].map((m) => ({ name: m[1]!, of: m[2] === 'f32' ? Float32Array : Uint32Array, length: Number(m[3]) }));
  const own = [...wgsl.matchAll(/var<private> (\w+) : \w+;/g)].map((m) => `let ${m[1]!} = 0;`);
  const main = wgsl.indexOf('fn main(');
  const body = wgsl
    .slice(wgsl.indexOf('{', main) + 1, wgsl.lastIndexOf('}'))
    .replace(/\bvar (\w+) : \w+/g, 'let $1')
    .replace(/\blet (\w+);/g, 'let $1 = 0;')
    .replace(/\b(\d+)u\b/g, '$1')
    .replace(/\.value\[/g, '[')
    .replace(/workgroupBarrier\(\)/g, 'yield');
  const names = [...Object.keys(buffers), ...shared.map((a) => a.name), 'object', 'globalId', 'workgroupId', 'localId', 'numWorkgroups'];
  const thread = new Function(`return function* (${names.join(', ')}) { const { min, max } = Math; ${own.join(' ')} ${body} };`)() as (...a: unknown[]) => Generator<undefined, void>;
  const [nx, ny] = (node as { dispatchSize: readonly number[] }).dispatchSize as [number, number];
  for (let y = 0; y < ny; y += 1) {
    for (let x = 0; x < nx; x += 1) {
      const arrays = shared.map((a) => new a.of(a.length));
      let live = Array.from({ length: threads }, (_, l) => thread(...Object.values(buffers), ...arrays, values, { x: x * threads + l, y, z: 0 }, { x, y, z: 0 }, { x: l, y: 0, z: 0 }, { x: nx, y: ny, z: 1 }));
      while (live.length > 0) live = live.filter((t) => t.next().done !== true);
    }
  }
}

/** The fragment WGSL three builds for a mesh in a scene. */
export function fragmentWgslOf(renderer: WebGPURenderer, scene: THREE.Scene, mesh: THREE.Mesh): string {
  return builtFor(renderer, scene, mesh).fragmentShader;
}

/**
 * The textures each stage of `mesh`'s program samples, counted from the program's bindings as the texture-unit guard
 * counts a pipeline's (texture-unit-guard.ts), with the fragment stage's by name, and the storage buffers its
 * fragment stage binds.
 */
export function stageTexturesOfMesh(renderer: WebGPURenderer, scene: THREE.Scene, mesh: THREE.Mesh): { vertex: number; fragment: number; names: string[]; fragmentBuffers: number } {
  const b = builtFor(renderer, scene, mesh);
  const ro = { getBindings: () => b.getBindings(), getNodeBuilderState: () => ({ fragmentShader: b.fragmentShader }) };
  let fragmentBuffers = 0;
  for (const g of b.getBindings()) for (const x of g.bindings as readonly { readonly isStorageBuffer?: boolean; readonly visibility: number }[]) if (x.isStorageBuffer === true && (x.visibility & FRAGMENT_STAGE) !== 0) fragmentBuffers += 1;
  return { vertex: stageTexturesOf(ro, VERTEX_STAGE) ?? 0, fragment: stageTexturesOf(ro, FRAGMENT_STAGE) ?? 0, names: fragmentTextureNamesOf(ro), fragmentBuffers };
}

/** The observer three decides each frame by whether `mesh`'s draw is refreshed (`needsRefresh`). */
export function observerOf(renderer: WebGPURenderer, scene: THREE.Scene, mesh: THREE.Mesh): { needsRefresh(renderObject: unknown, frame: unknown): number } {
  return (builtFor(renderer, scene, mesh) as unknown as { observer: { needsRefresh(renderObject: unknown, frame: unknown): number } }).observer;
}

/** The nodes three runs before `mesh`'s draw (a pass or a copy of their own), in its order. */
export function drawnBeforeOf(renderer: WebGPURenderer, scene: THREE.Scene, mesh: THREE.Mesh): readonly unknown[] {
  return (builtFor(renderer, scene, mesh) as unknown as { updateBeforeNodes: unknown[] }).updateBeforeNodes;
}

/** What three builds for a mesh in a scene. */
export function builtFor(renderer: WebGPURenderer, scene: THREE.Scene, mesh: THREE.Mesh): Builder {
  const camera = new THREE.PerspectiveCamera();
  const lights: THREE.Light[] = [];
  scene.traverse((o) => {
    if ((o as THREE.Light).isLight === true) lights.push(o as THREE.Light);
  });
  const backend = (renderer as unknown as { backend: { createNodeBuilder(o: THREE.Object3D, r: WebGPURenderer): Builder } }).backend;
  const b = backend.createNodeBuilder(mesh, renderer);
  b.scene = scene;
  b.camera = camera;
  b.material = mesh.material as THREE.Material;
  const lightsNode = renderer.lighting.getNode(scene) as unknown as { setLights(l: THREE.Light[]): void };
  lightsNode.setLights(lights);
  b.lightsNode = lightsNode;
  b.fogNode = (scene as { fogNode?: unknown }).fogNode ?? null;
  b.build();
  return b;
}

/** A lit scene: a sun and an ambient light. */
export function litScene(): THREE.Scene {
  const scene = new THREE.Scene();
  scene.add(new THREE.DirectionalLight('#ffffff', 1.5), new THREE.AmbientLight('#ffffff', 0.4));
  return scene;
}

/** Let texture promises settle (a material rebuilds its nodes as each texture arrives). */
export async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
}

/** A small trim sheet's rows (the trim material of the fixtures). */
export const TEST_TRIM = { size: [256, 256] as [number, number], texelDensity: 256, padding: 8, rows: [{ slot: 'a', top: 8, bottom: 120 }, { slot: 'b', top: 136, bottom: 248 }] };

/** One material of every shader type that is not a decal (textured where the type takes textures). */
export const SHADER_TYPE_MATERIALS: readonly MaterialDefLike[] = [
  { materialId: 'standard', name: 'standard', shader: 'standard', params: {}, textures: {} },
  { materialId: 'textured', name: 'textured', shader: 'standard', params: { color: '#c08040', roughness: 0.6 }, textures: { map: 'tex', normalMap: 'tex', ormMap: 'tex', emissiveMap: 'tex' } },
  { materialId: 'blended', name: 'blended', shader: 'standard', params: { alphaMode: 'blend', opacity: 0.6 }, textures: {} },
  { materialId: 'foliage', name: 'foliage', shader: 'foliage', params: {}, textures: { map: 'tex' } },
  { materialId: 'kit', name: 'kit', shader: 'kit', params: {}, textures: { map: 'tex', normalMap: 'tex' } },
  { materialId: 'water', name: 'water', shader: 'water', params: {}, textures: { normalMap: 'tex' } },
  { materialId: 'unlit', name: 'unlit', shader: 'unlit', params: {}, textures: { map: 'tex' } },
  { materialId: 'trim', name: 'trim', shader: 'trim', params: {}, textures: { map: 'tex', normalMap: 'tex', ormMap: 'tex' }, trim: TEST_TRIM },
];

/**
 * The WGSL digests of {@link SHADER_TYPE_MATERIALS} without decals (three
 * r187, the same text as a build with none of the engine's prototype hooks
 * installed): a scene without decals keeps these programs. A change of
 * three.js changes the text: check a hook-free build gives the same, then
 * re-record them (the failure prints the new ones).
 */
export const SHADER_TYPE_WGSL: Readonly<Record<string, string>> = {
  standard: 'd93abf7d66659998',
  textured: 'ff58670e3f52d2da',
  blended: '578668ab956f02bf',
  // The foliage's vertex stage reads the wind field (its map round the view and the gust pattern) and, at the foot of
  // the vertex's stem, the interaction field; its normal is the model's on both faces (not turned round on a back face).
  foliage: '05106be541d0687e',
  kit: '839966bc7fe880c6',
  // Water draws the fluid shader (fluid-shader.ts): its waves, the scene's depth and colour copies, the flow's detail, the ripples.
  water: '1fc1b7d0b354f925',
  unlit: '33bf9b28e65d15f5',
  // The trim material draws as a layered surface (a graph): its program is the graph's, its pixels the shader's.
  trim: '266c2831bb7baca5',
};

const n = (id: string, type: string, data?: Record<string, unknown>) => ({ id, type, position: [0, 0] as [number, number], ...(data !== undefined ? { data } : {}) });
const e = (id: string, from: string, fp: string, to: string, tp: string) => ({ id, from: { node: from, port: fp }, to: { node: to, port: tp } });

/** Graphs that use none of the phase's features (specular, decals): every PBR slot, the surface flags, the other outputs. */
export const PLAIN_GRAPHS: Readonly<Record<string, MaterialGraphLike>> = {
  plain: { nodes: [n('out', 'pbr')], edges: [] },
  tinted: {
    nodes: [n('out', 'pbr', { castShadows: false }), n('p', 'parameter', { key: 'tint' }), n('s', 'sampleTexture', { texture: 'tex' })],
    edges: [e('a', 'p', 'value', 'out', 'baseColor'), e('b', 's', 'r', 'out', 'roughness'), e('c', 's', 'g', 'out', 'metalness')],
  },
  everySlot: {
    nodes: [n('out', 'pbr', { doubleSided: true, transparent: true }), n('s', 'sampleTexture', { texture: 'tex' }), n('nm', 'normalMap', { texture: 'tex' }), n('f', 'fresnel'), n('k', 'float', { value: 0.5 })],
    edges: [e('a', 's', 'rgb', 'out', 'baseColor'), e('b', 'nm', 'normal', 'out', 'normal'), e('c', 'f', 'out', 'out', 'emissive'), e('d', 's', 'r', 'out', 'ao'), e('f', 's', 'a', 'out', 'opacity'), e('g', 'k', 'value', 'out', 'alphaClip')],
  },
  unlit: { nodes: [n('out', 'unlit'), n('c', 'color', { color: '#ff8000' })], edges: [e('a', 'c', 'rgb', 'out', 'color')] },
  customLit: { nodes: [n('out', 'customLit'), n('d', 'diffuseLight')], edges: [e('a', 'd', 'total', 'out', 'color')] },
};

/** The WGSL digests of {@link PLAIN_GRAPHS} without the specular ports (three r187, as a build with no hook installed). */
export const PLAIN_GRAPH_WGSL: Readonly<Record<string, string>> = {
  plain: '4847d3aba5b74787',
  tinted: '2ede681badf0df61',
  everySlot: '154011bbe38cf8f6',
  unlit: '0dfca82b0694032f',
  customLit: '5c4d64b679777ca3',
};

/** What a test graph compiles with (no textures, no functions). */
export const GRAPH_ENV: GraphCompileEnv = {
  globals: { time: TSL.uniform(0), windDir: TSL.uniform(new THREE.Vector2(1, 0)), strength: TSL.uniform(1), gust: TSL.uniform(0), gustFreq: TSL.uniform(0), turb: TSL.uniform(0), wetness: TSL.uniform(0) },
  texture: () => null,
  fn: () => null,
};
const PARAMETERS: MaterialDefLike['parameters'] = [{ key: 'tint', type: 'color', default: '#ff0000' }];

/** A graph as a project material (with the tint parameter the fixtures read). */
export const graphDef = (materialId: string, graph: MaterialGraphLike): MaterialDefLike => ({ materialId, name: materialId, shader: 'standard', params: {}, textures: {}, graph, parameters: PARAMETERS });

/**
 * A one-texel texture every fixture texture id loads as. Filtered like an image texture: three reads a texture
 * filtered nearest both ways with texel loads instead of samples, which no image material builds.
 */
export function testTexture(): THREE.Texture {
  const t = new THREE.DataTexture(new Uint8Array([200, 120, 60, 255]), 1, 1);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

/** A lit scene with a sphere wearing each of `defs` (through a material library), once their textures arrived. */
export async function libraryScene(defs: readonly MaterialDefLike[], scene: THREE.Scene = litScene()): Promise<{ scene: THREE.Scene; meshes: Record<string, THREE.Mesh> }> {
  const tex = testTexture();
  const library = createMaterialLibrary({ loadTexture: async () => tex });
  library.setMaterials(defs);
  const meshes: Record<string, THREE.Mesh> = {};
  for (const d of defs) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), new THREE.MeshStandardMaterial());
    scene.add(m);
    library.apply(m, { '*': d.materialId });
    meshes[d.materialId] = m;
  }
  await settle();
  return { scene, meshes };
}
