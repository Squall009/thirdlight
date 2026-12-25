/**
 * The GPU measurement's `fluids` category (gpu-pass-hides.ts): a voxel world's
 * liquid near and far, the ripple pass and the underwater stage register
 * under it and are hidden together, nothing else with them, and shown again
 * as they were; the bench's switches that leave a fluid part out.
 */
import { GPU_PASS_BUDGET, GPU_PASS_CATEGORIES } from '@thirdlight/project-model';
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildApron,
  chunkGrid,
  createWorldStore,
  deriveSectionsWithApron,
  jobRadius,
  joinSectionsForDraw,
  PLACEHOLDER_RULES,
  shaderGridSide,
  VOXEL_ROLE,
  VOXEL_SIZE_M,
  type ChunkDrawBatch,
  type JoinedDraw,
  type PaletteStore,
} from '@thirdlight/voxel';

import { fluidLookFlatFromUrl } from './fluid-shader';
import { fluidUnderwaterFromUrl, Underwater } from './fluid-underwater';
import { gpuPassHides } from './gpu-pass-hides';
import { createMaterialLibrary } from './material-library';
import type { VoxelLookRecord } from './voxel-material-looks';
import type { VoxelGridRenderer } from './voxel-grid-store';
import { voxelLiquidFromUrl } from './voxel-surface-path';
import { VoxelWorldDraws } from './voxel-world-draws';

const grid = chunkGrid(32);
const R = jobRadius(PLACEHOLDER_RULES);
const SECTION = 16;
const WATER = 6;

const RECORDS: VoxelLookRecord[] = [
  { materialId: 'water', shader: 'standard', params: { color: '#2a5fc0', roughness: 0.2 }, voxel: { id: WATER, use: 'liquid' as const } },
  { materialId: 'rock', shader: 'standard', params: { color: '#404040' }, voxel: { id: 2, use: 'terrain' as const } },
];

function renderer(): VoxelGridRenderer {
  return { backend: { isWebGLBackend: true, get: () => ({}), copyTextureToTexture: () => undefined }, initTexture: () => undefined, copyTextureToTexture: () => undefined };
}

/** Ground to y 3, a pool of water two cells deep dug into it. */
function pool(): PaletteStore {
  const s = createWorldStore(grid);
  for (let x = 0; x < 32; x++) for (let z = 0; z < 32; z++) for (let y = 0; y < 4; y++) s.setVoxel(x, y, z, { material: 2, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 });
  for (let x = 8; x <= 14; x++) for (let z = 8; z <= 14; z++) for (const y of [2, 3]) s.setVoxel(x, y, z, { material: WATER, role: VOXEL_ROLE.liquid, shape: 15, wetness: 0 });
  return s;
}

function joined(s: PaletteStore, cells: Uint16Array): JoinedDraw {
  const n = grid.edge / SECTION;
  const ids = Array.from({ length: n * n * n }, (_, i) => i);
  const results = deriveSectionsWithApron(grid, PLACEHOLDER_RULES, buildApron(s, 0, 0, 0, R), (out) => s.exportChunk(0, 0, 0, out), SECTION, ids);
  return joinSectionsForDraw(grid.edge, SECTION, results.map((r) => r.assembly), cells);
}

function batch(world: string, d: JoinedDraw, cells: Uint16Array): ChunkDrawBatch {
  return { world, edge: grid.edge, chunks: [{ kind: 'draw', cx: 0, cy: 0, cz: 0, ground: d.ground, base: d.base, instances: d.instances, solid: d.solid, ...(d.solid < 0 ? { cells: cells.slice() } : {}), liquid: d.liquid! }], swaps: [], sentAt: 0, joinMs: 0 };
}

/** A camera in the pool's water (cells 8–14 of x and z, y 2–3, at half a metre a cell). */
function underPool(): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000);
  c.position.set(5.5 * VOXEL_SIZE_M * 2, 2.5 * VOXEL_SIZE_M, 5.5 * VOXEL_SIZE_M * 2);
  c.updateMatrixWorld(true);
  return c;
}

const liquidMeshes = (scene: THREE.Scene): THREE.Mesh[] => {
  const out: THREE.Mesh[] = [];
  scene.traverse((o) => void (o.name === 'voxel liquid' && out.push(o as THREE.Mesh)));
  return out;
};

describe('the fluids GPU category', () => {
  afterEach(() => gpuPassHides.set([]));

  it('is a category of its own, held against the render row', () => {
    expect(GPU_PASS_CATEGORIES).toContain('fluids');
    expect(GPU_PASS_BUDGET.fluids).toBe('render');
  });

  it('hides a world\'s liquid near and far, the ripple pass and the underwater stage together, and shows them again as they were', () => {
    const library = createMaterialLibrary({ loadTexture: async () => null });
    const scene = new THREE.Scene();
    const draws = new VoxelWorldDraws({ materials: RECORDS, scene: () => scene, renderer: () => renderer(), report: () => undefined, fluid: () => library.fluid });
    const cells = new Uint16Array(shaderGridSide(grid.edge) ** 3);
    const d = joined(pool(), cells);
    expect(d.liquid).toBeTruthy();
    draws.receive(batch('w', d, cells));
    expect(draws.stats().worlds['w']!.liquid.triangles).toBeGreaterThan(0);
    expect(liquidMeshes(scene).length).toBe(1);
    // The library's side registered with the library; the world's liquid with its first batch. A liquid drawn: the stage goes into the post output.
    expect(library.fluid.underwater.present).toBe(true);
    expect(library.fluid.underwater.included).toBe(true);
    expect(gpuPassHides.present().fluids).toEqual(expect.arrayContaining(['voxel liquid surfaces, near and far', 'fluid ripples and underwater stage']));
    const far = (scene.getObjectByName('voxel-far-liquid') as THREE.Object3D | undefined) ?? null;
    expect(far).not.toBeNull();

    // The eye in the pool: the stage draws.
    library.fluid.underwater.update(underPool(), null);
    expect([library.fluid.underwater.u.active.value, library.fluid.underwater.u.inside.value]).toEqual([1, 1]);
    // Another category hidden leaves the fluids drawn.
    gpuPassHides.set(['far']);
    expect(liquidMeshes(scene).every((m) => m.visible)).toBe(true);
    expect([library.ripples.hidden, library.fluid.underwater.included]).toEqual([false, true]);

    gpuPassHides.set(['fluids']);
    expect(liquidMeshes(scene).map((m) => m.visible)).toEqual([false]);
    expect(far!.visible).toBe(false);
    expect(library.ripples.hidden).toBe(true);
    // The underwater stage stays in the post output (no stack built again), at rest though the eye is in the pool.
    expect(library.fluid.underwater.included).toBe(true);
    library.fluid.underwater.update(underPool(), null);
    expect([library.fluid.underwater.u.active.value, library.fluid.underwater.u.inside.value]).toEqual([0, 0]);
    // Still present while hidden (the measurement reads it); the near field itself is not hidden.
    expect(gpuPassHides.present().fluids?.length).toBe(2);
    const surfaces: THREE.Object3D[] = [];
    scene.traverse((o) => void (o.name !== 'voxel liquid' && o instanceof THREE.Mesh && surfaces.push(o)));
    expect(surfaces.length).toBeGreaterThan(0);
    expect(surfaces.every((o) => o.visible)).toBe(true);
    // A splash while hidden: no ripple pass runs (what the field holds waits).
    const r = { backend: { isWebGLBackend: false }, computes: 0, compute: () => void (r.computes += 1), copyTextureToTexture: () => undefined };
    library.ripples.splash(10, 10, 1);
    expect(library.ripples.update(r as never, [10, 2, 10], 1)).toBe(false);
    expect(r.computes).toBe(0);
    // A world whose liquid arrives while the category is hidden is drawn hidden.
    draws.receive(batch('v', d, cells));
    expect(liquidMeshes(scene).map((m) => m.visible)).toEqual([false, false]);

    gpuPassHides.set([]);
    expect(liquidMeshes(scene).map((m) => m.visible)).toEqual([true, true]);
    expect(far!.visible).toBe(true);
    expect([library.ripples.hidden, library.fluid.underwater.included]).toEqual([false, true]);
    library.fluid.underwater.update(underPool(), null);
    expect([library.fluid.underwater.u.active.value, library.fluid.underwater.u.inside.value]).toEqual([1, 1]);
    expect(library.ripples.update(r as never, [10, 2, 10], 1.02)).toBe(true);
    expect(r.computes).toBe(1);

    draws.dispose();
    library.dispose();
    expect(gpuPassHides.present().fluids).toBeUndefined();
  });

  it('the bench switches: liquid undrawn, the underwater stage left out, the flat look', () => {
    expect([voxelLiquidFromUrl(''), voxelLiquidFromUrl('?voxelLiquid=off')]).toEqual([true, false]);
    expect([fluidUnderwaterFromUrl(''), fluidUnderwaterFromUrl('?fluidUnderwater=off'), fluidUnderwaterFromUrl('?fluidUnderwater=0')]).toEqual([true, false, false]);
    expect([fluidLookFlatFromUrl(''), fluidLookFlatFromUrl('?fluidLook=flat')]).toEqual([false, true]);
    const env = { time: null, wind: () => null } as never;
    const allowed = new Underwater(env);
    const left = new Underwater(env, undefined, false);
    for (const u of [allowed, left]) u.watch(() => null, () => true);
    expect([allowed.included, left.included]).toEqual([true, false]);
    expect(left.present).toBe(true);
  });
});
