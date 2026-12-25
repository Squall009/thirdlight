import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { createAttributeInstancedMesh } from './attribute-instancing';
import { graphBankOf } from './graph-share';
import { SpriteMaterials } from './sprite-material';
import { SPRITE_ROW_KEY, SpriteRows } from './sprite-rows';
import { fragmentWgslOf, glslRenderer, litScene, wgslOf, wgslRenderer } from './test-wgsl';
import { vertexReachOf } from './vertex-reach';

function image(edge = 4, colorSpace: string = THREE.SRGBColorSpace): THREE.Texture {
  const t = new THREE.DataTexture(new Uint8Array(edge * edge * 4), edge, edge);
  t.colorSpace = colorSpace;
  return t;
}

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

  it('declare how far a picture comes from its object, by the object\'s scale', () => {
    const material = new SpriteMaterials(new SpriteRows()).make({ color: image() }, 2.5);
    const { alone } = draws(material);
    alone.scale.set(1, 3, 1);
    alone.updateMatrixWorld();
    expect(vertexReachOf(alone)).toBe(7.5);
  });
});
