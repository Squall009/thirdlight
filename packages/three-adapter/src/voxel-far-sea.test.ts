/**
 * The sea past the far nodes on the page: a far change carrying the world's sea draws its gap rectangles and rings of
 * rectangles round the mask's box to the far draws' reach, small near the box and larger farther off, flat at the sea's
 * level exactly, in the far water's own buffer and draws (deep: no bed), never over the box; a far node's rectangle of the sea's liquid within one height step of
 * the level is drawn at it, another liquid's or one further off as stored; a world with no sea draws nothing new, and
 * a sea gone takes its quads away; its rectangles reach past the camera's far plane and keep their draw.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { chunkGrid, FAR_LIQUID_DEPTH_NONE, FAR_LIQUID_HEIGHT_STEPS, FAR_LIQUID_RECT_FIELDS, FloatingOrigin, MATERIAL_BITS, SHADER_BORDER_CELLS, SHADER_READ_DEPTH_CELLS, shaderGridSide, VOXEL_SIZE_M, WETNESS_MAX, type FarSeaWire } from '@thirdlight/voxel';
import { FAR_DEPTH_MAX_M } from './far-depth';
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
  return { view: new VoxelFarView({ grid, origin: new FloatingOrigin({ grid, rebaseDistanceM: 512, origin: { x: 0, y: 0, z: 0 } }), surface, liquids: looks }), looks };
}

/** Each rectangle a mesh draws as [x0, z0, x1, z1, y] in metres (world: the mesh is placed at the origin's corner). */
function quadsOf(mesh: THREE.Mesh): number[][] {
  const g = mesh.geometry as THREE.InstancedBufferGeometry;
  const area = g.getAttribute('farLiquidArea');
  const lie = g.getAttribute('farLiquidLie');
  const p = mesh.position;
  return Array.from({ length: g.instanceCount }, (_, i) => [area.getX(i) + p.x, area.getY(i) + p.z, area.getZ(i) + p.x, area.getW(i) + p.z, lie.getX(i) + p.y]);
}

/** A liquid's first draw (its parts draw one buffer). */
const waterOf = (view: VoxelFarView, id: number): THREE.Mesh => (view.media.liquid!.root.children as THREE.Mesh[]).find((m) => m.name.includes(` ${id} `))!;

describe('the sea past the far nodes', () => {
  it('lays the gap and rings of rectangles round the box out to the reach, each about as large as it is far from it', () => {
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
    const cell = 2 ** outer.level * VOXEL_SIZE_M;
    const at = [outer.node.nx, outer.node.nz].map((n) => n * grid.edge * cell);
    const n = outer.rects.length / FAR_LIQUID_RECT_FIELDS;
    expect(n, 'a hundred or so, whatever the reach').toBeLessThan(150);
    for (let i = 0; i < n; i++) {
      const [x0, z0, x1, z1] = [0, 1, 2, 3].map((k) => outer.rects[i * FAR_LIQUID_RECT_FIELDS + k]! * cell + at[k % 2]!) as [number, number, number, number];
      // The box: −256 … 256 m by 0 … 256 m.
      const off = Math.max(-256 - x1, x0 - 256, -z1, z0 - 256);
      expect(off, `rectangle ${[x0, z0, x1, z1].join(', ')} over the box`).toBeGreaterThanOrEqual(0);
      expect(Math.max(x1 - x0, z1 - z0), `rectangle ${[x0, z0, x1, z1].join(', ')}, ${off} m off the box`).toBeLessThanOrEqual(1.5 * (off + 256));
    }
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
    const laid = farSeaParts(grid, sea).reduce((n, p) => n + p.rects.length / FAR_LIQUID_RECT_FIELDS, 0);
    expect(water.seaQuads).toBe(laid);
    expect(view.media.sea!.quads).toBe(laid);
    // Two liquids, two parts each: the sea past the far nodes is drawn with the far nodes' water of its liquid.
    expect(water.root.children.length).toBe(4);
    const quads = quadsOf(waterOf(view, SEA));
    expect(quads.length, "the node's two, then the gap and those round the box").toBe(2 + laid);
    const [own, gap, outer] = [quads.slice(0, 2), quads[2]!, quads.slice(3)];
    for (const q of [gap, ...outer]) expect(q[4]).toBeCloseTo(sea.levelM, 5);
    const depth = waterOf(view, SEA).geometry.getAttribute('farLiquidDepth').array as Uint8Array;
    expect([...depth.slice(2 * 4, (2 + laid) * 4)].every((d) => d === FAR_LIQUID_DEPTH_NONE)).toBe(true);
    expect(outer.length).toBe(laid - 1);
    expect(gap.slice(0, 4)).toEqual([4, 40, 24, 48]);
    expect(own[0]![4], 'the sea a step under: at the level').toBeCloseTo(sea.levelM, 5);
    expect(own[1]![4], 'the sea more than a step under: as stored').toBeCloseTo((eighths(sea.levelM - 5) / FAR_LIQUID_HEIGHT_STEPS) * cell, 5);
    expect(quadsOf(waterOf(view, LAKE))[0]![4], 'another liquid: as stored').toBeCloseTo((eighths(sea.levelM - 2) / FAR_LIQUID_HEIGHT_STEPS) * cell, 5);
    // Kept whatever the camera's far plane: its reach is the far draws' own.
    for (const m of water.root.children) expect(m.frustumCulled).toBe(false);
    // The sea goes: its quads go, the node's rectangle is drawn as stored again.
    view.apply({ added: [], removed: [], sea: null }, undefined);
    expect(water.seaQuads).toBe(0);
    expect(quadsOf(waterOf(view, SEA)).length).toBe(2);
    expect(quadsOf(waterOf(view, SEA))[0]![4]).toBeCloseTo((eighths(sea.levelM - 2) / FAR_LIQUID_HEIGHT_STEPS) * cell, 5);
    view.dispose();
  });
});
