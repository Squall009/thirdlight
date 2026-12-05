import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { fragmentTextureNamesOf, fragmentTexturesOf, installTextureUnitGuard, TEXTURE_UNIT_FALLBACK_KEY, TextureUnitGuard } from './texture-unit-guard';

/** A render object as the guard reads it: bindings with stages and textures (2: the fragment stage). */
function program(textures: readonly [string, string | null, number][], object = new THREE.Mesh()) {
  const material = new THREE.MeshStandardNodeMaterial();
  material.name = 'voxel surface';
  return {
    object,
    material,
    scene: new THREE.Scene(),
    getBindings: () => [{ bindings: textures.map(([name, tex, visibility]) => ({ isSampledTexture: true, visibility, name, texture: tex === null ? null : { name: tex } })) }],
    getNodeBuilderState: () => ({ fragmentShader: null }),
  };
}

describe('the texture-unit guard', () => {
  it('names a program\'s sampled fragment textures and, while recording, keeps each program with its count and verdict', () => {
    const fits = program([['nodeTexture_1', 'voxel albedo', 2], ['nodeTexture_2', null, 2], ['vertexOnly', 'heights', 1]]);
    expect(fragmentTexturesOf(fits)).toBe(2);
    expect(fragmentTextureNamesOf(fits)).toEqual(['nodeTexture_1 (voxel albedo)', 'nodeTexture_2']);
    // An unnamed texture is told by its kind and size.
    const grid = new THREE.Data3DTexture(new Uint8Array(8), 2, 2, 2);
    expect(fragmentTextureNamesOf({ getBindings: () => [{ bindings: [{ isSampledTexture: true, visibility: 2, name: 'g', texture: grid }] }], getNodeBuilderState: () => ({ fragmentShader: null }) } as never)).toEqual(['g (Data3DTexture 2×2×2)']);
    const guard = new TextureUnitGuard({ renderObject: () => undefined, backend: { device: { limits: { maxSampledTexturesPerShaderStage: 2 } } } });
    expect(guard.admit(fits as never, fits.material, fits.scene)).toBe(true);
    // Not recording: nothing kept.
    expect(guard.programs.size).toBe(0);
    guard.recording = true;
    const over = program([['a', 'surface texels', 2], ['b', 'light volume pool', 2], ['c', null, 2]]);
    expect(guard.admit(fits as never, fits.material, fits.scene)).toBe(true);
    expect(guard.admit(over as never, over.material, over.scene)).toBe(false);
    expect(guard.admit(program([['a', 'surface texels', 2], ['b', 'light volume pool', 2], ['c', null, 2]]) as never, over.material, over.scene)).toBe(false);
    const kept = [...guard.programs.values()];
    expect(kept.map((p) => [p.used, p.admitted, p.objects])).toEqual([[2, true, 1], [3, false, 2]]);
    expect(kept[1]!.names).toEqual(['a (surface texels)', 'b (light volume pool)', 'c']);
    expect(guard.over).toBe(2);
  });

  it('draws a program past the limit with the material\'s own fallback only while it is past: once it fits again it draws itself', () => {
    // A renderer as the guard hooks it: a render object a (material, program), three's managers asked for its
    // bindings and pipeline; a draw is made when a pipeline is given. The engine's reads (see-through here) add
    // textures to every program of the material: three builds it again, a new render object.
    let engineReads = 2;
    const objects = new Map<string, object>();
    const drawn: THREE.Material[] = [];
    interface FakeRenderer {
      backend: unknown;
      _bindings: { getForRender(ro: unknown): readonly unknown[] };
      _pipelines: { getForRender(ro: unknown): unknown };
      renderObject(object: THREE.Object3D, scene: THREE.Scene, c: unknown, g: unknown, material: THREE.Material): void;
    }
    const renderer: FakeRenderer = {
      backend: { device: { limits: { maxSampledTexturesPerShaderStage: 16 } } },
      _bindings: { getForRender: (_ro: unknown): readonly unknown[] => [] },
      _pipelines: { getForRender: (_ro: unknown): unknown => ({}) },
      renderObject(this: FakeRenderer, object: THREE.Object3D, scene: THREE.Scene, _c: unknown, _g: unknown, material: THREE.Material) {
        const own = (material.userData['ownTextures'] as number | undefined) ?? 1;
        const n = own + engineReads;
        const key = `${material.uuid}|${n}`;
        let ro = objects.get(key);
        if (ro === undefined) objects.set(key, (ro = { object, material, scene, getBindings: () => [{ bindings: Array.from({ length: n }, () => ({ isSampledTexture: true, visibility: 2 })) }], getNodeBuilderState: () => ({ fragmentShader: null }) }));
        this._bindings.getForRender(ro);
        if (this._pipelines.getForRender(ro) !== null) drawn.push(material);
      },
    };
    const guard = installTextureUnitGuard(renderer as never);
    const scene = new THREE.Scene();
    const told: string[] = [];
    scene.userData['tlTextureUnitProblem'] = (code: string) => told.push(code);
    // A surface's material: its own fourteen textures; its owner's flat program (one texture) as its fallback.
    const surface = new THREE.MeshStandardNodeMaterial();
    surface.userData['ownTextures'] = 14;
    const flat = new THREE.MeshStandardNodeMaterial();
    flat.color.set(0.4, 0.3, 0.2);
    surface.userData[TEXTURE_UNIT_FALLBACK_KEY] = flat;
    // A material with no fallback of its own: a plain copy in its colour.
    const kit = new THREE.MeshStandardNodeMaterial();
    kit.userData['ownTextures'] = 14;
    kit.color.set(0.2, 0.5, 0.1);
    const mesh = new THREE.Mesh();
    const draw = (m: THREE.Material): THREE.Material[] => {
      drawn.length = 0;
      renderer.renderObject(mesh, scene, null, null, m);
      return [...drawn];
    };
    expect(draw(surface)).toEqual([surface]);
    // See-through armed: past the limit. The fallback draws in its place, every draw, told once.
    engineReads = 3;
    expect(draw(surface)).toEqual([flat]);
    expect(draw(surface)).toEqual([flat]);
    const copy = draw(kit)[0] as THREE.MeshStandardNodeMaterial;
    expect(copy).not.toBe(kit);
    expect(copy.color.getHex()).toBe(kit.color.getHex());
    expect(copy.color.getHex()).not.toBe(0xffffff);
    expect(told).toEqual(['texture_units', 'texture_units']);
    expect(guard.fallbackDraws).toBe(3);
    // Switched off: the programs fit again and draw as themselves; nothing sticks.
    engineReads = 2;
    expect(draw(surface)).toEqual([surface]);
    expect(draw(kit)).toEqual([kit]);
    expect(guard.fallbackDraws).toBe(3);
  });
});
