import * as THREE from 'three';
import { SEE_THROUGH_DEFAULTS } from '@thirdlight/project-model';
import { mrt, output, pass, shadow, vec4 } from 'three/tsl';
import { MeshStandardNodeMaterial, NodeMaterial, RenderTarget } from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { createAttributeInstancedMesh } from './attribute-instancing';
import { ClusterGpu } from './cluster-gpu';
import { ClusteredLights, OWN_SHADOW_PLACE_KEY, registerClusteredLights } from './cluster-lights';
import { ClusterTextures } from './cluster-pack';
import { graphBankOf } from './graph-share';
import { motionVectorOutput } from './motion-vectors';
import { ScreenSpaceOcclusion } from './post-ao';
import { buildContactShadows, CONTACT_SHADOW_STEPS, ContactShadowsLight, withContactShadows } from './post-contact-shadows';
import { registerProbeLighting } from './probe-lighting';
import { shadowKeyOf } from './program-warmer';
import { decalVariant, ProjectedDecals } from './projected-decals';
import { SeeThroughView } from './see-through';
import { isStaticCaster, STATIC_CASTER_KEY } from './shadow-casters';
import { SpriteMaterials } from './sprite-material';
import { SPRITE_MARK } from './sprite-mark';
import { SPRITE_ROW_KEY, SpriteRows } from './sprite-rows';
import { fragmentWgslOf, glslRenderer, litScene, wgslOf, wgslRenderer } from './test-wgsl';
import { worstRenderer, worstScene } from './test-worst-scene';
import { LIT_TEXTURE_UNITS } from './texture-units';
import { vertexReachOf } from './vertex-reach';

function image(edge = 4, colorSpace: string = THREE.SRGBColorSpace): THREE.Texture {
  const t = new THREE.DataTexture(new Uint8Array(edge * edge * 4), edge, edge);
  t.colorSpace = colorSpace;
  return t;
}

/** The most values every device hands from the vertex stage to a pixel that also asks which side it sees (WebGPU: 16 in all; WebGL 2: 15). */
const STAGE_VALUES = 15;

/** A sprite drawn by itself, and one drawn as a batch of sprites is. */
function draws(material: THREE.Material): { alone: THREE.Mesh; together: THREE.Mesh } {
  const quad = new THREE.PlaneGeometry();
  const alone = new THREE.Mesh(quad, material);
  alone.userData[SPRITE_ROW_KEY] = 3;
  const inst = createAttributeInstancedMesh(quad, material, 16, { rowNumbers: true });
  inst.count = 2;
  return { alone, together: inst.mesh };
}

describe('the programs of sprites', () => {
  it('are one for every page with the same maps, and one more for pages with others', () => {
    const materials = new SpriteMaterials(new SpriteRows());
    const plain = [materials.make({ color: image() }, 1), materials.make({ color: image(64) }, 2)];
    const mapped = materials.make({ color: image(), normal: image(4, THREE.NoColorSpace) }, 1);
    const indexed = materials.make({ color: image(4, THREE.NoColorSpace), palette: image() }, 1);
    expect(materials.size).toBe(3);
    expect(graphBankOf(plain[0]!)).toBe(graphBankOf(plain[1]!));
    const renderer = wgslRenderer();
    const programs = [...plain, mapped, indexed].map((m) => wgslOf(renderer, litScene(), draws(m).together));
    expect(new Set(programs).size).toBe(3);
    expect(programs[0]).toBe(programs[1]);
    expect(new Set([...plain, mapped, indexed].map((m) => m.customProgramCacheKey())).size).toBe(3);
  });

  it.each([['WebGPU', wgslRenderer, /textureLoad\( ?nodeUniform/], ['WebGL 2', glslRenderer, /texelFetch\( ?nodeUniform/]] as const)('find a sprite\'s row in the vertex stage, drawn alone and together (%s)', (_name, renderer, load) => {
    const material = new SpriteMaterials(new SpriteRows()).make({ color: image(), emissive: image(), packed: image(4, THREE.NoColorSpace) }, 1);
    const scene = new THREE.Scene();
    scene.add(new THREE.AmbientLight());
    for (const mesh of Object.values(draws(material))) {
      const vertex = wgslOf(renderer(), scene, mesh).slice(0, -fragmentWgslOf(renderer(), scene, mesh).length);
      expect(vertex).toMatch(load);
      // One table of rows, and no buffer a WebGL 2 vertex stage could not read.
      expect(vertex).not.toMatch(/var<storage/);
    }
  });

  /** Under a sun and a lamp that cast shadows. */
  function shadowed(): THREE.Scene {
    const scene = litScene();
    scene.traverse((o) => void ((o as THREE.DirectionalLight).isDirectionalLight === true && (o.castShadow = true)));
    const lamps = new ClusteredLights(new ClusterGpu(new ClusterTextures()));
    lamps.shadows = lamps.areas = true;
    scene.add(lamps);
    return scene;
  }

  it.each([['WebGPU', wgslRenderer, /@location\( ?\d+ ?\)(?: @interpolate\([^)]*\))? \w+ : /g], ['WebGL 2', glslRenderer, /^(?:flat )?in \w+ \w+;/gm]] as const)('look their shadows up on the card turned to each light, within what every device hands from stage to stage (%s)', (_name, make, inputs) => {
    const materials = new SpriteMaterials(new SpriteRows());
    const material = materials.make({ color: image(), normal: image(4, THREE.NoColorSpace), packed: image(4, THREE.NoColorSpace), emissive: image() }, 1);
    const renderer = make();
    registerProbeLighting(renderer as never);
    registerClusteredLights();
    // Depths are compared in hardware (the device's answer; there is none here).
    Object.assign(renderer, { hasCompatibility: () => true });
    renderer.shadowMap.enabled = true;
    for (const mesh of Object.values(draws(material))) {
      mesh.receiveShadow = true;
      const fragment = fragmentWgslOf(renderer, shadowed(), mesh);
      // Where the pixel's texel lies on it, for the sun and for each lamp of the loop.
      expect(fragment).toMatch(/spritePivot/);
      expect(fragment).toMatch(/spriteRuns/);
      const taken = fragment.match(inputs) ?? [];
      expect(taken.length).toBeGreaterThan(8);
      expect(taken.length).toBeLessThanOrEqual(STAGE_VALUES);
    }
  });

  it('fit every device with all there is at once: a block world\'s lights, motion, see-through, decals and every map', () => {
    const renderer = worstRenderer();
    const scene = worstScene({ voxel: true });
    new SeeThroughView({ matrix: () => false, drawn: () => [], components: () => ({}), cameraTarget: () => null }, { ...SEE_THROUGH_DEFAULTS, enabled: true }).update(renderer, new THREE.PerspectiveCamera(), 0);
    const target = new RenderTarget(1, 1, { count: 2 });
    ['output', 'velocity'].forEach((name, i) => void (target.textures[i]!.name = name));
    renderer.setRenderTarget(target);
    renderer.setMRT(mrt({ output, velocity: motionVectorOutput() } as never));
    const linear = (): THREE.Texture => image(4, THREE.NoColorSpace);
    const material = new SpriteMaterials(new SpriteRows()).make({ color: linear(), normal: linear(), packed: linear(), emissive: image(), palette: image() }, 1);
    for (const mesh of Object.values(draws(decalVariant(material, new ProjectedDecals())))) {
      mesh.receiveShadow = true;
      const fragment = fragmentWgslOf(renderer, scene, mesh);
      const handed = [.../struct VaryingsStruct \{([^}]*)\}/.exec(wgslOf(renderer, scene, mesh))![1]!.matchAll(/@location\([^)]*\)(?: @interpolate\([^)]*\))? (\w+)/g)].map((m) => m[1]!);
      expect(handed).toEqual(expect.arrayContaining(['tlSunLit', 'tlSunCovered', 'spriteLast']));
      expect(handed.length, handed.join(' ')).toBeLessThanOrEqual(STAGE_VALUES);
      expect(fragment).toContain('front_facing');
      expect((fragment.match(/\bvar\s+\w+\s*:\s*texture_/g) ?? []).length).toBeLessThanOrEqual(LIT_TEXTURE_UNITS);
    }
  });

  it('mark what they draw in the alpha of the scene\'s colour, alone or with its motion', () => {
    const { together } = draws(new SpriteMaterials(new SpriteRows()).make({ color: image() }, 1));
    const renderer = wgslRenderer();
    // Its own mark, or the higher one, as its row says.
    const marked = new RegExp(`utput(?:\\.color)? = vec4<f32>\\( Output\\.xyz, \\( tsl_mod_float\\( .*spriteRuns\\.w.*, 2\\.0 \\) \\+ ${SPRITE_MARK}\\.0 \\) \\);`);
    expect(fragmentWgslOf(renderer, litScene(), together)).toMatch(marked);
    const target = new RenderTarget(1, 1, { count: 2 });
    ['output', 'velocity'].forEach((name, i) => void (target.textures[i]!.name = name));
    renderer.setRenderTarget(target);
    renderer.setMRT(mrt({ output, velocity: motionVectorOutput() } as never));
    expect(fragmentWgslOf(renderer, litScene(), together)).toMatch(marked);
    // Anything else opaque writes 1.
    expect(fragmentWgslOf(renderer, litScene(), new THREE.Mesh(new THREE.PlaneGeometry(), new MeshStandardNodeMaterial()))).not.toMatch(marked);
  });

  it('are taken off the ground of a block world straight up, whichever way they are turned, unless they stand still', () => {
    const renderer = worstRenderer();
    const { together } = draws(new SpriteMaterials(new SpriteRows()).make({ color: image() }, 1));
    together.receiveShadow = true;
    const program = wgslOf(renderer, worstScene({ voxel: true }), together);
    const upTo = (end: string): string => program.slice(program.indexOf('varyings.spriteRuns ='), program.indexOf(end));
    // Both reads of the field ask how the picture stands, after the stage that says so.
    const off = /if \([^\n]*varyings\.spriteRuns\.w[^\n]*> 1\.5 \) \) \{[^{}]*nodeVar\d+ = normalWorldGeometry;\s*\} else \{\s*nodeVar\d+ = vec3<f32>\( 0\.0, 1\.0, 0\.0 \);/g;
    expect(upTo('varyings.tlSunLit =').match(off)).toHaveLength(1);
    expect(upTo('varyings.tlSunCovered =').match(off)).toHaveLength(2);
  });

  it('take none of the contact shadows, which are marched from where a pixel is drawn', () => {
    const renderer = worstRenderer();
    const units = (mesh: THREE.Mesh, contact: boolean): number => {
      const scene = new THREE.Scene();
      const sun = new THREE.DirectionalLight();
      sun.castShadow = true;
      Object.assign(sun.shadow, { shadowNode: withContactShadows(shadow(sun as never, sun.shadow as never)) });
      scene.add(sun, sun.target, ...(contact ? [new ContactShadowsLight()] : []));
      mesh.receiveShadow = true;
      return (fragmentWgslOf(renderer, scene, mesh).match(/\bvar\s+\w+\s*:\s*texture_/g) ?? []).length;
    };
    const box = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    const { alone } = draws(new SpriteMaterials(new SpriteRows()).make({ color: image() }, 1));
    expect([units(box, true) - units(box, false), units(alone, true) - units(alone, false)]).toEqual([1, 0]);
  });

  it('throw none either: a march that comes behind one, in a game that has them, reads whose the depth is', () => {
    const camera = new THREE.PerspectiveCamera();
    const program = (sprites: boolean): string => {
      const scene = new THREE.Scene();
      const stage = buildContactShadows(wgslRenderer() as never, pass(scene, camera) as never, scene, new ContactShadowsLight(new ScreenSpaceOcclusion()), null, sprites);
      const material = new NodeMaterial();
      material.fragmentNode = vec4(stage.carried, 0, 0, 1) as never;
      return fragmentWgslOf(wgslRenderer(), new THREE.Scene(), new THREE.Mesh(new THREE.PlaneGeometry(), material));
    };
    const textures = (wgsl: string): number => (wgsl.match(/\bvar\s+\w+\s*:\s*texture_/g) ?? []).length;
    const [without, withThem] = [program(false), program(true)];
    expect([textures(without), textures(withThem)]).toEqual([1, 2]);
    // Read only where the depth there would throw one, each step on its own.
    expect(withThem.match(/\) \{\s*(nodeVar\d+) = textureSampleLevel\([^\n]*\s*if \( \( \1\.w > 1\.015625 \) \)/g)).toHaveLength(CONTACT_SHADOW_STEPS);
  });

  it('throw their shadows with one program, whatever sheet they are cut from', () => {
    const materials = new SpriteMaterials(new SpriteRows());
    const keys = Array.from({ length: 20 }, (_, i) => shadowKeyOf(draws(materials.make({ color: image(4 << (i % 3)) }, i)).together));
    expect(new Set(keys).size).toBe(1);
  });

  it('cast into what is kept of the sun\'s shadow where their object never moves, and keep all of it when they are cloned', () => {
    const material = new SpriteMaterials(new SpriteRows()).make({ color: image() }, 1);
    const { alone } = draws(material.clone());
    expect(isStaticCaster(alone)).toBe(false);
    alone.userData[STATIC_CASTER_KEY] = true;
    expect(isStaticCaster(alone)).toBe(true);
    const clone = alone.material as THREE.Material & { receivedShadowPositionNode?: unknown; wrapNode?: unknown };
    const own = material as THREE.Material & { receivedShadowPositionNode?: unknown; wrapNode?: unknown };
    expect([clone.receivedShadowPositionNode, clone.wrapNode, clone.userData[OWN_SHADOW_PLACE_KEY]]).toEqual([own.receivedShadowPositionNode, own.wrapNode, own.userData[OWN_SHADOW_PLACE_KEY]]);
    expect(clone.customProgramCacheKey()).toBe(own.customProgramCacheKey());
  });

  it('declare how far a picture comes from its object, by the object\'s scale', () => {
    const material = new SpriteMaterials(new SpriteRows()).make({ color: image() }, 2.5);
    const { alone } = draws(material);
    alone.scale.set(1, 3, 1);
    alone.updateMatrixWorld();
    expect(vertexReachOf(alone)).toBe(7.5);
  });
});
