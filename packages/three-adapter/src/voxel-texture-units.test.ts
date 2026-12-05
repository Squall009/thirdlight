/**
 * The texture units every voxel program binds under the worst scene, counted on the programs three builds (WGSL, no
 * GPU) as the texture-unit guard counts a pipeline's: a stage past the low tier's 16 sampled textures fails validation
 * on the Iris Xe and draws a plain fallback (texture-unit-guard.ts). The scene has the sun's shadow with contact
 * shadows and the sun field's march, the light volume, the local lights' clusters with their shadows and tables,
 * ambient occlusion and reflections, the environment, projected decals and see-through armed with its cell mask. The
 * programs are drawn by the real views over a real derive: the near surface with texture sets, kit pieces wearing a
 * textured kit material, the liquid and the gas of a chunk, the far shade, and a ground-cover species' draw.
 *
 * A ratchet: a program at or under the budget stays there; a program over it today is listed with its count and may
 * not grow, and leaves the list once it fits.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import * as TSL from 'three/tsl';
import { SEE_THROUGH_DEFAULTS, type ScatterRule } from '@thirdlight/project-model';
import {
  buildApron,
  chunkGrid,
  createWorldStore,
  deriveWithApron,
  farBricksFromFaces,
  FloatingOrigin,
  jobRadius,
  joinSectionsForDraw,
  MATERIAL_BITS,
  SHADER_BORDER_CELLS,
  SHADER_READ_DEPTH_CELLS,
  shaderGridSide,
  SHAPE_FULL,
  VOXEL_ROLE,
  VOXEL_SIZE_M,
  WETNESS_MAX,
  WORLD_RULES,
  worldPieceTable,
  type FarNodeDraw,
  type PaletteStore,
  type PieceTable,
} from '@thirdlight/voxel';

import { COVER_DRAW_KEY, coverPointsPlacement, installCoverPlacement } from './cover-gpu';
import { planCover } from './cover-placement';
import { decalVariant, ProjectedDecals } from './projected-decals';
import { SeeThroughView } from './see-through';
import { libraryScene, SHADER_TYPE_MATERIALS, stageTexturesOfMesh } from './test-wgsl';
import { worstRenderer, worstScene } from './test-worst-scene';
import { LIT_TEXTURE_UNITS } from './texture-units';
import { VoxelChunkView, voxelStandInLook } from './voxel-chunk-view';
import { VoxelFarView } from './voxel-far-mesh';
import { kitLookMaterial, type VoxelKitLook } from './voxel-kit-look';
import { VoxelKitMeshes, type VoxelKitRecordLike } from './voxel-kit-pieces';
import { VoxelFluidLooks } from './voxel-liquid-draw';
import { voxelRecordLooks, type VoxelLookRecord } from './voxel-material-looks';
import { createVoxelSurface, type VoxelGridRenderer } from './voxel-surface';

const grid = chunkGrid(32);
const GROUND = 1;
const STONE = 3;
const WATER = 7;
const MIST = 31;
const LAYOUT = { cellMetres: VOXEL_SIZE_M, side: shaderGridSide(grid.edge), border: SHADER_BORDER_CELLS, materialBits: MATERIAL_BITS, wetnessMax: WETNESS_MAX, readDepthCells: SHADER_READ_DEPTH_CELLS };
const GRASS: ScatterRule = { id: 'grass', asset: { assetId: 'tuft' }, density: 2, cover: true, coverDistance: 40 };
const RECORDS: VoxelLookRecord[] = [
  { materialId: 'ground', shader: 'standard', params: {}, voxel: { id: GROUND, use: 'terrain' } },
  { materialId: 'stone', shader: 'standard', params: {}, voxel: { id: STONE, use: 'construction' } },
  { materialId: 'water', shader: 'standard', params: {}, voxel: { id: WATER, use: 'liquid' } },
  { materialId: 'mist', shader: 'standard', params: {}, voxel: { id: MIST, use: 'gas', gas: { color: '#808080', density: 0.5 } } },
];

/**
 * Programs over the budget today, with the textures their fragment stage binds: each may not grow, and an entry goes
 * once its program fits (the near voxel and kit programs are brought within it with the material thumbnails, the rest
 * with the far shade's and see-through's packing).
 */
const OVER_TODAY: Readonly<Record<string, number>> = {
  'near surface': 18,
  'near surface + decals': 20,
  'kit pieces + decals': 17,
  'far shade': 20,
};

/** A WebGPU-like uploader (the far view takes its visibility pass there). */
function gpuLike(): VoxelGridRenderer {
  const device = { queue: { writeTexture: () => undefined } };
  return { backend: { isWebGPUBackend: true, device, get: () => ({ texture: {} }), copyTextureToTexture: () => undefined } as VoxelGridRenderer['backend'], initTexture: () => undefined, copyTextureToTexture: () => undefined };
}

/** Ground, a stone wall with a kit on its edges, a pool of water and a box of mist. */
function world(): PaletteStore {
  const s = createWorldStore(grid);
  const set = (x: number, y: number, z: number, material: number, role: number): void => s.setVoxel(x, y, z, { material, role, shape: 15, wetness: 0 });
  for (let x = 0; x < 32; x++) for (let z = 0; z < 32; z++) for (let y = 0; y < 4; y++) set(x, y, z, GROUND, VOXEL_ROLE.terrain);
  for (let x = 4; x < 12; x++) for (let y = 4; y < 10; y++) set(x, y, 2, STONE, VOXEL_ROLE.wall);
  for (let x = 16; x < 24; x++) for (let z = 16; z < 24; z++) set(x, 3, z, WATER, VOXEL_ROLE.liquid);
  for (let x = 4; x < 10; x++) for (let y = 6; y < 10; y++) for (let z = 12; z < 18; z++) set(x, y, z, MIST, VOXEL_ROLE.gas);
  return s;
}

/** A level-2 far node of flat ground as the far field's bricks. */
function brickNode(): FarNodeDraw {
  const s = createWorldStore(grid);
  for (let x = -4; x < 36; x++) for (let z = -4; z < 36; z++) for (let y = 28; y < 44; y++) s.setVoxel(x, y, z, { material: STONE, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 });
  return { level: 2, nx: 0, ny: 1, nz: 0, bricks: farBricksFromFaces(grid, s, [0, 1, 0], 1) };
}

/** A kit's textured look (a kit material's colour, normal and ORM maps: three textures). */
function texturedLook(): VoxelKitLook {
  const tex = (): THREE.DataTexture => {
    const t = new THREE.DataTexture(new Uint8Array([200, 120, 60, 255]), 1, 1);
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    return t;
  };
  const orm = tex();
  return { map: tex(), normalMap: tex(), roughnessMap: orm, metalnessMap: orm, aoMap: orm, color: new THREE.Color(1, 1, 1), roughness: 1, metalness: 0, normalScale: new THREE.Vector2(1, 1), aoMapIntensity: 1 };
}

/** The voxel programs, each a mesh as its view draws it, in one scene. */
async function voxelPrograms(scene: THREE.Scene): Promise<Record<string, THREE.Mesh>> {
  const surface = createVoxelSurface(LAYOUT, { look: voxelRecordLooks(RECORDS, voxelStandInLook), blendMetres: 0.25 });
  const mesh = { assetId: 'board', digest: 'b'.repeat(64) };
  const records: VoxelKitRecordLike[] = [{ voxelKitId: 'stone', materials: [STONE], slots: { 'edge-out-top': { meshes: [{ mesh }] }, 'edge-out-vertical': { meshes: [{ mesh }] } } }];
  const kits = new VoxelKitMeshes();
  kits.add(mesh, new THREE.BoxGeometry(0.5, 0.06, 0.06));
  const table: PieceTable = worldPieceTable(records, 0);
  const view = new VoxelChunkView({ grid, origin: new FloatingOrigin({ grid }), surface, renderer: gpuLike(), fluids: new VoxelFluidLooks(null, () => 0x2a5fc0, false) });
  view.setKits(kits.set(table, records));
  scene.add(view.root);
  const s = world();
  const d = deriveWithApron(grid, WORLD_RULES, buildApron(s, 0, 0, 0, jobRadius(WORLD_RULES)), (out) => s.exportChunk(0, 0, 0, out), undefined, 0, { table, chunk: [0, 0, 0] });
  const j = joinSectionsForDraw(grid.edge, grid.edge, [d], view.cells);
  view.set(0, 0, 0, { ground: j.ground, base: j.base, instances: j.instances, solid: j.solid, liquid: j.liquid ?? null, gas: j.gas ?? null }, 0);
  const far = new VoxelFarView({ grid, origin: new FloatingOrigin({ grid, rebaseDistanceM: 512, origin: { x: 0, y: 0, z: 0 } }), surface, renderer: gpuLike() });
  far.apply({ added: [brickNode()], removed: [] }, undefined);
  scene.add(far.root);
  scene.updateMatrixWorld();
  const programs: Record<string, THREE.Mesh> = {};
  view.root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh !== true) return;
    if (m.userData['voxelKitPiece'] === true) programs['kit pieces'] ??= m;
    else if (m.name === 'voxel liquid') programs['liquid'] ??= m;
    else if (m.name === 'voxel gas') programs['gas'] ??= m;
    else if (m.material === surface.material) programs['near surface'] ??= m;
  });
  // The pieces wear a kit material's textured look (a kit naming a project material), as a kit with a set draws.
  if (programs['kit pieces'] !== undefined) programs['kit pieces'].material = kitLookMaterial(texturedLook(), false);
  const shade = far.root.children.find((c) => c.name === 'voxel-far shade') as THREE.Mesh | undefined;
  if (shade !== undefined) programs['far shade'] = shade;
  // A ground-cover species: its model's foliage material drawn at the cover's points.
  installCoverPlacement();
  const foliage = SHADER_TYPE_MATERIALS.find((m) => m.shader === 'foliage')!;
  const { meshes } = await libraryScene([foliage], new THREE.Scene());
  const plan = planCover(GRASS, 40, { distances: [0], culls: false, radius: 0.3 }, 16);
  const cover = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.8, 0.1), meshes[foliage.materialId]!.material as THREE.Material);
  const blocks = new THREE.DataTexture(new Float32Array(1024 * 4), 1024, 1, THREE.RGBAFormat, THREE.FloatType);
  const points = new THREE.DataTexture(new Float32Array(1024 * 4 * 16), 1024, 16, THREE.RGBAFormat, THREE.FloatType);
  cover.userData[COVER_DRAW_KEY] = coverPointsPlacement({ ring: plan.rings[0]!, plan, rule: { ...GRASS, align: 1 }, blocks, points, chunk: [16, 16], eye: TSL.uniform(new THREE.Vector2()), local: new THREE.Matrix4() });
  (cover as unknown as { count: number }).count = 512;
  scene.add(cover);
  programs['ground cover'] = cover;
  return programs;
}

/** Each voxel program's sampled textures by stage under the worst scene, with decals on the programs decals reach. */
async function countUnits(): Promise<Record<string, { vertex: number; fragment: number; names: string[] }>> {
  const r = worstRenderer();
  const scene = worstScene({ voxel: true });
  // See-through armed on the renderer (a camera's Occlusion "See through"): every program is built with its mask.
  new SeeThroughView({ matrix: () => false, drawn: () => [], components: () => ({}), cameraTarget: () => null }, { ...SEE_THROUGH_DEFAULTS, enabled: true }).update(r, new THREE.PerspectiveCamera(), 0);
  const programs = await voxelPrograms(scene);
  const decals = new ProjectedDecals();
  const counts: Record<string, { vertex: number; fragment: number; names: string[] }> = {};
  for (const [name, mesh] of Object.entries(programs)) {
    mesh.receiveShadow = true;
    counts[name] = stageTexturesOfMesh(r, scene, mesh);
    if (name === 'near surface' || name === 'kit pieces') {
      const own = mesh.material as THREE.Material;
      mesh.material = decalVariant(own, decals);
      counts[`${name} + decals`] = stageTexturesOfMesh(r, scene, mesh);
      mesh.material = own;
    }
  }
  return counts;
}

describe('voxel programs and the texture-unit budget', () => {
  it('every voxel program under the worst scene binds at most the budget a stage, or no more than it bound when listed over it', async () => {
    const counts = await countUnits();
    console.log(`voxel program texture units (vertex/fragment): ${Object.entries(counts).map(([k, c]) => `${k} ${c.vertex}/${c.fragment}`).join(', ')}`);
    for (const name of ['near surface', 'near surface + decals', 'kit pieces', 'kit pieces + decals', 'liquid', 'gas', 'far shade', 'ground cover']) expect(counts[name], `${name} was not built`).toBeDefined();
    const wrong: string[] = [];
    for (const [name, c] of Object.entries(counts)) {
      const listed = OVER_TODAY[name];
      if (c.vertex > LIT_TEXTURE_UNITS) wrong.push(`${name}: its vertex stage binds ${c.vertex}`);
      if (listed === undefined && c.fragment > LIT_TEXTURE_UNITS) wrong.push(`${name}: binds ${c.fragment} > ${LIT_TEXTURE_UNITS} (${c.names.join(', ')})`);
      if (listed !== undefined && c.fragment > listed) wrong.push(`${name}: binds ${c.fragment}, listed over the budget at ${listed}: it may not grow (${c.names.join(', ')})`);
      if (listed !== undefined && c.fragment <= LIT_TEXTURE_UNITS) wrong.push(`${name}: binds ${c.fragment}, within the budget: remove it from OVER_TODAY`);
    }
    for (const name of Object.keys(OVER_TODAY)) if (counts[name] === undefined) wrong.push(`${name}: listed in OVER_TODAY but not built`);
    expect(wrong).toEqual([]);
    // It builds about ten large programs: past vitest's 5 s on a loaded host.
  }, 120_000);
});
