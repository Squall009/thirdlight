/**
 * The fluid shader (its waves' parity with the CPU: tests/fluid-shader-waves.test.ts): its programs compiled for the built-in look at each tier's terms and for a
 * graph reading every output of the `fluid` node, mesh water drawing it,
 * the voxel liquid's geometry, and a lava material's glow reaching the
 * light volume's emitters.
 */
import { LIGHTING_TIER_SETTINGS } from '@thirdlight/project-model';
import { createNeighbourhood, liquidOfNeighbourhood, recordValue, valueDensity, VOXEL_ROLE, type LiquidPart } from '@thirdlight/voxel';
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import type { N } from './effects-tsl';
import { applyFluidShader, FLUID_RENDER_ORDER, FluidUniforms } from './fluid-shader';
import { createMaterialLibrary, type MaterialDefLike } from './material-library';
import { materialGraphProblems, type MaterialGraphLike } from './material-graph';
import { litScene, settle, testTexture, wgslOf, wgslRenderer } from './test-wgsl';
import { VolumeLookWatch } from './voxel-light-volume-looks';
import { VOXEL_FLUID_DATA_ATTRIBUTE, VoxelFluidLooks, liquidGeometry, liquidMesh, voxelFluidSurface } from './voxel-liquid-draw';
import * as liquidDraw from './voxel-liquid-draw';
import { CLUSTER_RECT } from './cluster-build';
import { VOLUME_GLOW_EMITTER, VOLUME_LAMP_FLOATS } from './voxel-light-volume-layout';
import { volumeChunkArgs } from './voxel-world-draws';
import type { VoxelMaterialLook } from './voxel-surface';

const TSL: N = TSLTyped;


describe('the fluid shader', () => {
  it('compiles its built-in look on a voxel liquid at every tier: the scene-colour copy only where the tier refracts', () => {
    const part = lavaPool(7).part;
    const r = wgslRenderer();
    const scene = litScene();
    const programs = (['low', 'medium', 'high'] as const).map((tier) => {
      const m = new MeshStandardNodeMaterial();
      applyFluidShader(m, new FluidUniforms(), voxelFluidSurface(TSL.vec2(0, 0)), stillEnv(), LIGHTING_TIER_SETTINGS[tier].fluid);
      const mesh = new THREE.Mesh(liquidGeometry(part)!.geometry, m);
      scene.add(mesh);
      return wgslOf(r, scene, mesh);
    });
    for (const p of programs) {
      expect(p).toContain('texture_depth_2d');
      expect(p).toContain(VOXEL_FLUID_DATA_ATTRIBUTE);
    }
    const colourTextures = (p: string): number => (p.match(/texture_2d<f32>/g) ?? []).length;
    // The low tier (no refraction) reads no copy of the scene's colour; medium and high read one.
    expect(LIGHTING_TIER_SETTINGS.low.fluid.refraction).toBe(false);
    expect(colourTextures(programs[1]!)).toBe(colourTextures(programs[0]!) + 1);
    // Both its stages sum the tier's rows of the wave set (a sine and a cosine a row): low four, medium eight.
    const trig = (p: string): number => (p.match(/\b(sin|cos)\(/g) ?? []).length;
    expect([LIGHTING_TIER_SETTINGS.low.fluid.waveRows, LIGHTING_TIER_SETTINGS.medium.fluid.waveRows]).toEqual([4, 8]);
    expect(trig(programs[1]!) - trig(programs[0]!)).toBe(2 * 2 * (8 - 4));
    expect(programs[2]).toBe(programs[1]);
  });

  it("compiles a graph drawn in place of the built-in look, reading every output of the fluid node from the fluid's draw", async () => {
    const graph = fluidGraph();
    const def: MaterialDefLike = { materialId: 'lava-graph', name: 'lava-graph', shader: 'standard', params: {}, textures: {}, graph };
    expect(materialGraphProblems(def as never, [], new Set())).toEqual([]);
    const tex = testTexture();
    const library = createMaterialLibrary({ loadTexture: async () => tex });
    library.setMaterials([def]);
    const looks = new VoxelFluidLooks(library.fluid, () => 0xff6a1a);
    looks.setRecords([{ materialId: 'lava-graph', shader: 'standard', params: { color: '#ff6a1a' }, graph, voxel: { id: 7, use: 'liquid' } } as never]);
    await settle();
    const mesh = liquidMesh(lavaPool(7).part, looks, false)!;
    const [m] = mesh.material as THREE.Material[];
    // The graph's material, ordered as every fluid draw (blended, depth tested and written, both faces).
    expect(m!.name).toBe('lava-graph');
    expect([m!.transparent, m!.depthWrite, m!.side]).toEqual([true, true, THREE.DoubleSide]);
    // Before the other blended draws (fog, glass, particles), which are then tested against its surface.
    expect(mesh.renderOrder).toBe(FLUID_RENDER_ORDER);
    // Built as three builds one group's draw: the mesh with that group's material.
    mesh.material = m!;
    const scene = litScene();
    scene.add(mesh);
    const wgsl = wgslOf(wgslRenderer(), scene, mesh);
    // Its fluid node reads the draw's terms (the liquid's vertex data, the scene's depth), not the zeros of other draws.
    expect(wgsl).toContain(VOXEL_FLUID_DATA_ATTRIBUTE);
    expect(wgsl).toContain('texture_depth_2d');
    // The same graph on a mesh that is not a fluid's reads zeros: none of the fluid's terms.
    const plain = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), new THREE.MeshStandardMaterial());
    scene.add(plain);
    library.apply(plain, { '*': 'lava-graph' });
    await settle();
    expect(wgslOf(wgslRenderer(), scene, plain)).not.toContain('texture_depth_2d');
    looks.dispose();
    library.dispose();
  });

  it('draws mesh water (the `water` shader kind and a made spline\'s water) with the fluid program; no plain look is left', async () => {
    const tex = testTexture();
    const library = createMaterialLibrary({ loadTexture: async () => tex });
    library.setMaterials([{ materialId: 'pond', name: 'pond', shader: 'water', params: { color: '#103050', opacity: 0.6, flow: [0.1, 0] }, textures: { normalMap: 'tex' } }]);
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(4, 4, 4, 4).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial());
    library.apply(mesh, { '*': 'pond' });
    await settle();
    const m = mesh.material as unknown as MeshStandardNodeMaterial;
    expect([m.transparent, m.depthWrite, m.side, m.positionNode !== null, m.emissiveNode !== null]).toEqual([true, true, THREE.DoubleSide, true, true]);
    const scene = litScene();
    scene.add(mesh);
    expect(wgslOf(wgslRenderer(), scene, mesh)).toContain('texture_depth_2d');
    const water = library.fluid.meshWater() as MeshStandardNodeMaterial;
    expect([water.transparent, water.depthWrite, water.positionNode !== null]).toEqual([true, true, true]);
    // The fluid draws keep the clock running (the Scene view animates them with its wind held), and with the wind
    // held they are the only thing moving: the Scene view's settle signal asks for anything besides them.
    expect(library.animated()).toBe(true);
    library.setWindHeld(true);
    expect([library.animated(), library.animated(true)]).toEqual([true, false]);
    // The plain liquid look and its roughness are gone from the liquid draw.
    expect(Object.keys(liquidDraw)).not.toContain('VoxelLiquidLook');
    expect(Object.keys(liquidDraw)).not.toContain('LIQUID_ROUGHNESS');
    library.dispose();
  });

  it("cuts a liquid's tops into cells with its corners' data blended, groups its quads by material, and draws sides as one quad", () => {
    const { part } = lavaPool(7, 9);
    const g = liquidGeometry(part)!;
    expect(g.ids).toEqual([7, 9]);
    expect(g.geometry.groups.length).toBe(2);
    const data = g.geometry.getAttribute(VOXEL_FLUID_DATA_ATTRIBUTE);
    const pos = g.geometry.getAttribute('position');
    // Every top vertex lies on a cell's corner (0.5 m) along x and z, and faces up; the shore is 0 on the waterline.
    let tops = 0;
    for (let i = 0; i < pos.count; i++) {
      if (data.getZ(i) !== 1) continue;
      tops++;
      expect(Math.abs(pos.getX(i) / 0.5 - Math.round(pos.getX(i) / 0.5))).toBeLessThan(1e-6);
      expect(Math.abs(pos.getZ(i) / 0.5 - Math.round(pos.getZ(i) / 0.5))).toBeLessThan(1e-6);
      expect(data.getY(i)).toBeGreaterThanOrEqual(0);
    }
    expect(tops).toBeGreaterThan(0);
    expect(g.quads).toBe(part.count);
  });

  it('draws a surface stepping down column by column as one slope: every top vertex at a corner one height', () => {
    const E = 16;
    const P = 3;
    const n = createNeighbourhood(E, P);
    const stone = recordValue(23, VOXEL_ROLE.terrain, 15, 0);
    // A channel along x (z 4 … 7) whose water's top falls two fill steps a column from row 5 full: 13, 11, … under it.
    const top = (x: number): number => 6 * 15 - 2 * Math.max(0, Math.min(10, x - 2));
    for (let x = -P; x < E + P; x++) for (let z = -P; z < E + P; z++) for (let y = -P; y < E + P; y++) {
      const inside = z >= 4 && z <= 7;
      const fill = Math.max(0, Math.min(15, top(x) - y * 15));
      const v = y < 3 || (!inside && y <= 6) ? stone : inside && fill > 0 && y >= 3 ? recordValue(7, VOXEL_ROLE.liquid, fill, 0) : 0;
      const i = ((x + P) * n.side + (z + P)) * n.side + (y + P);
      n.values[i] = v;
      n.shapes[i] = valueDensity(v);
    }
    const g = liquidGeometry(liquidOfNeighbourhood(n)!)!;
    const data = g.geometry.getAttribute(VOXEL_FLUID_DATA_ATTRIBUTE);
    const pos = g.geometry.getAttribute('position');
    const at = new Map<string, Set<number>>();
    for (let i = 0; i < pos.count; i++) {
      if (data.getZ(i) !== 1 || pos.getZ(i) < 2.25 || pos.getZ(i) > 3.75) continue;
      const key = `${pos.getX(i).toFixed(3)},${pos.getZ(i).toFixed(3)}`;
      const ys = at.get(key) ?? new Set<number>();
      ys.add(Math.round(pos.getY(i) * 1e4));
      at.set(key, ys);
    }
    expect(at.size).toBeGreaterThan(20);
    for (const [key, ys] of at) expect(ys.size, key).toBe(1);
    // Along the channel's middle the drawn height falls from x 1.5 m to 6.5 m.
    const y = (x: number): number => [...at.get(`${x.toFixed(3)},3.000`)!][0]! / 1e4;
    expect(y(1.5)).toBeGreaterThan(y(6.5));
  });

  it("hands a lava material's glow to the light volume's emitters by the voxel surfaces' rule, and none from plain water", () => {
    const LE = 3;
    const looks = (m: number): VoxelMaterialLook => (m === 7 ? { colour: 0xffffff, pattern: 0, glow: [LE, LE, LE] } : { colour: 0xffffff, pattern: 0 });
    const { part, grid } = lavaPool(7);
    const cells = new Map([['0,0,0', grid]]);
    const emitters = (liquid: LiquidPart | null, look: (m: number) => VoxelMaterialLook): Float32Array => {
      const watch = new VolumeLookWatch(cells);
      watch.changed(look, null, cells.keys());
      watch.liquid.set(0, 0, 0, liquid);
      // The lava's top lies in row 5 of the pool (y 2.5 m); the open cells over it in brick row 1 (cells 4 … 7).
      watch.write([{ bx: 1, by: 1, bz: 1, slot: 0 }], cells, look, null, { writeAlbedo: () => undefined, writeGlow: () => undefined }, 24);
      watch.takeEmitters();
      return watch.emitterTable;
    };
    const lava = emitters(part, looks);
    expect(lava.length).toBeGreaterThan(0);
    // An emitter facing up at the lava's cells' top, its power its glow over the faces' area.
    const up = [];
    for (let o = 0; o < lava.length; o += VOLUME_LAMP_FLOATS) if (lava[o + 9] === 1) up.push(o);
    expect(up.length).toBe(1);
    expect(lava[up[0]! + 11]).toBe(CLUSTER_RECT | VOLUME_GLOW_EMITTER);
    expect(lava[up[0]! + 1]).toBe(3);
    expect(lava[up[0]! + 4]).toBeCloseTo(LE * 0.25 * 16, 6);
    // The same cells of a liquid that does not glow, and no liquid at all: no emitter (the shader grid alone holds none).
    expect(emitters(part, () => ({ colour: 0xffffff, pattern: 0 })).length).toBe(0);
    expect(emitters(null, looks).length).toBe(0);
  });

  it('leaves the light volume\'s grid of a chunk as it is on a liquid-only or gas-only change, and hands it the liquid', () => {
    const { part, grid } = lavaPool(7);
    expect(volumeChunkArgs({ kind: 'liquid', liquid: part })).toEqual([undefined, 0, part]);
    expect(volumeChunkArgs({ kind: 'liquid' })).toEqual([undefined, 0, null]);
    expect(volumeChunkArgs({ kind: 'gas' })[0]).toBeUndefined();
    expect(volumeChunkArgs({ kind: 'gas' })[2]).toBeUndefined();
    expect(volumeChunkArgs({ kind: 'draw', solid: -1, cells: grid, liquid: part })).toEqual([grid, -1, part]);
    expect(volumeChunkArgs({ kind: 'shader', solid: 0 })).toEqual([null, 0, undefined]);
    expect(volumeChunkArgs({ kind: 'remove' })).toEqual([null, -1, null]);
  });
});

/** A still clock and a breeze (what a view without a material library draws with). */
function stillEnv(): { time: N; wind: (p: N) => N } {
  return { time: TSL.uniform(0), wind: () => TSL.vec4(1, 0, 0.5, 0) };
}

/**
 * A derive section (16 cells, its 3-cell pad) with stone up to row 4 and a pool dug into it: a 4 × 4 basin of liquid
 * `material` in rows 4 and 5 (x, z 4 … 7; row 5 full, so its top lies on the cell face at 3 m). With `other`, a second
 * pool of it beside (x 10 … 11). Its liquid part (real derive) and its shader grid as the volume holds it (stone 23).
 */
function lavaPool(material: number, other?: number): { part: LiquidPart; grid: Uint16Array } {
  const E = 16;
  const P = 3;
  const n = createNeighbourhood(E, P);
  const s = n.side;
  const stone = recordValue(23, VOXEL_ROLE.terrain, 15, 0);
  const liquidAt = (x: number, z: number): number => (x >= 4 && x <= 7 && z >= 4 && z <= 7 ? material : other !== undefined && x >= 10 && x <= 11 && z >= 4 && z <= 7 ? other : 0);
  for (let x = -P; x < E + P; x++) for (let z = -P; z < E + P; z++) for (let y = -P; y < E + P; y++) {
    const m = liquidAt(x, z);
    const v = y < 4 ? stone : y <= 5 && m !== 0 ? recordValue(m, VOXEL_ROLE.liquid, 15, 0) : y <= 5 ? stone : 0;
    const i = ((x + P) * s + (z + P)) * s + (y + P);
    n.values[i] = v;
    n.shapes[i] = valueDensity(v);
  }
  const part = liquidOfNeighbourhood(n)!;
  // The volume's 34³ shader grid of chunk (0, 0, 0): stone where the section holds ground (liquid reads as air).
  const S = 34;
  const grid = new Uint16Array(S * S * S);
  for (let x = -1; x <= 32; x++) for (let z = -1; z <= 32; z++) for (let y = -1; y <= 32; y++) {
    const ground = y < 4 || (y <= 5 && liquidAt(x, z) === 0);
    if (ground) grid[((x + 1) * S + (z + 1)) * S + (y + 1)] = 23;
  }
  return { part, grid };
}

/** A graph whose PBR output reads every output of the `fluid` node. */
function fluidGraph(): MaterialGraphLike {
  const n = (id: string, type: string, data?: Record<string, unknown>) => ({ id, type, position: [0, 0] as [number, number], ...(data !== undefined ? { data } : {}) });
  const e = (id: string, from: string, fp: string, to: string, tp: string) => ({ id, from: { node: from, port: fp }, to: { node: to, port: tp } });
  return {
    nodes: [n('out', 'pbr', { transparent: true }), n('f', 'fluid'), n('d', 'dot', { type: 'vec2' }), n('l', 'lerp', { type: 'float' })],
    edges: [
      e('1', 'f', 'waveNormal', 'out', 'baseColor'),
      e('2', 'f', 'rippleNormal', 'out', 'emissive'),
      e('3', 'f', 'foam', 'out', 'roughness'),
      e('4', 'f', 'below', 'out', 'metalness'),
      e('5', 'f', 'depth', 'out', 'ao'),
      e('6', 'f', 'shoreDistance', 'out', 'opacity'),
      e('7', 'f', 'flowSpeed', 'out', 'specularIntensity'),
      e('8', 'f', 'flowDirection', 'd', 'a'),
      e('9', 'f', 'flowDirection', 'd', 'b'),
      e('10', 'f', 'waveHeight', 'l', 'a'),
      e('11', 'f', 'rippleHeight', 'l', 'b'),
      e('12', 'd', 'out', 'l', 't'),
      e('13', 'l', 'out', 'out', 'alphaClip'),
    ],
  };
}
