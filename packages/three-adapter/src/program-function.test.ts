/**
 * The functions a program writes once: kept past its build, the next program that calls one takes its text with its
 * own names in it, and is word for word (and binding for binding) the program that writes it anew.
 */
import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { ProgramFunctionNode } from './program-function';
import { builtFor, litScene, wgslRenderer } from './test-wgsl';
import { volumeReadFlag, VOLUME_LEVELS } from './voxel-light-volume-layout';
import { registerVoxelLightVolume, VoxelVolumeLight } from './voxel-light-volume-read';

const map = (): THREE.Texture => new THREE.DataTexture(new Uint8Array(4), 1, 1);
const words = (): THREE.Texture => new THREE.DataTexture(new Uint32Array(4), 2, 2, THREE.RedIntegerFormat, THREE.UnsignedIntType);

/** Materials whose programs name different numbers of things before the volume's read. */
const MATERIALS: readonly (() => THREE.MeshStandardNodeMaterial)[] = [
  () => new THREE.MeshStandardNodeMaterial(),
  () => new THREE.MeshStandardNodeMaterial({ map: map(), normalMap: map() }),
  () => {
    const m = new THREE.MeshStandardNodeMaterial({ roughnessMap: map() });
    m.colorNode = TSL.vec3(TSL.uniform(0.5), TSL.uniform(0.25), TSL.texture(map()).x);
    return m;
  },
];

interface Built {
  readonly fragment: string;
  readonly bindings: readonly string[];
}

function world(vendor: string, flag: string | null = null): (material: THREE.Material) => Built {
  registerVoxelLightVolume();
  const light = new VoxelVolumeLight({ pool: words(), indexTex: words(), originNodes: Array.from({ length: VOLUME_LEVELS }, () => TSL.uniform(new THREE.Vector3())) }, volumeReadFlag(flag));
  const scene = litScene();
  scene.add(light);
  const renderer = wgslRenderer();
  (renderer as unknown as { backend: { device: unknown } }).backend.device = { adapterInfo: { vendor } };
  return (material) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), material);
    scene.add(mesh);
    const b = builtFor(renderer, scene, mesh);
    scene.remove(mesh);
    const bindings = (b.getBindings() as unknown as readonly { name: string; bindings: { name: string; uniforms?: { name: string }[] }[] }[]).map((g) => `${g.name}: ${g.bindings.map((x) => `${x.name}(${(x.uniforms ?? []).map((u) => u.name).join()})`).join()}`);
    return { fragment: b.fragmentShader, bindings };
  };
}

describe('the functions a program writes once', () => {
  for (const [vendor, flag] of [['nvidia', null], ['intel', null], ['amd', 'cellcalls'], ['nvidia', 'loop']] as const)
    it(`kept, the light volume's read gives every later program the text and the bindings of one that writes it anew (${vendor}, ${flag})`, () => {
      const kept = world(vendor, flag);
      const texts = MATERIALS.map((make) => kept(make()));
      MATERIALS.forEach((make, i) => expect(texts[i]).toEqual(world(vendor, flag)(make())));
      // (They name them by different numbers: a text taken as it was would be another program's.)
      const read = (t: Built): string => t.fragment.slice(t.fragment.indexOf('fn tlVolume'), t.fragment.indexOf('fn main'));
      expect(new Set(texts.map(read)).size).toBeGreaterThan(1);
    });

  /** The fragment stage of a plain lit material coloured by `colour`, in one renderer. */
  const colours = (): ((colour: any) => string) => {
    const scene = litScene();
    const renderer = wgslRenderer();
    return (colour) => {
      const m = new THREE.MeshStandardNodeMaterial();
      m.colorNode = colour;
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(), m);
      scene.add(mesh);
      const b = builtFor(renderer, scene, mesh);
      scene.remove(mesh);
      return b.fragmentShader;
    };
  };

  it('writes a body once for its owner, and again for another one or none', () => {
    const paint = colours();
    let bodies = 0;
    const call = (owner: object | null): any =>
      TSL.nodeObject(
        new ProgramFunctionNode('vec3', 'tlTestTint', { c: ['vec3', TSL.vec3(TSL.uniform(1))] }, ({ c }) => {
          bodies += 1;
          return c.mul(2);
        }, owner) as never,
      );
    const owner = {};
    const first = paint(call(owner));
    const once = bodies;
    expect(paint(call(owner))).toBe(first);
    expect(bodies).toBe(once);
    paint(call({}));
    expect(bodies).toBe(once * 2);
    paint(call(null));
    expect(bodies).toBe(once * 3);
  });

  it('does not keep a function that reads what only its own program has: the pixel it is in', () => {
    const paint = colours();
    let bodies = 0;
    const owner = {};
    const call = (): any =>
      TSL.nodeObject(
        new ProgramFunctionNode('vec3', 'tlTestPixel', { c: ['vec3', TSL.vec3(1)] }, ({ c }) => {
          bodies += 1;
          return c.mul(TSL.screenCoordinate.x);
        }, owner) as never,
      );
    const first = paint(call());
    const once = bodies;
    expect(paint(call())).toBe(first);
    expect(bodies).toBe(once * 2);
  });
});
