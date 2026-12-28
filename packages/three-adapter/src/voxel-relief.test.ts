/**
 * Heights as the voxel surface's programs read them: a texture set's from the array that carries them, at a level the
 * asker names, for the carving, and from the quarter array for a far set; the debug patterns' from the test heights,
 * which bend their lighting normal. And the test heights themselves: deterministic, tileable, using the 0–1 range.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { describe, expect, it } from 'vitest';
import { MATERIAL_BITS, SHADER_BORDER_CELLS, SHADER_READ_DEPTH_CELLS, shaderGridSide, VOXEL_SIZE_M, WETNESS_MAX } from '@thirdlight/voxel';

import type { N } from './effects-tsl';
import { fragmentWgslOf, litScene, settle, wgslRenderer } from './test-wgsl';
import { voxelStandInLook } from './voxel-chunk-view';
import { RELIEF_TEST_LAYERS, RELIEF_TEST_MAX_DEPTH_M, reliefTestHeights, voxelTestRelief } from './voxel-relief';
import { createVoxelSurface, VOXEL_SURFACE_KEY, type VoxelMaterialLook } from './voxel-surface';
import { textureHeightAt, textureSetAt, type TextureSetPoint, type TextureSetSource } from './voxel-surface-sets';

const LAYOUT = { cellMetres: VOXEL_SIZE_M, side: shaderGridSide(32), border: SHADER_BORDER_CELLS, materialBits: MATERIAL_BITS, wetnessMax: WETNESS_MAX, readDepthCells: SHADER_READ_DEPTH_CELLS };
/** Small height layers: the program does not depend on their size. */
const SIZE = 16;
const heights = { size: SIZE, layers: RELIEF_TEST_LAYERS.map((_, k) => new Uint8Array(SIZE * SIZE).fill(40 * k)) };
const look = (m: number): VoxelMaterialLook => {
  const r = voxelTestRelief(m);
  return { ...voxelStandInLook(m), ...(r === null ? {} : { heightDepthMetres: r.depthMetres, testHeightLayer: r.layer }) };
};

describe('the heights a voxel surface\'s programs read', () => {
  it("are a texture set's from the full albedo array's A alone, at the level asked for, and a far set's albedo and height from the quarter array alone (no normal or ORM array)", () => {
    const TSL: N = TSLTyped;
    const array = (name: string): THREE.DataArrayTexture => Object.assign(new THREE.DataArrayTexture(new Uint8Array(8), 1, 1, 2), { name });
    const src: TextureSetSource = { maps: { albedo: TSL.texture(array('albedo')), normal: TSL.texture(array('normal')), orm: TSL.texture(array('orm')), quarter: TSL.texture(array('quarter')) }, look: () => TSL.vec4(0, 0, 0, 0), matMask: 2 ** MATERIAL_BITS };
    const at: TextureSetPoint = { n: TSL.vec3(0, 1, 0), gn: TSL.vec3(0, 1, 0), p: TSL.vec3(0, 0, 0), dp: [TSL.vec3(0, 0, 0), TSL.vec3(0, 0, 0)], gu: TSL.float(0), gv: TSL.float(0), bn: TSL.vec3(0, 1, 0) };
    const reads = (node: N): N[] => {
      const found = new Set<N>();
      node.traverse((x: N) => x.isTextureNode === true && found.add(x));
      return [...found];
    };
    // The arrays a node graph samples (the names of the textures behind its texture nodes).
    const sampled = (node: N): string[] => [...new Set(reads(node).map((x) => x.value.name as string))].sort();
    for (const m of [1, 2 ** MATERIAL_BITS + 1]) {
      // The near set picks its class in a branch (built inside a program's function); the far read has no branch.
      const far = textureSetAt(src, TSL.float(m), at, 'blend', undefined, 'albedo');
      expect(sampled(far.height)).toEqual(['quarter']);
      expect(sampled(far.albedo)).toEqual(['quarter']);
      expect(sampled(far.normal)).toEqual([]);
      expect(sampled(far.orm)).toEqual([]);
      const near = textureHeightAt(src, TSL.float(m), at, TSL.float(2));
      expect(sampled(near)).toEqual(['albedo']);
      // Every sample of it (a graph names the array's own node too).
      const samples = reads(near).filter((x) => x !== src.maps.albedo);
      expect(samples.length).toBeGreaterThan(0);
      for (const x of samples) expect([x.levelNode != null, x.gradNode ?? null]).toEqual([true, null]);
    }
  });

  it('bend the debug patterns\' lighting normal, and tell how deep a surface may be carved', async () => {
    await settle();
    const program = (withHeights: boolean): string => {
      const surface = createVoxelSurface(LAYOUT, { look, blendMetres: 0.25, patterns: true, ...(withHeights ? { heights } : {}) });
      expect(surface.reliefDepthM).toBe(withHeights ? RELIEF_TEST_MAX_DEPTH_M : 0);
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(), surface.material);
      mesh.userData[VOXEL_SURFACE_KEY] = surface.objectValues();
      return fragmentWgslOf(wgslRenderer(), litScene().add(mesh) as THREE.Scene, mesh);
    };
    const derivatives = (wgsl: string): number => (wgsl.match(/\bdpdx\b/g) ?? []).length;
    expect(derivatives(program(true))).toBeGreaterThan(derivatives(program(false)));
  });

  it('are refused where a look names a test layer they lack, or a negative depth', () => {
    expect(() => createVoxelSurface(LAYOUT, { look: () => ({ colour: 0, pattern: 0, testHeightLayer: 9 }), blendMetres: 0.25, patterns: true, heights })).toThrow(/relief layer 9/);
    expect(() => createVoxelSurface(LAYOUT, { look: () => ({ colour: 0, pattern: 0, heightDepthMetres: -0.01 }), blendMetres: 0.25 })).toThrow(/height depth/);
  });
});

describe('the relief test heights', () => {
  it('are five deterministic, tileable layers using the 0–1 range (rows and joints where the material has them)', () => {
    const size = 256;
    const a = reliefTestHeights(size);
    const b = reliefTestHeights(size);
    expect(a.length).toBe(RELIEF_TEST_LAYERS.length);
    for (let k = 0; k < a.length; k++) {
      const l = a[k]!;
      expect(l.length).toBe(size * size);
      expect(l.every((v, i) => v === b[k]![i]), RELIEF_TEST_LAYERS[k]).toBe(true);
      let lo = 255;
      let hi = 0;
      for (const v of l) {
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
      expect(hi - lo, RELIEF_TEST_LAYERS[k]).toBeGreaterThan(120);
      // Tileable: the last column runs on into the first (and the last row into the first) as any two neighbours do.
      let wrap = 0;
      let inner = 0;
      for (let y = 0; y < size; y++) {
        wrap += Math.abs(l[y * size + size - 1]! - l[y * size]!);
        inner += Math.abs(l[y * size + size / 2]! - l[y * size + size / 2 - 1]!);
      }
      for (let x = 0; x < size; x++) {
        wrap += Math.abs(l[(size - 1) * size + x]! - l[x]!);
        inner += Math.abs(l[(size / 2) * size + x]! - l[(size / 2 - 1) * size + x]!);
      }
      expect(wrap, RELIEF_TEST_LAYERS[k]).toBeLessThan(inner * 2.5 + size * 4);
    }
  });
});
