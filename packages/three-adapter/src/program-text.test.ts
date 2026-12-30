/** What words a program: what it draws, never what a start of the game made first. */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { MeshBasicNodeMaterial, WebGPURenderer } from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { CharacterSkeleton } from './character-skeleton';
import type { N } from './effects-tsl';
import { installProgramText } from './program-text';
import { wgslOf } from './test-wgsl';

const TSL: N = TSLTyped;

interface Group {
  readonly name: string;
  readonly bindings: readonly { readonly uniforms: readonly { readonly name: string }[] }[];
}

/** One start of a game: three's renderer with only the GPU device absent. */
async function start(worded = true): Promise<WebGPURenderer & { _bindings: { getSharedBindGroup(group: Group, context: object): Group } }> {
  (globalThis as { ImageBitmap?: unknown }).ImageBitmap ??= class {};
  const canvas = { width: 1, height: 1, style: {}, getContext: () => null, addEventListener() {}, removeEventListener() {} };
  const r = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement });
  Object.assign(r.backend, { init: async () => undefined, renderer: r, hasFeature: () => false, hasCompatibility: () => true, device: { limits: { maxUniformBufferBindingSize: 65536 } } });
  await r.init();
  if (worded) installProgramText(r);
  return r as never;
}

const textOf = (r: WebGPURenderer, color: N): string => {
  const m = new MeshBasicNodeMaterial();
  m.colorNode = color;
  return wgslOf(r, new THREE.Scene(), new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), m));
};

const shared = (value: number): N => TSL.uniform(value).setGroup(TSL.renderGroup);
/** The members a program's text gives its shared block. */
const membersIn = (text: string): string[] => [.../struct renderStruct \{([^}]*)\}/.exec(text)![1]!.matchAll(/(\w+) :/g)].map((m) => m[1]!);

describe("a program's text", () => {
  /** A program of two shared numbers and a colour, whichever of them was made first. */
  const oneOf = async (order: readonly ('near' | 'far' | 'tint')[], worded = true): Promise<string> => {
    const r = await start(worded);
    const made: Record<string, N> = {};
    for (const name of order) made[name] = name === 'tint' ? TSL.uniform(new THREE.Color()).setGroup(TSL.renderGroup) : shared(1);
    return textOf(r, TSL.vec4(made.tint.mul(TSL.positionLocal.x.mul(made.near).add(made.far)), 1));
  };

  it('is the same whatever the numbers it shares were made after', async () => {
    const text = await oneOf(['near', 'far', 'tint']);
    expect(membersIn(text).length).toBeGreaterThanOrEqual(3);
    expect(await oneOf(['tint', 'far', 'near'])).toBe(text);
    expect(await oneOf(['far', 'tint', 'near'])).toBe(text);
    // three's own sorts them by when they were made.
    expect(await oneOf(['tint', 'far', 'near'], false)).not.toBe(await oneOf(['near', 'far', 'tint'], false));
  });

  it('is the same in the first program that uses a function and in a later one', async () => {
    const program = async (later: boolean, worded = true): Promise<string> => {
      const r = await start(worded);
      const float = (name: string, body: (x: N) => N): N => TSL.Fn(([x]: N[]) => body(x)).setLayout({ name, type: 'float', inputs: [{ name: 'x', type: 'float' }] });
      const inner = float('inner', (x) => x.mul(x).add(0.25));
      const outer = float('outer', (x) => inner(x.add(0.5)).mul(inner(x)));
      const other = float('other', (x) => x.sub(0.125).abs());
      if (later) textOf(r, TSL.vec4(outer(TSL.positionLocal.x), 0, 0, 1));
      return textOf(r, TSL.vec4(other(TSL.positionLocal.y), outer(TSL.positionLocal.x), 0, 1));
    };
    const first = await program(false);
    for (const name of ['inner', 'outer', 'other']) expect(first.split(`fn ${name} `)).toHaveLength(2);
    expect(await program(true)).toBe(first);
    expect(await program(true, false)).not.toBe(await program(false, false));
  });

  it("lists its shared block as the block is filled, in the first picture's context and in every other", async () => {
    const r = await start();
    const far = shared(2);
    const near = shared(1);
    const build = (mesh: THREE.Mesh): { fragmentShader: string; vertexShader: string; getBindings(): Group[] } => {
      const b = (r as unknown as { backend: { createNodeBuilder(o: THREE.Object3D, r: WebGPURenderer): never } }).backend.createNodeBuilder(mesh, r) as { fragmentShader: string; vertexShader: string; getBindings(): Group[]; build(): void };
      Object.assign(b, { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), material: mesh.material });
      b.build();
      return b;
    };
    const meshOf = (color: N): THREE.Mesh => {
      const m = new MeshBasicNodeMaterial();
      m.colorNode = color;
      return new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), m);
    };
    const blockOf = (b: ReturnType<typeof build>): Group => b.getBindings().find((g) => g.name === 'render')!;
    const listed = (g: Group): string[] => g.bindings[0]!.uniforms.map((u) => u.name);
    const one = build(meshOf(TSL.vec4(near.mul(TSL.positionLocal.x), far, 0, 1)));
    const members = membersIn(one.fragmentShader);
    expect(listed(blockOf(one))).toEqual(members);
    // A copy for a shadow map's context, and what a program built there is given back for the picture's.
    const copy = r._bindings.getSharedBindGroup(blockOf(one), {});
    expect(listed(copy)).toEqual(members);
    expect(listed(r._bindings.getSharedBindGroup(copy, {}))).toEqual(members);
    // Programs that list the same share the block.
    expect(blockOf(build(meshOf(TSL.vec4(near.mul(TSL.positionLocal.y), far, 0.5, 1))))).toBe(blockOf(one));
    expect(blockOf(build(meshOf(TSL.vec4(near.mul(TSL.positionLocal.y), 0, 0.5, 1))))).not.toBe(blockOf(one));
  });

  it('is the same for figures of a few bones and of many', async () => {
    const figure = async (bones: number): Promise<string> => {
      const r = await start();
      const g = new THREE.BoxGeometry(1, 1, 1);
      const n = g.getAttribute('position').count;
      g.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array(n * 4), 4));
      g.setAttribute('skinWeight', new THREE.BufferAttribute(new Float32Array(n * 4).fill(0.25), 4));
      const mesh = new THREE.SkinnedMesh(g, new MeshBasicNodeMaterial());
      const list = Array.from({ length: bones }, () => new THREE.Bone());
      mesh.add(...list);
      mesh.bind(new CharacterSkeleton(list, list.map(() => new THREE.Matrix4())));
      return wgslOf(r, new THREE.Scene(), mesh);
    };
    const few = await figure(9);
    expect(few).toContain('array< mat4x4<f32>, 128 >');
    expect(await figure(121)).toBe(few);
    expect(await figure(130)).toContain('array< mat4x4<f32>, 256 >');
  });
});
