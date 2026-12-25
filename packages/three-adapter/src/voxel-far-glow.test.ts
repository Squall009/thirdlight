/**
 * The far glow palette and its table: every material's glow by the light volume's rule (glow colour × strength × the
 * mean of what its glow draws), read by a look word whatever its wetness, 0 for a material that does not glow; the
 * table sends a palette to the GPU only when a value changed; the far view asks for its palette again when the
 * means the glows read change, and its draws read the glow (the shade, the far meshes).
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { chunkGrid, FAR_GLOW_MATERIALS, FAR_VERTEX_BYTES, farGlowOf, FloatingOrigin, MATERIAL_BITS, SHADER_BORDER_CELLS, SHADER_READ_DEPTH_CELLS, shaderGridSide, VOXEL_SIZE_M, WETNESS_MAX } from '@thirdlight/voxel';

import { FAR_GLOW_TABLE_BYTES, FarGlowTable, farGlowPalette } from './voxel-far-glow';
import { VoxelFarView } from './voxel-far-mesh';
import { voxelStandInLook } from './voxel-chunk-view';
import { voxelRecordLooks, type VoxelLookRecord } from './voxel-material-looks';
import type { VoxelGridRenderer } from './voxel-grid-store';
import { createVoxelSurface } from './voxel-surface';
import { fragmentWgslOf, wgslRenderer } from './test-wgsl';

const LAMP = 5;
const STONE = 6;
const DIM = 7;
const RECORDS: VoxelLookRecord[] = [
  { materialId: 'lamp', shader: 'standard', params: { color: '#ffffff', emissive: '#ff8000', emissiveIntensity: 4 }, voxel: { id: LAMP, use: 'construction' } },
  { materialId: 'stone', shader: 'standard', params: { color: '#808080' }, voxel: { id: STONE, use: 'construction' } },
  // A glow colour with no strength: dark.
  { materialId: 'dim', shader: 'standard', params: { emissive: '#ffffff', emissiveIntensity: 0 }, voxel: { id: DIM, use: 'construction' } },
];

describe('the far glow', () => {
  it('gives a glowing material its glow (the volume\'s rule) by look word, a dark one 0, and the mask\'s mean where the means are known', () => {
    const look = voxelRecordLooks(RECORDS, voxelStandInLook);
    const flat = farGlowPalette(look, null);
    expect(flat.length).toBe(FAR_GLOW_MATERIALS * 3);
    const orange = new THREE.Color().setHex(0xff8000);
    // No set: the glow colour × strength × the flat colour (white), glowing whole.
    const lamp = farGlowOf(flat, LAMP);
    [orange.r * 4, orange.g * 4, orange.b * 4].forEach((v, k) => expect(lamp[k]).toBeCloseTo(v, 5));
    // Any wetness of the word: the same glow (one value a material, as the volume's).
    expect(farGlowOf(flat, LAMP | (3 << MATERIAL_BITS))).toEqual(lamp);
    expect(farGlowOf(flat, STONE)).toEqual([0, 0, 0]);
    expect(farGlowOf(flat, DIM)).toEqual([0, 0, 0]);
    let glowing = 0;
    for (let m = 0; m < FAR_GLOW_MATERIALS; m++) if (flat[m * 3]! + flat[m * 3 + 1]! + flat[m * 3 + 2]! > 0) glowing++;
    expect(glowing).toBe(1);
    // A wall set whose colour × mask means half its colour's: the glow follows what it draws.
    const masked = farGlowPalette(look, new Map([[LAMP, [[0.8, 0.6, 0.4, 0.4, 0.3, 0.2], null, null] as const]]));
    const m = farGlowOf(masked, LAMP);
    [orange.r * 4 * 0.4, orange.g * 4 * 0.3, orange.b * 4 * 0.2].forEach((v, k) => expect(m[k]).toBeCloseTo(v, 5));
  });

  it('sends a palette to the GPU only when a value changed', () => {
    const t = new FarGlowTable();
    expect(t.bytes).toBe(FAR_GLOW_TABLE_BYTES);
    const p = new Float32Array(FAR_GLOW_MATERIALS * 3);
    expect(t.set(p)).toBe(false);
    p[LAMP * 3] = 2;
    expect(t.set(p)).toBe(true);
    expect(t.set(new Float32Array(p))).toBe(false);
    expect(t.writes).toBe(1);
    t.dispose();
  });

  it('is drawn unlit by the far meshes from the table, and the far view asks for its palette again when the glows\' means change', () => {
    const grid = chunkGrid(32);
    const surface = createVoxelSurface({ cellMetres: VOXEL_SIZE_M, side: shaderGridSide(grid.edge), border: SHADER_BORDER_CELLS, materialBits: MATERIAL_BITS, wetnessMax: WETNESS_MAX, readDepthCells: SHADER_READ_DEPTH_CELLS }, { look: voxelRecordLooks(RECORDS, voxelStandInLook), blendMetres: 0.25 });
    let asked = 0;
    const renderer = { initTexture: () => undefined, copyTextureToTexture: () => undefined } as unknown as VoxelGridRenderer;
    const v = new VoxelFarView({ grid, origin: new FloatingOrigin({ grid }), surface, renderer, glows: () => (asked++, new Float32Array(FAR_GLOW_MATERIALS * 3)) });
    v.apply({ added: [{ level: 2, nx: 0, ny: 0, nz: 0, mesh: { vertexCount: 3, vertices: new Uint8Array(3 * FAR_VERTEX_BYTES), indices: new Uint16Array([0, 1, 2]), skirtTriangles: 0 } }], removed: [] }, undefined);
    const mesh = v.root.children.find((c) => (c as THREE.Mesh).isMesh === true) as THREE.Mesh;
    const material = mesh.material as THREE.Material & { emissiveNode: unknown };
    expect(material.emissiveNode).not.toBeNull();
    const scene = new THREE.Scene();
    scene.add(v.root);
    expect(fragmentWgslOf(wgslRenderer(), scene, mesh)).toMatch(/emissive/i);
    // Not drawn yet: the glows are read at the palette's first draw (after a far draw's frame).
    const palette = (v as unknown as { palette: { stale: boolean; drawnAt: number } }).palette;
    expect(palette.stale).toBe(true);
    palette.drawnAt = surface.tableUploads;
    expect(palette.stale).toBe(false);
    v.glowChanged();
    expect(palette.stale).toBe(true);
    expect(asked).toBe(0);
    v.dispose();
  });
});
