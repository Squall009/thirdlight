/**
 * The texture units every voxel program binds under the worst scene, counted on the programs three builds (WGSL, no
 * GPU) as the texture-unit guard counts a pipeline's: a stage past the low tier's 16 sampled textures fails validation
 * on the Iris Xe and draws a plain fallback (texture-unit-guard.ts). The scene has the sun's shadow with contact
 * shadows and the sun field's march, the light volume, the local lights' clusters with their shadows and tables,
 * ambient occlusion and reflections, the environment, projected decals and see-through armed with its cell mask. The
 * programs are drawn by the real views over a real derive: the near surface with texture sets, flat and carved, kit pieces wearing a
 * textured kit material, the liquid of a chunk, the fog march and its composite (fog-march.ts), the far fog (voxel-far-gas.ts), the far shade (the visibility pass's one shade), the far
 * bricks' direct march (the pass off: `?farVisibility=off`, or no visibility pass), the far meshes, and a ground-cover
 * species' draw.
 *
 * Left out of the worst case: the liquid has no normal map and no graph (its look library's default; a normal map is
 * one texture more). The kit pieces wear a glowing textured kit material (its glow masked by the ORM it already
 * binds) tinted by their cells' materials (the surface's table, a storage buffer): neither binds a texture. Static
 * props' surface-cache read is counted with the lit mesh kinds (lit-texture-units.test.ts).
 *
 * A bound: every voxel program within the budget a stage (the near surface, flat and carved, and kit pieces, each with decals and
 * without, named; then the far shade, the direct march, the far meshes and every other), drawn with the material its object draws (a local-light mode's
 * variant), and its fragment stage within WebGPU's default storage buffers, where the tables read by index went.
 * The material pool's albedo has two slot classes (voxel-material-pool.ts): the near surface binds the three full maps
 * and the quarter albedo, the far shade the quarter albedo alone (its normal and ORM are the side's means), which is
 * what leaves the near surface with decals at the budget.
 */
import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import * as TSL from 'three/tsl';
import { LIGHTING_TIER_SETTINGS, SEE_THROUGH_DEFAULTS, type FogTierSettings, type ScatterRule } from '@thirdlight/project-model';
import {
  buildApron,
  chunkGrid,
  createWorldStore,
  deriveWithApron,
  farBricksFromFaces,
  FAR_VERTEX_BYTES,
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
import { LIT_TEXTURE_UNITS, STAGE_STORAGE_BUFFERS } from './texture-units';
import { drawMode, isLit, localLightVariant } from './local-lights';
import { VoxelChunkView, voxelStandInLook } from './voxel-chunk-view';
import { VoxelFarView } from './voxel-far-mesh';
import { kitLookMaterial, type VoxelKitLook } from './voxel-kit-look';
import { VoxelKitMeshes, type VoxelKitRecordLike } from './voxel-kit-pieces';
import { VoxelFluidLooks } from './voxel-liquid-draw';
import { voxelRecordLooks, type VoxelLookRecord } from './voxel-material-looks';
import type { VoxelGridRenderer } from './voxel-grid-store';
import { VoxelReliefDraw } from './voxel-relief-draw';
import { createVoxelSurface } from './voxel-surface';
import { VoxelIndoorLight } from './voxel-indoor-light';
import { VoxelVolumeLight } from './voxel-light-volume-read';
import { FogMarch } from './fog-march';
import { countingRenderer, gasSource, marchWith, walkThrough } from './fog-march-fixture';
import { EyeNodes } from './view-eyes';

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

/** A level-2 far node beside the brick node drawn as a mesh (one triangle). */
function meshNode(): FarNodeDraw {
  return { level: 2, nx: 1, ny: 1, nz: 0, mesh: { vertexCount: 3, vertices: new Uint8Array(3 * FAR_VERTEX_BYTES).map((_, i) => (i % FAR_VERTEX_BYTES === 0 ? 40 + i : 0)), indices: new Uint16Array([0, 1, 2]), skirtTriangles: 0 } };
}

/** A kit's textured look (a kit material's colour, normal and ORM maps: three textures), glowing. */
function texturedLook(): VoxelKitLook {
  const tex = (): THREE.DataTexture => {
    const t = new THREE.DataTexture(new Uint8Array([200, 120, 60, 255]), 1, 1);
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    return t;
  };
  const orm = tex();
  return { map: tex(), normalMap: tex(), roughnessMap: orm, metalnessMap: orm, aoMap: orm, color: new THREE.Color(1, 1, 1), roughness: 1, metalness: 0, normalScale: new THREE.Vector2(1, 1), aoMapIntensity: 1, emissive: new THREE.Color(2, 1, 0) };
}

/** The untinted look a kit piece's program is compared with. */
const UNTINTED = 'untintedLook';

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
  const far = new VoxelFarView({ grid, origin: new FloatingOrigin({ grid, rebaseDistanceM: 512, origin: { x: 0, y: 0, z: 0 } }), surface, renderer: gpuLike(), gasLook: (id) => view.gases.gasLook(id) });
  // The brick node with a bank of mist over it (its gas channel's boxes): the far fog's own program beside the shade.
  far.apply({ added: [{ ...brickNode(), gas: Uint16Array.of(0, 0, 8, 8, 0, 40, 128, MIST) }], removed: [] });
  scene.add(far.root);
  scene.updateMatrixWorld();
  const programs: Record<string, THREE.Mesh> = {};
  view.root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh !== true) return;
    if (m.userData['voxelKitPiece'] === true) programs['kit pieces'] ??= m;
    else if (m.name === 'voxel liquid') programs['liquid'] ??= m;
    else if (m.material === surface.material) programs['near surface'] ??= m;
  });
  programs['carved'] = new VoxelReliefDraw(view.root, surface, true, 0).mesh;
  // The pieces wear a kit material's textured look (a kit naming a project material), as a kit with a set draws, tinted
  // by their cells' materials as the view draws them; the untinted look beside it shows what the tint costs.
  const piece = programs['kit pieces'];
  if (piece !== undefined) {
    expect((piece.material as THREE.Material).name).toMatch(/\(cell tint\)$/);
    const look = kitLookMaterial(texturedLook(), false);
    piece.material = surface.pieceTint.of(look);
    piece.userData[UNTINTED] = look;
  }
  const shade = far.root.children.find((c) => c.name === 'voxel-far shade') as THREE.Mesh | undefined;
  if (shade !== undefined) programs['far shade'] = shade;
  const fog = far.media.gas?.root.children.find((c) => c.name.startsWith('voxel-far-gas')) as THREE.Mesh | undefined;
  if (fog !== undefined) programs['far fog'] = fog;
  // The visibility pass off: the bricks march and shade each fragment in the frame; a node drawn as a mesh beside them.
  const direct = new VoxelFarView({ grid, origin: new FloatingOrigin({ grid, rebaseDistanceM: 512, origin: { x: 0, y: 0, z: 0 } }), surface, renderer: gpuLike(), visibility: false });
  direct.apply({ added: [brickNode(), meshNode()], removed: [] });
  scene.add(direct.root);
  scene.updateMatrixWorld();
  direct.root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh !== true) return;
    const name = (m.material as THREE.Material).name;
    if (name === 'voxel far bricks') programs['far direct march'] ??= m;
    else if (name === 'voxel far field') programs['far meshes'] ??= m;
  });
  // A ground-cover species: its model's foliage material drawn at the cover's points.
  installCoverPlacement();
  const foliage = SHADER_TYPE_MATERIALS.find((m) => m.shader === 'foliage')!;
  const { meshes } = await libraryScene([foliage], new THREE.Scene());
  const plan = planCover(GRASS, 40, { distances: [0], culls: false, radius: 0.3 }, 16);
  const cover = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.8, 0.1), meshes[foliage.materialId]!.material as THREE.Material);
  const blocks = new THREE.DataTexture(new Float32Array(1024 * 4), 1024, 1, THREE.RGBAFormat, THREE.FloatType);
  const points = new THREE.DataTexture(new Float32Array(1024 * 4 * 16), 1024, 16, THREE.RGBAFormat, THREE.FloatType);
  cover.userData[COVER_DRAW_KEY] = coverPointsPlacement({ ring: plan.rings[0]!, plan, rule: { ...GRASS, align: 1 }, blocks, points, chunk: [16, 16], eyes: new EyeNodes(true), local: new THREE.Matrix4() });
  (cover as unknown as { count: number }).count = 512;
  scene.add(cover);
  programs['ground cover'] = cover;
  return programs;
}

/**
 * The fog march's two programs under `scene`'s lights at a tier's fog row: the march (its target's quad) and its
 * composite over the picture (the picture a texture here, as the stack's scene pass hands it). `presence`: the march
 * once a walker pressed into an interactive gas (it reads fog's presence field), the row's interactive fog on.
 */
function marchPrograms(r: ReturnType<typeof worstRenderer>, scene: THREE.Scene, row: FogTierSettings, presence = false): Record<string, THREE.Mesh> {
  const lights = scene.children.filter((o) => (o as { isLight?: boolean }).isLight === true);
  let march = new FogMarch(() => row);
  if (presence) {
    const look = { colour: [0.8, 0.85, 0.9] as [number, number, number], perMetre: 0.5, lit: 1, glow: 0, noiseMetres: 0, regrowSeconds: 4 };
    const made = marchWith({ ...row, interactive: true }, gasSource(new Map([[4010, look]])));
    walkThrough(made.march, made.interaction, countingRenderer(), 2);
    march = made.march;
    if (!march.stage().key.endsWith('/presence')) throw new Error('the march does not read the presence field');
  }
  const built = march.stage().build({
    color: TSL.texture(new THREE.DataTexture(new Uint8Array(4), 1, 1)),
    depth: TSL.texture(new THREE.DepthTexture(4, 4)),
    invProjection: TSL.uniform(new THREE.Matrix4()),
    cameraWorld: TSL.uniform(new THREE.Matrix4()),
    lights: () => lights,
    scale: 1,
    temporal: true,
  });
  const composite = new THREE.Mesh(new THREE.PlaneGeometry(), new MeshBasicNodeMaterial());
  (composite.material as MeshBasicNodeMaterial).fragmentNode = built.node;
  // Its target's program is given its march when the composite's program is built (three's RTTNode.setup).
  stageTexturesOfMesh(r, scene, composite);
  const suffix = presence ? ' + presence' : '';
  return { [`fog march${suffix}`]: (built.target as { _quadMesh: THREE.Mesh })._quadMesh, [`fog march composite${suffix}`]: composite };
}

/**
 * Each voxel program's sampled textures by stage under the worst scene, with decals on the programs decals reach.
 * `low`: the scene as the low tier lights it (no light volume: its stand-in in its place), the fog march's programs
 * alone at low's fog row; else at high's (the most sun reads a step).
 */
async function countUnits(low = false): Promise<Record<string, { vertex: number; fragment: number; names: string[]; fragmentBuffers: number }>> {
  const r = worstRenderer();
  const scene = worstScene({ voxel: true });
  if (low) {
    scene.remove(...scene.children.filter((o) => o instanceof VoxelVolumeLight));
    scene.add(new VoxelIndoorLight());
  }
  // See-through armed on the renderer (a camera's Occlusion "See through"): every program is built with its mask.
  new SeeThroughView({ matrix: () => false, drawn: () => [], components: () => ({}), cameraTarget: () => null }, { ...SEE_THROUGH_DEFAULTS, enabled: true }).update(r, new THREE.PerspectiveCamera(), 0);
  const row = LIGHTING_TIER_SETTINGS[low ? 'low' : 'high'].fog;
  const programs = { ...(await voxelPrograms(scene)), ...marchPrograms(r, scene, row), ...marchPrograms(r, scene, row, true) };
  const decals = new ProjectedDecals();
  const counts: Record<string, { vertex: number; fragment: number; names: string[]; fragmentBuffers: number }> = {};
  for (const [name, mesh] of Object.entries(programs)) {
    if (low && !name.startsWith('fog march') && name !== 'far fog') continue;
    mesh.receiveShadow = true;
    // The material the renderer draws the object with: its local-light mode's variant where it sets one.
    const given = mesh.material as THREE.Material;
    const mode = isLit(given) ? drawMode(mesh, given) : 'pixel';
    if (mode !== 'pixel') mesh.material = localLightVariant(given, mode);
    counts[name] = stageTexturesOfMesh(r, scene, mesh);
    const untinted = mesh.userData[UNTINTED] as THREE.Material | undefined;
    if (untinted !== undefined) {
      const tinted = mesh.material;
      mesh.material = untinted;
      counts[`${name} (untinted)`] = stageTexturesOfMesh(r, scene, mesh);
      mesh.material = tinted;
    }
    if (name === 'near surface' || name === 'carved' || name === 'kit pieces') {
      const own = mesh.material as THREE.Material;
      mesh.material = decalVariant(own, decals);
      counts[`${name} + decals`] = stageTexturesOfMesh(r, scene, mesh);
      mesh.material = own;
    }
  }
  return counts;
}

/** The worst scene's counts at high, built once for the tests that read them. */
let worstAtHigh: ReturnType<typeof countUnits> | null = null;
const worstCounts = (): ReturnType<typeof countUnits> => (worstAtHigh ??= countUnits());

describe('voxel programs and the texture-unit budget', () => {
  it('every voxel program under the worst scene binds at most the budget a stage: near, near + decals, carved, carved + decals, kit, kit + decals, then the far shade, the direct march, the far meshes and every other', async () => {
    const counts = await worstCounts();
    console.log(`voxel program texture units (vertex/fragment, fragment storage buffers): ${Object.entries(counts).map(([k, c]) => `${k} ${c.vertex}/${c.fragment}, ${c.fragmentBuffers}`).join('; ')}`);
    for (const [k, c] of Object.entries(counts)) console.log(`${k} fragment textures: ${c.names.join(', ')}`);
    const named = ['near surface', 'near surface + decals', 'carved', 'carved + decals', 'kit pieces', 'kit pieces + decals', 'far shade', 'far direct march', 'far meshes', 'far fog', 'liquid', 'fog march', 'fog march composite', 'fog march + presence', 'ground cover'];
    for (const name of named) expect(counts[name], `${name} was not built`).toBeDefined();
    const wrong: string[] = [];
    for (const [name, c] of Object.entries(counts)) {
      if (c.vertex > LIT_TEXTURE_UNITS) wrong.push(`${name}: its vertex stage binds ${c.vertex}`);
      if (c.fragment > LIT_TEXTURE_UNITS) wrong.push(`${name}: binds ${c.fragment} > ${LIT_TEXTURE_UNITS} (${c.names.join(', ')})`);
      if (c.fragmentBuffers > STAGE_STORAGE_BUFFERS) wrong.push(`${name}: its fragment stage binds ${c.fragmentBuffers} storage buffers > ${STAGE_STORAGE_BUFFERS}`);
    }
    expect(wrong).toEqual([]);
    // The pieces' cell tint reads the surface's table, a storage buffer: no texture more than the untinted look.
    const tinted = counts['kit pieces']!;
    const untinted = counts['kit pieces (untinted)']!;
    expect([tinted.fragment, tinted.fragmentBuffers]).toEqual([untinted.fragment, untinted.fragmentBuffers + 1]);
    // The fog march lit with the light volume (medium and high): the density window, how far its air is empty, the noise, the scene's
    // depth, the sun field's shade lines, the volume's pool and index, and the local lights' shadow atlas (their lists a storage
    // buffer beside the sun field's cover); no texture of the key light's map or the light tables. Its composite reads
    // the picture, the march's two textures (the fog, how far each texel marched) and the depth.
    expect([counts['fog march']!.vertex, counts['fog march']!.fragment, counts['fog march']!.fragmentBuffers, counts['fog march composite']!.vertex, counts['fog march composite']!.fragment]).toEqual([0, 8, 2, 0, 4]);
    // Reading fog's presence field (interactive fog, once something pressed): one texture more, the field's state.
    expect([counts['fog march + presence']!.vertex, counts['fog march + presence']!.fragment, counts['fog march composite + presence']!.fragment]).toEqual([0, 9, 4]);
    // The far fog's own program (beside the far shade, which it adds nothing to): see-through's cell mask, the sun
    // field's shade lines, the volume's pool and index and the local lights' shadow atlas; the field's cover and the
    // lights' lists in storage buffers. No light tables.
    expect([counts['far fog']!.vertex, counts['far fog']!.fragment, counts['far fog']!.fragmentBuffers]).toEqual([0, 5, 2]);
    // It builds about ten large programs: past vitest's 5 s on a loaded host.
  }, 120_000);

  it('binds the material pool\'s two albedo classes where they are read: the near surface the three full maps and the quarter albedo (15, with decals 16), the far shade the quarter albedo alone (16, two of them the page and samples of the baked light), no normal or ORM array', async () => {
    const counts = await worstCounts();
    // The material pool's arrays a program binds (the surface's neutral arrays stand for them here, named by array).
    const arrays = (name: string): string[] => counts[name]!.names.map((n) => /voxel (\w+) array \(neutral\)/.exec(n)?.[1]).filter((a): a is string => a !== undefined).sort();
    expect(arrays('near surface')).toEqual(['albedo', 'normal', 'orm', 'quarter']);
    expect(arrays('near surface + decals')).toEqual(['albedo', 'normal', 'orm', 'quarter']);
    expect(arrays('far shade')).toEqual(['quarter']);
    expect([arrays('kit pieces + decals').length, arrays('far direct march').length]).toEqual([0, 0]);
    expect([counts['near surface']!.fragment, counts['near surface + decals']!.fragment, counts['far shade']!.fragment]).toEqual([15, 16, 16]);
  }, 120_000);

  it('the fog march at low (no light volume: the flat term under the stand-in) binds no volume texture: the window, how far its air is empty, the noise, the depth, the shade lines and the lamps\' atlas', async () => {
    const counts = await countUnits(true);
    console.log(`fog march at low (vertex/fragment, fragment storage buffers): ${['fog march', 'fog march composite'].map((k) => `${k} ${counts[k]!.vertex}/${counts[k]!.fragment}, ${counts[k]!.fragmentBuffers}; ${counts[k]!.names.join(', ')}`).join('; ')}`);
    // The local lights' shadow atlas one more (their lists a storage buffer) while the row reads lamps (lampStride above 0).
    const lamps = LIGHTING_TIER_SETTINGS.low.fog.lampStride > 0 ? 1 : 0;
    expect([counts['fog march']!.vertex, counts['fog march']!.fragment, counts['fog march']!.fragmentBuffers, counts['fog march composite']!.vertex, counts['fog march composite']!.fragment]).toEqual([0, 5 + lamps, 1 + lamps, 0, 4]);
    // With the presence field read (low's row with interactive fog on): the field's state one more.
    expect([counts['fog march + presence']!.vertex, counts['fog march + presence']!.fragment, counts['fog march composite + presence']!.fragment]).toEqual([0, 6 + lamps, 4]);
    // The far fog at low: see-through's cell mask, the shade lines and the lamps' atlas (their lists and the field's
    // cover storage buffers); no volume. It reads the lamps once a pixel at every tier (no stride).
    console.log(`far fog at low: ${counts['far fog']!.vertex}/${counts['far fog']!.fragment}, ${counts['far fog']!.fragmentBuffers}; ${counts['far fog']!.names.join(', ')}`);
    expect([counts['far fog']!.vertex, counts['far fog']!.fragment, counts['far fog']!.fragmentBuffers]).toEqual([0, 3, 2]);
  }, 120_000);
});
