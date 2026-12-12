/**
 * The far field's water on the page: a far change carrying a node's liquid rectangles (from a channel the far cache's
 * build makes of real cells) draws one quad a rectangle at the channel's surface in the liquid's look as the near
 * fluid shader reads it (its record's deep colour and roughness), a node of water and air only draws its surface and
 * no node draw, a removed node takes its water away, a record's change makes the water again in its new colour; the
 * program compiles (WebGPU), reading the near cover's level-0 chunks and lit without the light volume; each vertex
 * carries its corner's depth and the fluid's shallow colour and absorption, blended in the program by depth.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { chunkGrid, NEAR_LEVEL_NONE, createDenseChunk, farLiquidRects, FarLiquidTops, FloatingOrigin, localIndex, MATERIAL_BITS, SHADER_BORDER_CELLS, SHADER_READ_DEPTH_CELLS, shaderGridSide, SHAPE_FULL, VOXEL_ROLE, VOXEL_SIZE_M, WETNESS_MAX, type FarNodeDraw } from '@thirdlight/voxel';
import { litScene, wgslOf, wgslRenderer } from './test-wgsl';
import { voxelStandInLook } from './voxel-chunk-view';
import { VoxelFarView } from './voxel-far-mesh';
import { VoxelFluidLooks } from './voxel-liquid-draw';
import { VOLUME_READ_KEY } from './voxel-light-volume-layout';
import { createVoxelSurface } from './voxel-surface';

const grid = chunkGrid(32);
const WATER = 5;

/** A pond's channel at level 2: ground to row 3, water rows 4–5 over cells x 0–23, z 0–15 of chunk (0, 0, 0). */
function pond(): FarNodeDraw {
  const tops = new FarLiquidTops(grid, 0, 0, 128);
  const c = createDenseChunk(grid);
  for (let x = 0; x < 32; x++) for (let z = 0; z < 32; z++) for (let y = 0; y < 6; y++) {
    const i = localIndex(grid, x, y, z);
    const water = y >= 4 && x < 24 && z < 16;
    if (y >= 4 && !water) continue;
    c.role[i] = water ? VOXEL_ROLE.liquid : VOXEL_ROLE.terrain;
    c.shape[i] = SHAPE_FULL;
    c.material[i] = water ? WATER : 3;
  }
  tops.add(0, 0, 0, c);
  const [ch] = tops.channels(2);
  return { level: 2, nx: 0, ny: 0, nz: 0, liquid: farLiquidRects(ch!.channel) };
}

function farView(looks: VoxelFluidLooks): VoxelFarView {
  const surface = createVoxelSurface({ cellMetres: VOXEL_SIZE_M, side: shaderGridSide(grid.edge), border: SHADER_BORDER_CELLS, materialBits: MATERIAL_BITS, wetnessMax: WETNESS_MAX, readDepthCells: SHADER_READ_DEPTH_CELLS }, { look: voxelStandInLook, blendMetres: 0.25 });
  return new VoxelFarView({ grid, origin: new FloatingOrigin({ grid, rebaseDistanceM: 512, origin: { x: 0, y: 0, z: 0 } }), surface, liquidLook: (id) => looks.farLook(id) });
}

describe('the far water', () => {
  it("draws a node's surface in its liquid's look, alone where the node holds only water, and takes it away with the node", () => {
    const looks = new VoxelFluidLooks(null, () => 0x123456, false);
    looks.setRecords([{ materialId: 'water', shader: 'standard', params: { color: '#2a5fc0', roughness: 0.2 }, voxel: { id: WATER, use: 'liquid' } } as never]);
    const v = farView(looks);
    const node = pond();
    v.apply({ added: [node], removed: [] }, undefined);
    expect(v.media.liquid!.nodes).toBe(1);
    expect(v.media.liquid!.quads).toBe(1);
    expect(v.nodes, 'no node draw for a node of water and air').toBe(0);
    const mesh = v.media.liquid!.root.children[0] as THREE.Mesh;
    const pos = mesh.geometry.getAttribute('position');
    // The surface 6 cells up (3 m), over 6 by 4 columns of 2 m (cells 0–23 by 0–15), drawn as the rectangles come (their
    // bank strips are the far brick job's, `@thirdlight/voxel` far-liquid-build.ts).
    const ys = new Set<number>();
    const xs: number[] = [];
    const zs: number[] = [];
    for (let i = 0; i < pos.count; i++) {
      ys.add(pos.getY(i));
      xs.push(pos.getX(i));
      zs.push(pos.getZ(i));
    }
    expect([...ys]).toEqual([3]);
    expect([Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)]).toEqual([0, 12, 0, 8]);
    const look = mesh.geometry.getAttribute('farLiquidLook');
    const want = new THREE.Color('#2a5fc0');
    expect([look.getX(0), look.getY(0), look.getZ(0), look.getW(0)].map((n) => +n.toFixed(4))).toEqual([want.r, want.g, want.b, 0.2].map((n) => +n.toFixed(4)));
    // Ground to row 3 under water to row 5: every corner 1 m deep, in the record's shallow colour and absorption.
    const depth = mesh.geometry.getAttribute('farLiquidDepth');
    expect(Array.from({ length: depth.count }, (_, i) => depth.getX(i))).toEqual([1, 1, 1, 1]);
    const shallow = mesh.geometry.getAttribute('farLiquidShallow');
    const fluid = looks.farLook(WATER);
    expect([shallow.getX(0), shallow.getY(0), shallow.getZ(0), shallow.getW(0)].map((n) => +n.toFixed(4))).toEqual([fluid.shallow.r, fluid.shallow.g, fluid.shallow.b, fluid.absorption].map((n) => +n.toFixed(4)));
    expect(fluid.absorption).toBeGreaterThan(0);
    expect((mesh.material as THREE.Material).userData[VOLUME_READ_KEY]).toBe(false);
    // The record's colour changes: the water is made again in it.
    looks.setRecords([{ materialId: 'water', shader: 'standard', params: { color: '#ff0000', roughness: 0.2 }, voxel: { id: WATER, use: 'liquid' } } as never]);
    v.media.liquid!.relook();
    const again = (v.media.liquid!.root.children[0] as THREE.Mesh).geometry.getAttribute('farLiquidLook');
    expect(again.getX(0)).toBeCloseTo(1, 5);
    v.apply({ added: [], removed: [{ level: 2, nx: 0, ny: 0, nz: 0 }] }, undefined);
    expect(v.media.liquid!.nodes).toBe(0);
    expect(v.media.liquid!.root.children.length).toBe(0);
    expect(v.media.liquid!.bytes).toBe(0);
    v.dispose();
  });

  it("compiles for WebGPU: lit, its depth the far draws', hidden in the near field's level-0 chunks", () => {
    const looks = new VoxelFluidLooks(null, () => 0x2a5fc0, false);
    const v = farView(looks);
    v.apply({ added: [pond()], removed: [] }, { min: [0, 0, 0], size: [2, 1, 2], cells: new Uint8Array(4), levels: Uint8Array.of(0, NEAR_LEVEL_NONE, NEAR_LEVEL_NONE, NEAR_LEVEL_NONE) });
    const scene = litScene();
    const mesh = v.media.liquid!.root.children[0] as THREE.Mesh;
    scene.add(v.root);
    const wgsl = wgslOf(wgslRenderer(), scene, mesh);
    expect(wgsl).toContain('farLiquidLook');
    expect(wgsl, 'the shallow-to-deep blend by depth').toContain('farLiquidDepth');
    expect(wgsl).toContain('exp(');
    expect(wgsl).toContain('texture_3d');
    expect(wgsl).toContain('discard');
    v.dispose();
  });
});
