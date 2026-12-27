/**
 * The voxel material table's storage buffer: the table's floats first as their bits, then each crack layer's bytes
 * four to a little-endian word, so the shader's index (entry, component, byte) of a crack texel finds the layer's
 * byte; a new crack list keeps the table's floats; the program binds no texture for either.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { CRACK_TEXELS, engineCrackTexels } from './voxel-crack-texture';
import { VoxelMaterialTable } from './voxel-material-table';
import { fragmentWgslOf, litScene, wgslRenderer } from './test-wgsl';
import * as TSL from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';

const ENTRIES = 64 * 320;

/** A crack texel of the buffer as the shader takes it apart: entry, component, byte. */
function crackAt(words: Uint32Array, layer: number, x: number, y: number): number {
  const at = y * CRACK_TEXELS + x;
  const entry = ENTRIES + layer * ((CRACK_TEXELS * CRACK_TEXELS) / 16) + (at >> 4);
  const word = words[entry * 4 + ((at >> 2) & 3)]!;
  return (word >>> (8 * (at & 3))) & 255;
}

const wordsOf = (t: VoxelMaterialTable): Uint32Array => (t as unknown as { words: Uint32Array }).words;

describe('the voxel material table buffer', () => {
  it('holds the table as float bits and every crack layer\'s bytes where the read finds them, through a new crack list', () => {
    const t = new VoxelMaterialTable(ENTRIES);
    t.data.set([0.25, -1, 3.5, 1e-3], 7 * 4);
    t.upload();
    expect(new Float32Array(wordsOf(t).buffer, 0, ENTRIES * 4).subarray(28, 32)).toEqual(new Float32Array([0.25, -1, 3.5, 1e-3]));
    const engine = engineCrackTexels();
    for (const [x, y] of [[0, 0], [3, 0], [4, 1], [511, 511], [130, 77]] as const) expect(crackAt(wordsOf(t), 0, x, y)).toBe(engine[y * CRACK_TEXELS + x]);
    const kit = new Uint8Array(CRACK_TEXELS * CRACK_TEXELS).map((_, i) => (i * 37) & 255);
    t.setCracks([kit]);
    expect(t.crackLayers).toBe(2);
    expect(t.bytes).toBe(ENTRIES * 16 + 2 * CRACK_TEXELS * CRACK_TEXELS);
    for (const [x, y] of [[0, 0], [1, 0], [2, 0], [3, 0], [5, 9], [511, 0], [0, 511]] as const) {
      expect(crackAt(wordsOf(t), 1, x, y)).toBe(kit[y * CRACK_TEXELS + x]);
      expect(crackAt(wordsOf(t), 0, x, y)).toBe(engine[y * CRACK_TEXELS + x]);
    }
    expect(new Float32Array(wordsOf(t).buffer, 0, ENTRIES * 4).subarray(28, 32)).toEqual(new Float32Array([0.25, -1, 3.5, 1e-3]));
  });

  it('is read from a read-only storage buffer in the fragment stage: no texture bound', () => {
    const t = new VoxelMaterialTable(ENTRIES);
    const m = new MeshStandardNodeMaterial();
    const id = TSL.int(TSL.positionWorld.x);
    m.colorNode = TSL.vec4(t.look(id).xyz.add(TSL.vec3(t.crackShown(TSL.positionWorld.xz, TSL.int(0), TSL.float(0.5)))), 1);
    const wgsl = fragmentWgslOf(wgslRenderer(), litScene(), new THREE.Mesh(new THREE.BoxGeometry(), m));
    const plain = fragmentWgslOf(wgslRenderer(), litScene(), new THREE.Mesh(new THREE.BoxGeometry(), new MeshStandardNodeMaterial()));
    const textures = (s: string): number => (s.match(/:\s*texture_\w+/g) ?? []).length;
    expect(textures(wgsl)).toBe(textures(plain));
    expect(wgsl).toMatch(/var<storage, read>[^\n]*\n?/);
    expect(wgsl).toMatch(/array<\s*vec4<u32>\s*>/);
  });

  it("an upload names the table's words alone as the buffer's update range: not the crack layers after them", () => {
    // three's WebGPU backend writes only an attribute's update ranges when it has any (`updateRanges`, public since
    // r159; WebGPUAttributeUtils.updateAttribute in r187), and clears them after the write.
    const t = new VoxelMaterialTable(ENTRIES);
    t.setCracks([new Uint8Array(CRACK_TEXELS * CRACK_TEXELS)]);
    const attribute = (t as unknown as { attribute: THREE.BufferAttribute }).attribute;
    const version = attribute.version;
    t.data[5] = 2;
    t.upload();
    expect(attribute.updateRanges).toEqual([{ start: 0, count: ENTRIES * 4 }]);
    expect(attribute.version).toBe(version + 1);
    expect(attribute.array.length).toBe(ENTRIES * 4 + (2 * CRACK_TEXELS * CRACK_TEXELS) / 4);
    // Uploaded twice before a draw: still the one range.
    t.upload();
    expect(attribute.updateRanges).toEqual([{ start: 0, count: ENTRIES * 4 }]);
  });
});
