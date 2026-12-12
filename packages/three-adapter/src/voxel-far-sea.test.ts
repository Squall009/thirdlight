/**
 * The sea past the far nodes on the page: a far change carrying the world's sea draws its gap rectangles and four
 * quads round the mask's box to the far draws' reach, flat at the sea's level exactly, in the far water's own geometry
 * and program (its look, deep: no bed), never over the box; a far node's rectangle of the sea's liquid within one
 * height step of the level is drawn at it, another liquid's or one further off as stored; a world with no sea draws
 * nothing new, and a sea gone takes its quads away; the program that draws it is the far water's, hidden where the
 * near field draws level 0 (a gap column beside the camera).
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { chunkGrid, FAR_LIQUID_DEPTH_NONE, FAR_LIQUID_DEPTH_STEP_M, FAR_LIQUID_HEIGHT_STEPS, FAR_LIQUID_RECT_FIELDS, FloatingOrigin, MATERIAL_BITS, NEAR_LEVEL_NONE, SHADER_BORDER_CELLS, SHADER_READ_DEPTH_CELLS, shaderGridSide, VOXEL_SIZE_M, WETNESS_MAX, type FarSeaWire } from '@thirdlight/voxel';
import { FAR_DEPTH_MAX_M } from './far-depth';
import { litScene, wgslOf, wgslRenderer } from './test-wgsl';
import { voxelStandInLook } from './voxel-chunk-view';
import { VoxelFarView } from './voxel-far-mesh';
import { farSeaParts } from './voxel-far-sea';
import { VoxelFluidLooks } from './voxel-liquid-draw';
import { createVoxelSurface } from './voxel-surface';

const grid = chunkGrid(32);
const SEA = 5;
const LAKE = 6;

/** A 512 m × 256 m box (2 m columns from (−128, 0)) with one gap of 10 × 4 columns, at 21.3 m. */
const sea: FarSeaWire = { material: SEA, levelM: 21.3, box: [-128, 0, 256, 128], gaps: Uint16Array.of(130, 20, 140, 24) };

function farView(): { view: VoxelFarView; looks: VoxelFluidLooks } {
  const looks = new VoxelFluidLooks(null, () => 0x2a5fc0, false);
  const surface = createVoxelSurface({ cellMetres: VOXEL_SIZE_M, side: shaderGridSide(grid.edge), border: SHADER_BORDER_CELLS, materialBits: MATERIAL_BITS, wetnessMax: WETNESS_MAX, readDepthCells: SHADER_READ_DEPTH_CELLS }, { look: voxelStandInLook, blendMetres: 0.25 });
  return { view: new VoxelFarView({ grid, origin: new FloatingOrigin({ grid, rebaseDistanceM: 512, origin: { x: 0, y: 0, z: 0 } }), surface, liquidLook: (id) => looks.farLook(id) }), looks };
}

/** Each quad of a mesh as [x0, z0, x1, z1, y] in metres (world: the mesh is placed at the origin's corner). */
function quadsOf(mesh: THREE.Mesh): number[][] {
  const pos = mesh.geometry.getAttribute('position');
  const out: number[][] = [];
  for (let v = 0; v < pos.count; v += 4) {
    const xs = [0, 1, 2, 3].map((i) => pos.getX(v + i) + mesh.position.x);
    const zs = [0, 1, 2, 3].map((i) => pos.getZ(v + i) + mesh.position.z);
    out.push([Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs), pos.getY(v) + mesh.position.y]);
  }
  return out;
}

describe('the sea past the far nodes', () => {
  it('lays the gap and four quads round the box out to the reach, never over the box', () => {
    const parts = farSeaParts(grid, sea);
    const area = (l: number, r: Uint16Array): number => {
      let a = 0;
      for (let i = 0; i < r.length; i += FAR_LIQUID_RECT_FIELDS) a += (r[i + 2]! - r[i]!) * (r[i + 3]! - r[i + 1]!) * (2 ** l * VOXEL_SIZE_M) ** 2;
      return a;
    };
    expect(parts.length).toBe(2);
    expect(area(parts[0]!.level, parts[0]!.rects), 'the gap: 10 × 4 columns of 2 m').toBe(40 * 4);
    const outer = parts[1]!;
    const reach = Math.ceil(FAR_DEPTH_MAX_M / (2 ** outer.level * VOXEL_SIZE_M)) * 2 ** outer.level * VOXEL_SIZE_M;
    expect(area(outer.level, outer.rects), 'the reach round the box, less the box').toBe((512 + 2 * reach) * (256 + 2 * reach) - 512 * 256);
    expect(outer.rects.length / FAR_LIQUID_RECT_FIELDS).toBe(4);
  });

  it('draws the sea at its level in the far water, deep; snaps far rectangles of its liquid within a step; goes with the sea', () => {
    const { view } = farView();
    const water = view.media.liquid!;
    view.apply({ added: [], removed: [] }, undefined);
    expect(water.quads, 'no sea: nothing drawn').toBe(0);
    // Far node (level 6, 32 m cells: a step of 4 m) with three rectangles: the sea's 2 m under the level, the sea's
    // 5 m under it, and a lake's 2 m under it.
    const cell = 2 ** 6 * VOXEL_SIZE_M;
    const eighths = (y: number): number => Math.round((y / cell) * FAR_LIQUID_HEIGHT_STEPS);
    const deep = FAR_LIQUID_DEPTH_NONE | (FAR_LIQUID_DEPTH_NONE << 8);
    const node = { level: 6, nx: 0, ny: 0, nz: 0, liquid: Uint16Array.of(0, 0, 4, 4, eighths(sea.levelM - 2), SEA, deep, deep, 4, 0, 8, 4, eighths(sea.levelM - 5), SEA, deep, deep, 8, 0, 12, 4, eighths(sea.levelM - 2), LAKE, deep, deep) };
    view.apply({ added: [node], removed: [], sea }, undefined);
    expect(water.nodes, 'the sea is no far node').toBe(1);
    expect(water.seaQuads).toBe(5);
    expect(view.media.sea!.quads).toBe(5);
    const meshes = water.root.children as THREE.Mesh[];
    const seaMeshes = meshes.filter((m) => m.name.includes('sea:'));
    const nodeMesh = meshes.find((m) => !m.name.includes('sea:'))!;
    expect(seaMeshes.length).toBe(2);
    for (const m of seaMeshes) {
      expect(m.material, 'one program for far water and the sea').toBe(nodeMesh.material);
      for (const q of quadsOf(m)) expect(q[4]).toBeCloseTo(sea.levelM, 5);
      const depth = m.geometry.getAttribute('farLiquidDepth');
      for (let i = 0; i < depth.count; i++) expect(depth.getX(i)).toBe(FAR_LIQUID_DEPTH_NONE * FAR_LIQUID_DEPTH_STEP_M);
    }
    // No outer quad over the box (−256 … 256 m by 0 … 256 m); the gap inside it.
    for (const q of quadsOf(seaMeshes.find((m) => quadsOf(m).length === 4)!)) {
      const inside = q[0]! < 256 && q[2]! > -256 && q[1]! < 256 && q[3]! > 0;
      expect(inside, `quad ${q.join(', ')}`).toBe(false);
    }
    expect(quadsOf(seaMeshes.find((m) => quadsOf(m).length === 1)!)[0]!.slice(0, 4)).toEqual([4, 40, 24, 48]);
    const ys = quadsOf(nodeMesh).map((q) => q[4]!);
    expect(ys[0], 'the sea a step under: at the level').toBeCloseTo(sea.levelM, 5);
    expect(ys[1], 'the sea more than a step under: as stored').toBeCloseTo((eighths(sea.levelM - 5) / FAR_LIQUID_HEIGHT_STEPS) * cell, 5);
    expect(ys[2], 'another liquid: as stored').toBeCloseTo((eighths(sea.levelM - 2) / FAR_LIQUID_HEIGHT_STEPS) * cell, 5);
    // The sea goes: its quads go, the node's rectangle is drawn as stored again.
    view.apply({ added: [], removed: [], sea: null }, undefined);
    expect(water.seaQuads).toBe(0);
    expect(water.root.children.length).toBe(1);
    expect(quadsOf(water.root.children[0] as THREE.Mesh)[0]![4]).toBeCloseTo((eighths(sea.levelM - 2) / FAR_LIQUID_HEIGHT_STEPS) * cell, 5);
    view.dispose();
  });

  it('compiles as the far water: hidden where the near field draws level 0 (a gap column beside the camera)', () => {
    const { view } = farView();
    // The near field draws level 0 in the chunk over the gap's corner, by the camera.
    view.apply({ added: [], removed: [], sea }, { min: [0, 0, 80], size: [2, 1, 2], cells: new Uint8Array(4), levels: Uint8Array.of(0, NEAR_LEVEL_NONE, NEAR_LEVEL_NONE, NEAR_LEVEL_NONE) });
    const scene = litScene();
    scene.add(view.root);
    const mesh = view.media.liquid!.root.children[0] as THREE.Mesh;
    const wgsl = wgslOf(wgslRenderer(), scene, mesh);
    expect(wgsl).toContain('farLiquidDepth');
    expect(wgsl).toContain('texture_3d');
    expect(wgsl).toContain('discard');
    view.dispose();
  });
});
