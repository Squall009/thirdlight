/**
 * The far field's water on the page: a far change's liquid rectangles (from a channel the far cache's build makes of
 * real cells) become one buffer a liquid, drawn in two parts by the near water's own look; a node of water and air
 * draws no node; a change writes the buffer again in place, and one with more than it holds makes it larger; a record's
 * change reaches both parts with no program made again; a level the near water shows is met exactly. The programs
 * compile (WebGPU): the part no eye sees through opaque and reading no copy of the frame, the rest blended as near
 * water is, both within what every device hands a pixel, hidden where the near field draws its own water.
 */
import { LIGHTING_TIER_SETTINGS } from '@thirdlight/project-model';
import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { chunkGrid, FAR_LIQUID_DEPTH_NONE, FAR_LIQUID_DEPTH_STEP_M, FAR_LIQUID_HEIGHT_STEPS, NEAR_LEVEL_NONE, createDenseChunk, farLiquidRects, FarLiquidTops, FloatingOrigin, localIndex, MATERIAL_BITS, SHADER_BORDER_CELLS, SHADER_READ_DEPTH_CELLS, shaderGridSide, SHAPE_FULL, VOXEL_ROLE, VOXEL_SIZE_M, WETNESS_MAX, type FarNodeDraw } from '@thirdlight/voxel';
import { FAR_FLUID_RENDER_ORDER } from './fluid-far-shader';
import { applyFluidShader, FLUID_RENDER_ORDER, FluidUniforms } from './fluid-shader';
import { createMaterialLibrary, type MaterialDefLike } from './material-library';
import type { MaterialGraphLike } from './material-graph';
import { litScene, settle, stageTexturesOfMesh, wgslOf, wgslRenderer } from './test-wgsl';
import { voxelStandInLook } from './voxel-chunk-view';
import { fillFarWater, type FarLiquidPart } from './voxel-far-liquid';
import { VoxelFarView } from './voxel-far-mesh';
import { VoxelFluidLooks, voxelFluidSurface } from './voxel-liquid-draw';
import { VOLUME_READ_KIND_KEY } from './voxel-light-volume-layout';
import { createVoxelSurface } from './voxel-surface';

const grid = chunkGrid(32);
const WATER = 5;
const LAVA = 9;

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

/** A rectangle's two depth fields for its corners' depths in metres ((x0, z0), (x1, z0), (x0, z1), (x1, z1)). */
const depths = (a: number, b: number, c: number, d: number): [number, number] => {
  const byte = (m: number): number => Math.round(m / FAR_LIQUID_DEPTH_STEP_M);
  return [byte(a) | (byte(b) << 8), byte(c) | (byte(d) << 8)];
};

/** A level-2 node at (nx, 0, 0) with `n` rectangles of liquid `id`, two columns wide, in a row along x, `height` metres up. */
function row(nx: number, n: number, id = WATER, height = 4): FarNodeDraw {
  const h = (height / (4 * VOXEL_SIZE_M)) * FAR_LIQUID_HEIGHT_STEPS;
  const rects: number[] = [];
  for (let i = 0; i < n; i++) rects.push((i % 16) * 2, i >> 4, (i % 16) * 2 + 2, (i >> 4) + 1, h, id, ...depths(2, 2, 2, 2));
  return { level: 2, nx, ny: 0, nz: 0, liquid: Uint16Array.from(rects) };
}

const record = (over: Record<string, unknown> = {}): never => ({ materialId: 'water', shader: 'standard', params: { color: '#2a5fc0', roughness: 0.2, ...over }, voxel: { id: WATER, use: 'liquid' } }) as never;

function farView(looks: VoxelFluidLooks): VoxelFarView {
  const surface = createVoxelSurface({ cellMetres: VOXEL_SIZE_M, side: shaderGridSide(grid.edge), border: SHADER_BORDER_CELLS, materialBits: MATERIAL_BITS, wetnessMax: WETNESS_MAX, readDepthCells: SHADER_READ_DEPTH_CELLS }, { look: voxelStandInLook, blendMetres: 0.25 });
  return new VoxelFarView({ grid, origin: new FloatingOrigin({ grid, rebaseDistanceM: 512, origin: { x: 0, y: 0, z: 0 } }), surface, liquids: looks });
}

const drawsOf = (v: VoxelFarView): THREE.Mesh[] => v.media.liquid!.root.children as THREE.Mesh[];
const geometryOf = (m: THREE.Mesh): THREE.InstancedBufferGeometry => m.geometry as THREE.InstancedBufferGeometry;
const areaOf = (m: THREE.Mesh, i: number): number[] => [...(m.geometry.getAttribute('farLiquidArea').array as Float32Array).slice(i * 4, i * 4 + 4)];
const lieOf = (m: THREE.Mesh, i: number): number[] => [...(m.geometry.getAttribute('farLiquidLie').array as Float32Array).slice(i * 3, i * 3 + 3)];

describe('the far water', () => {
  it("draws a node's surface in its liquid's look, alone where the node holds only water, and takes it away with the node", () => {
    const looks = new VoxelFluidLooks(null, () => 0x123456, false);
    looks.setRecords([record()]);
    const v = farView(looks);
    v.apply({ added: [pond()], removed: [] }, undefined);
    const water = v.media.liquid!;
    expect([water.nodes, water.quads]).toEqual([1, 1]);
    expect(v.nodes, 'no node draw for a node of water and air').toBe(0);
    // Two draws of one buffer: what no eye sees through, opaque, and the rest, blended right after the near water.
    const draws = drawsOf(v);
    expect(draws.map((m) => [(m.material as THREE.Material).transparent, m.renderOrder])).toEqual([[false, 2], [true, FAR_FLUID_RENDER_ORDER]]);
    expect(FAR_FLUID_RENDER_ORDER).toBeGreaterThan(FLUID_RENDER_ORDER);
    expect(draws[1]!.geometry).toBe(draws[0]!.geometry);
    expect(geometryOf(draws[0]!).instanceCount).toBe(1);
    // The surface 6 cells up (3 m), over 6 by 4 columns of 2 m (cells 0–23 by 0–15), drawn as the rectangles come (their
    // bank strips are the far brick job's, `@thirdlight/voxel` far-liquid-build.ts), its bed level a metre down.
    expect(areaOf(draws[0]!, 0)).toEqual([0, 0, 12, 8]);
    expect(lieOf(draws[0]!, 0)).toEqual([3, 0, (4 * VOXEL_SIZE_M) / FAR_LIQUID_HEIGHT_STEPS / 2]);
    const depth = draws[0]!.geometry.getAttribute('farLiquidDepth');
    expect([...(depth.array as Uint8Array).slice(0, 4)].map((b) => b * FAR_LIQUID_DEPTH_STEP_M)).toEqual([1, 1, 1, 1]);
    // Lit by the light volume as the near water is, and receiving no shadow in a view that draws none.
    for (const m of draws) expect([(m.material as THREE.Material).userData[VOLUME_READ_KIND_KEY], m.castShadow, m.receiveShadow]).toEqual(['surface', false, false]);
    v.apply({ added: [], removed: [{ level: 2, nx: 0, ny: 0, nz: 0 }] }, undefined);
    expect([water.nodes, water.quads, water.bytes, drawsOf(v).length]).toEqual([0, 0, 0, 0]);
    v.dispose();
    looks.dispose();
  });

  it('puts a rectangle where its node lies, as deep and as sloped as its corners say, at a known level of its liquid within a step', () => {
    const cell = 4 * VOXEL_SIZE_M;
    const step = cell / FAR_LIQUID_HEIGHT_STEPS;
    const part = (nx: number, ny: number, nz: number, rect: number[]): FarLiquidPart => ({ node: { level: 2, nx, ny, nz }, rects: Uint16Array.from(rect) });
    // 4 by 2 columns whose bed falls 2 m along x (8 m) and rises 1 m along z (4 m).
    const sloped = part(1, 1, -1, [2, 3, 6, 5, 8, WATER, ...depths(2, 4, 1, 3)]);
    const other = part(0, 0, 0, [0, 0, 1, 1, 8, LAVA, ...depths(1, 1, 1, 1)]);
    const made = fillFarWater(grid, [sloped, other], () => []);
    expect([...made.keys()]).toEqual([WATER, LAVA]);
    const w = made.get(WATER)!;
    expect(w.count).toBe(1);
    const at = 32 * cell;
    expect([...w.area.slice(0, 4)]).toEqual([at + 2 * cell, -at + 3 * cell, at + 6 * cell, -at + 5 * cell]);
    expect([...w.depth.slice(0, 4)]).toEqual([2, 4, 1, 3].map((m) => m / FAR_LIQUID_DEPTH_STEP_M));
    expect(w.lie[0]).toBe(at + 8 * step);
    expect(w.lie[1]).toBeCloseTo(Math.hypot(2 / 8, 1 / 4), 6);
    expect(w.lie[2]).toBe(step / 2);
    // The nearest of the known levels within a step; none of another liquid, none farther off.
    const levels = (id: number): number[] => (id === WATER ? [at + 7.2 * step, at + 8.3 * step, at + 10 * step] : [100]);
    const known = fillFarWater(grid, [sloped, other], levels);
    expect(known.get(WATER)!.lie[0]).toBeCloseTo(at + 8.3 * step, 5);
    expect(known.get(WATER)!.lie[2], 'its height is known').toBe(0);
    expect(known.get(LAVA)!.lie[0]).toBe(8 * step);
    expect(fillFarWater(grid, [sloped], () => [at + 9.5 * step]).get(WATER)!.lie[0]).toBe(at + 8 * step);
  });

  it('writes a far change into the buffers it has, in larger ones only when they are full, one pair of draws a liquid', () => {
    const looks = new VoxelFluidLooks(null, () => 0x123456, false);
    const v = farView(looks);
    v.apply({ added: [row(0, 40)], removed: [] }, undefined);
    const [first] = drawsOf(v);
    const geometry = geometryOf(first!);
    const programs = looks.programs;
    v.apply({ added: [row(1, 20)], removed: [] }, undefined);
    expect(drawsOf(v)[0], 'the same draw').toBe(first);
    expect([geometry.instanceCount, v.media.liquid!.quads, v.media.liquid!.nodes]).toEqual([60, 60, 2]);
    // Only what is drawn is handed to the GPU.
    const area = geometry.getAttribute('farLiquidArea') as THREE.InstancedBufferAttribute;
    expect(area.updateRanges).toEqual([{ start: 0, count: 240 }]);
    expect(area.version).toBeGreaterThan(0);
    // More than there is room for: larger buffers, the same programs, and room to spare in them.
    v.apply({ added: [row(2, 100)], removed: [] }, undefined);
    const grown = drawsOf(v);
    expect(grown.length).toBe(2);
    expect(grown[0]!.geometry).not.toBe(geometry);
    expect(grown[0]!.material).toBe(first!.material);
    expect(geometryOf(grown[0]!).instanceCount).toBe(160);
    expect(grown[0]!.geometry.getAttribute('farLiquidArea').count).toBeGreaterThanOrEqual(240);
    v.apply({ added: [], removed: [{ level: 2, nx: 2, ny: 0, nz: 0 }] }, undefined);
    expect(drawsOf(v)[0]!.geometry, 'kept when some of it goes').toBe(grown[0]!.geometry);
    expect(geometryOf(drawsOf(v)[0]!).instanceCount).toBe(60);
    expect(looks.programs).toBe(programs);
    // Another liquid is another pair of draws.
    v.apply({ added: [row(3, 4, LAVA)], removed: [] }, undefined);
    expect(drawsOf(v).length).toBe(4);
    expect(v.media.liquid!.quads).toBe(64);
    v.dispose();
    looks.dispose();
  });

  it("follows its liquid's record without a program made again, and a level the near water shows once told of it", () => {
    const looks = new VoxelFluidLooks(null, () => 0x123456, false);
    looks.setRecords([record()]);
    const v = farView(looks);
    const water = v.media.liquid!;
    v.apply({ added: [row(0, 2)], removed: [] }, undefined);
    const materials = drawsOf(v).map((m) => m.material);
    const versions = materials.map((m) => (m as THREE.Material).version);
    looks.setRecords([record({ color: '#ff0000' })]);
    expect(drawsOf(v).map((m) => m.material)).toEqual(materials);
    expect(materials.map((m) => (m as THREE.Material).version), 'its uniforms alone').toEqual(versions);
    // Told a level 0.1 m over the stored one (a step here is 0.25 m), it lies there from the next refresh.
    expect(lieOf(drawsOf(v)[0]!, 0)[0]).toBe(4);
    const before = water.version;
    water.know(WATER, 4.1);
    water.know(LAVA, 3.9);
    expect(water.version).toBe(before);
    water.refresh();
    expect(water.version).toBe(before + 1);
    expect(lieOf(drawsOf(v)[0]!, 0)[0]).toBeCloseTo(4.1, 6);
    expect(lieOf(drawsOf(v)[0]!, 0)[2]).toBe(0);
    water.know(WATER, 4.1);
    water.refresh();
    expect(water.version, 'known already').toBe(before + 1);
    // What lies over a piece of ground: its rectangle there, at the level it is drawn at.
    const over: number[][] = [];
    water.over(5, 0.5, 6, 1, (...r) => void over.push(r));
    expect(over.map((r) => r.slice(0, 5))).toEqual([[WATER, 4, 0, 8, 2]]);
    expect(over[0]![5]).toBeCloseTo(4.1, 6);
    v.dispose();
    looks.dispose();
  });

  it("draws a liquid's graph in place of the built-in look, in one part, within the far water's own pixels", async () => {
    // Every term of the `fluid` node (its flow and ripples: none this far off), and a cut-out of its own.
    const edge = (id: string, fp: string, tp: string) => ({ id, from: { node: 'f', port: fp }, to: { node: 'out', port: tp } });
    const graph: MaterialGraphLike = {
      nodes: [{ id: 'out', type: 'pbr', position: [0, 0], data: { transparent: true } }, { id: 'f', type: 'fluid', position: [0, 0] }],
      edges: [edge('1', 'waveNormal', 'baseColor'), edge('2', 'rippleNormal', 'emissive'), edge('3', 'foam', 'roughness'), edge('4', 'below', 'metalness'), edge('5', 'depth', 'ao'), edge('6', 'shoreDistance', 'opacity'), edge('7', 'flowSpeed', 'alphaClip')],
    };
    const def: MaterialDefLike = { materialId: 'water', name: 'water', shader: 'standard', params: {}, textures: {}, graph };
    const library = createMaterialLibrary({ loadTexture: async () => null });
    library.setMaterials([def]);
    const looks = new VoxelFluidLooks(library.fluid, () => 0x123456);
    looks.setRecords([{ materialId: 'water', shader: 'standard', params: {}, graph, voxel: { id: WATER, use: 'liquid' } } as never]);
    await settle();
    const v = farView(looks);
    v.apply({ added: [pond()], removed: [] }, undefined);
    const [mesh, more] = drawsOf(v);
    expect(more).toBeUndefined();
    expect((mesh!.material as THREE.Material).name).toBe('water');
    expect([(mesh!.material as THREE.Material).transparent, mesh!.renderOrder]).toEqual([true, FAR_FLUID_RENDER_ORDER]);
    const scene = litScene();
    scene.add(v.root);
    const wgsl = wgslOf(wgslRenderer(), scene, mesh!);
    expect(wgsl).toContain('farLiquidDepth');
    expect(wgsl).toContain('texture_3d');
    expect(wgsl).toContain('discard');
    // The graph goes: the built-in look's two parts in its place.
    looks.setRecords([record()]);
    expect(drawsOf(v).length).toBe(2);
    v.dispose();
    looks.dispose();
    library.dispose();
  });

  it('compiles for WebGPU at every tier: one part opaque and reading no copy of the frame, the rest as near water reads it, both within every device', () => {
    const handed = (wgsl: string): number => (/struct VaryingsStruct \{([^}]*)\}/.exec(wgsl)![1]!.match(/@location/g) ?? []).length;
    const colours = (wgsl: string): number => (wgsl.match(/texture_2d<f32>/g) ?? []).length;
    for (const tier of ['low', 'medium', 'high'] as const) {
      const terms = LIGHTING_TIER_SETTINGS[tier].fluid;
      const library = createMaterialLibrary({ loadTexture: async () => null });
      library.fluid.setTier(tier);
      const looks = new VoxelFluidLooks(library.fluid, () => 0x2a5fc0, false);
      const v = farView(looks);
      // The near field draws level 0 in the pond's chunk.
      v.apply({ added: [pond()], removed: [] }, { min: [0, 0, 0], size: [2, 1, 2], cells: new Uint8Array(4), levels: Uint8Array.of(0, NEAR_LEVEL_NONE, NEAR_LEVEL_NONE, NEAR_LEVEL_NONE) });
      const scene = litScene();
      scene.add(v.root);
      const r = wgslRenderer();
      const [deep, clear] = drawsOf(v).map((m) => wgslOf(r, scene, m));
      for (const wgsl of [deep!, clear!]) {
        expect(wgsl).toContain('farLiquidDepth');
        expect(wgsl, 'the near cover').toContain('texture_3d');
        expect(wgsl).toContain('discard');
        expect(handed(wgsl), `${tier}: values handed to a pixel`).toBeLessThanOrEqual(16);
      }
      expect(deep).not.toContain('texture_depth_2d');
      expect(clear).toContain('texture_depth_2d');
      // The copy of the scene's colour, where the tier refracts.
      expect(colours(clear!) - colours(deep!), tier).toBe(terms.refraction ? 1 : 0);
      for (const m of drawsOf(v)) expect(stageTexturesOfMesh(r, scene, m).fragment).toBeLessThanOrEqual(16);
      // The near water, which gives way to it, keeps to the same bound.
      const near = new MeshStandardNodeMaterial();
      applyFluidShader(near, new FluidUniforms(), voxelFluidSurface(looks.eye), library.fluid.env, terms);
      const geometry = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(geometry, near);
      scene.add(mesh);
      expect(handed(wgslOf(r, scene, mesh)), `${tier}: near water`).toBeLessThanOrEqual(16);
      v.dispose();
      looks.dispose();
      library.dispose();
    }
  });

  it("holds a world's sea and lake at any depth the channel stores, its deepest with no bed", () => {
    const deep = FAR_LIQUID_DEPTH_NONE | (FAR_LIQUID_DEPTH_NONE << 8);
    const w = fillFarWater(grid, [{ node: { level: 5, nx: 0, ny: 0, nz: 0 }, rects: Uint16Array.of(0, 0, 4, 4, 16, WATER, deep, deep) }], () => []).get(WATER)!;
    expect([...w.depth.slice(0, 4)]).toEqual(Array(4).fill(FAR_LIQUID_DEPTH_NONE));
    expect(w.lie[1], 'a level bed').toBe(0);
    expect(w.area.length / 4).toBe(w.count);
  });
});
