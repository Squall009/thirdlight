/**
 * The place the carved walls are looked at and measured in (relief-run.ts): on a paved square a brick house, a house of
 * cut stone and a rubble wall, and beside them a sample of each material with a stair, a wall with windows and a slab
 * overhead, which has every kind of edge a building has. Behind them stand a house of cut stone as the editor's
 * Structure tool makes one, turned (its blocks are a grid of its own), and a brick wall with a hole broken through it.
 * The materials' sets carry the heights the walls are carved to
 * (relief-looks.ts). The space bar steps through the views. Engine-owned test data, the same on every build.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { canonicalStructureDefinition, chunkGrid, createWorldStore, SHAPE_FULL, VOXEL_ROLE, voxel, type PaletteStore, type StructureDefinition } from '@thirdlight/voxel';
import { VOXEL_WORLDS_FOLDER, writeVoxelWorld } from '@thirdlight/workspace';

import { putVoxel } from '../voxel-bench/scenes';
import { sceneCameraRotation } from '../voxel-bench/scene-cameras';
import { yawOf } from '../voxel-bench/lighting-cameras';
import { generateStructure } from '../voxel-bench/structure-houses';
import { TEST_WORLD_ID } from '../voxel-bench/stream-node';
import { PLACEHOLDER_MAPS, placeholderMaps } from '../voxel-bench/texture-sets';
import { placeholderKtx2 } from '../voxel-bench/texture-sets-ktx2';
import { PERF_ROOT, type PerfBackend } from './backend';
import { publishBehaviorVia, type CommandFn } from './build';
import type { BehaviorPlan } from './generate';
import { reliefLook, RELIEF_SETS, type ReliefSet } from './relief-looks';

/** The counter that says which view is on (`ctx.game`, read from the game's observation), and the key that shows the next. */
export const VIEW_COUNTER = 'view';
export const VIEW_KEY = 'Space';

type P3 = readonly [number, number, number];
export interface ReliefView {
  readonly name: string;
  readonly eye: P3;
  /** What the picture's middle looks at (metres). */
  readonly at: P3;
  readonly shows: string;
}

/** The views, in the order the key steps through them (metres; +x east, +z south). */
export const RELIEF_VIEWS: readonly ReliefView[] = Object.freeze([
  { name: 'square', eye: [1.5, 3.2, 15], at: [-0.5, 1.8, -2], shows: 'the square with both houses' },
  { name: 'brick-corner', eye: [-0.4, 1.65, 1.9], at: [-2.15, 1.55, 0], shows: 'the brick house\'s corner from arm\'s length and a half' },
  { name: 'brick-close', eye: [-1.35, 1.7, 0.62], at: [-2.05, 1.6, -0.05], shows: 'the same corner from under a metre' },
  { name: 'brick-along', eye: [-1.75, 1.6, 0.35], at: [-6, 1.35, -0.1], shows: 'along the brick wall, close to its face' },
  { name: 'brick-window', eye: [-3.9, 1.75, 1.7], at: [-3.6, 1.9, -0.2], shows: 'a window in the brick wall: its inside edges' },
  { name: 'stone-corner', eye: [1.3, 1.65, 1.2], at: [3.1, 1.5, -1], shows: 'the stone house\'s corner' },
  { name: 'stone-up', eye: [2.1, 1.5, 0.3], at: [3.1, 4.6, -1.1], shows: 'the same corner from below, against the sky' },
  { name: 'rubble-corner', eye: [-1, 1.6, 8], at: [-2.6, 0.95, 6.4], shows: 'the end and the turn of the rubble wall' },
  { name: 'samples', eye: [6.5, 2.2, 19.5], at: [6.5, 1.4, 11.5], shows: 'the three samples: brick, cut stone, rubble' },
  { name: 'sample-stair', eye: [5.4, 2.3, 13.6], at: [6.1, 1.1, 11.2], shows: 'the stair and the platform of the cut stone' },
  { name: 'structure-corner', eye: [17.7, 1.65, 27.8], at: [18.6, 1.6, 25.3], shows: 'the corner of the turned house' },
  { name: 'broken-wall', eye: [-15.2, 1.65, 22.9], at: [-15.8, 1.75, 20.5], shows: 'the hole in the brick wall, its broken edge in the carved bricks' },
]);

/** Material ids of the square. */
const M = { gravel: 6, brick: 15, ashlar: 10, rubble: 16, setts: 17, plank: 14, roof: 13, plaster: 12 } as const;

const R = VOXEL_ROLE;
const grid = chunkGrid(32);
/** Cells a metre. */
const CELLS = 2;

/** Copies the cells of `from` that are not air into `to`, moved by `at` (cells). */
function stamp(from: PaletteStore, box: { min: P3; max: P3 }, to: PaletteStore, at: P3): void {
  const v = voxel();
  for (let x = box.min[0]; x <= box.max[0]; x++) for (let z = box.min[2]; z <= box.max[2]; z++) for (let y = box.min[1]; y <= box.max[1]; y++) {
    from.voxelAt(x, y, z, v);
    if (v.material !== 0) to.setVoxel(x + at[0], y + at[1], z + at[2], v);
  }
}

function house(w: number, d: number, storeys: number, wall: number, roof: 'gable' | 'hip', openings: StructureDefinition['openings']): { store: PaletteStore; box: { min: P3; max: P3 } } {
  const def = canonicalStructureDefinition({
    footprint: [{ id: 'main', points: [[0, 0], [w, 0], [w, d], [0, d]] }],
    storeys,
    storeyHeight: 6,
    foundationDepth: 2,
    roof: { shape: roof, overhang: 1, axis: 'x' },
    materials: { wall, floor: M.plank, roof: M.roof, foundation: M.ashlar, stair: M.plank },
    openings,
    stairs: [],
    generator: 1,
  });
  return { store: generateStructure(def, grid), box: { min: [-2, -2, -2], max: [w + 2, storeys * 6 + Math.ceil(Math.min(w, d) / 2) + 4, d + 2] } };
}

/** The house made as an object: where its object stands (metres), how far it is turned, and its sides (cells). */
const TURNED = { position: [16, 0, 20], yawDeg: 25, w: 16, d: 12 } as const;

const windows = (edge: number, storey: number, at: readonly number[]): StructureDefinition['openings'][number][] => at.map((a, k) => ({ id: `w${edge}${storey}${k}`, polygon: 'main', edge, storey, at: a, width: 2, height: 3, sill: 1 }));

/** A sample of a material (cells): a platform, a stair up to it and past it, a wall with windows and a doorway, a slab overhead. */
function sample(s: PaletteStore, ox: number, oz: number, material: number): void {
  const put = (x: number, y: number, z: number, role: number): void => putVoxel(s, ox + x, y, oz + z, material, role);
  for (let x = 0; x < 8; x++) for (let z = 0; z < 5; z++) for (let y = 0; y < 2; y++) put(x, y, z, R.foundation);
  // The stair goes up beside the wall, a cell a step.
  for (let k = 0; k < 6; k++) for (let y = 0; y <= k; y++) for (let z = 1; z < 4; z++) put(-1 - (5 - k), y, z, R.stair);
  for (let x = 1; x < 8; x++) for (let y = 2; y < 9; y++) {
    const open = (x >= 2 && x < 4 && y >= 3 && y < 6) || (x >= 5 && x < 7 && y >= 2 && y < 6);
    if (!open) put(x, y, 0, R.wall);
  }
  for (let y = 2; y < 9; y++) put(7, y, 1, R.wall);
  for (let x = 0; x < 9; x++) for (let z = -1; z < 4; z++) put(x, 9, z, R.floor);
}

/** The square's cells. */
export function reliefWorld(): PaletteStore {
  const s = createWorldStore(grid);
  for (let x = -64; x < 64; x++) for (let z = -64; z < 64; z++) {
    const paved = x >= -26 && x < 30 && z >= -18 && z < 32;
    for (let y = -4; y < 0; y++) putVoxel(s, x, y, z, y === -1 && paved ? M.setts : M.gravel, y === -1 && paved ? R.floor : R.terrain);
  }
  const brick = house(16, 12, 2, M.brick, 'gable', [
    { id: 'door', polygon: 'main', edge: 2, storey: 0, at: 7, width: 2, height: 4, sill: 0 },
    ...windows(2, 0, [2, 12]),
    ...windows(2, 1, [2, 7, 12]),
    ...windows(1, 0, [5]),
    ...windows(1, 1, [5]),
  ]);
  stamp(brick.store, brick.box, s, [-10 * CELLS, 0, -6 * CELLS]);
  const stone = house(12, 12, 2, M.ashlar, 'hip', [
    { id: 'door', polygon: 'main', edge: 2, storey: 0, at: 5, width: 2, height: 4, sill: 0 },
    ...windows(3, 0, [5]),
    ...windows(2, 1, [2, 8]),
    ...windows(3, 1, [2, 8]),
  ]);
  stamp(stone.store, stone.box, s, [3 * CELLS, 0, -7 * CELLS]);
  // The rubble wall: along the square's west side, then a turn, a metre thick at its end.
  for (let y = 0; y < 4; y++) {
    for (let x = -20; x < -5; x++) putVoxel(s, x, y, 12, M.rubble, R.wall);
    for (let z = 6; z < 12; z++) putVoxel(s, -6, y, z, M.rubble, R.wall);
  }
  for (let y = 0; y < 5; y++) for (const [x, z] of [[-6, 12], [-6, 13], [-5, 12], [-5, 13]] as const) putVoxel(s, x, y, z, M.rubble, R.wall);
  // A brick wall and the hole in it, the bricks round that less and less whole toward it.
  for (let x = -40; x < -24; x++) for (let y = 0; y < 8; y++) {
    const off = Math.hypot(x + 32, y - 3.4) - 1.6;
    const whole = off < 0 ? 0 : off < 0.6 ? 2 : off < 1.4 ? 5 : off < 2.4 ? 9 : off < 3.4 ? 13 : SHAPE_FULL;
    if (whole > 0) putVoxel(s, x, y, 40, M.brick, R.wall, whole);
  }
  sample(s, 0, 20, M.brick);
  sample(s, 16, 20, M.ashlar);
  sample(s, -16, 20, M.rubble);
  return s;
}

/** A set's maps at `size`² as KTX2, made once: they are kept by what they look like. */
async function setFiles(set: ReliefSet, size: number): Promise<Record<(typeof PLACEHOLDER_MAPS)[number], Uint8Array>> {
  const l = reliefLook(set);
  const maps = (n: number): ReturnType<typeof placeholderMaps> => placeholderMaps(n, l.tileMetres, l.depthMetres, l.roughness, (u, v) => l.shade(u, v));
  const small = maps(256);
  const key = createHash('sha256').update(small.albedo).update(small.normal).update(small.orm).digest('hex').slice(0, 16);
  const file = (map: string): string => join(PERF_ROOT, 'relief-sets', `${set}-${size}-${key}-${map}.ktx2`);
  const out = {} as Record<(typeof PLACEHOLDER_MAPS)[number], Uint8Array>;
  let made: ReturnType<typeof placeholderMaps> | null = null;
  for (const map of PLACEHOLDER_MAPS) {
    if (!existsSync(file(map))) {
      made ??= maps(size);
      mkdirSync(dirname(file(map)), { recursive: true });
      writeFileSync(file(map), await placeholderKtx2(made[map], size, map));
    }
    out[map] = readFileSync(file(map));
  }
  return out;
}

/** The script that holds the camera at a view and steps to the next when the key goes down. */
function viewScript(): BehaviorPlan {
  const poses = RELIEF_VIEWS.map(({ eye, at }) => ({ eye, q: sceneCameraRotation(yawOf(at[0] - eye[0], at[2] - eye[2]), Math.atan2(eye[1] - at[1], Math.hypot(at[0] - eye[0], at[2] - eye[2]))) }));
  return {
    behaviorId: 'relief-views',
    displayName: 'Views',
    ownedTransforms: ['@self'],
    declaration: { properties: [] },
    source: `
import type { BehaviorContext } from '@thirdlight/runtime';

const POSES: { eye: [number, number, number]; q: [number, number, number, number] }[] = ${JSON.stringify(poses)};

export default {
  instantiate(): { k: number } { return { k: 0 }; },
  step(s: { k: number }, ctx: BehaviorContext): void {
    if (ctx.phase === 'intent' && ctx.input.pressed('jump')) { s.k += 1; ctx.game?.add('${VIEW_COUNTER}', 1); }
    if (ctx.phase !== 'transform') return;
    const { eye, q } = POSES[s.k % POSES.length]!;
    ctx.emit({ kind: 'transform', entityId: ctx.entityId, position: { x: eye[0], y: eye[1], z: eye[2] }, quaternion: q });
  },
  dispose(): void {},
};
`,
  };
}

const WORLD = 'square';
const FOLDER = 'assets/relief-sets';

/** Builds the game on the 3D starter in `projectId` (a new project). `size`: the side of the walls' textures (pixels a 4 m tile). */
export async function buildReliefGame(be: PerfBackend, projectId: string, size: number, log: (s: string) => void): Promise<void> {
  const created = await be.post('/api/v1/admin/projects', { projectId, name: 'Carved walls', template: 'starter-3d' });
  if (created.status !== 201 && created.status !== 200) throw new Error(`project create failed: ${created.status} ${JSON.stringify(created.json).slice(0, 400)}`);
  const p = be.project(projectId);
  const cmd: CommandFn = (op, args) => p.command(op, args);
  const home = join(be.dataRoot, 'projects', projectId);

  // The starter's walker, its camera and its ground go; its sun and sky stay.
  const listed = (await p.query('queryEntities', { limit: 200, offset: 0 }))['entities'] as { id: string; components: Record<string, unknown> }[];
  const rank = (c: Record<string, unknown>): number => (c['virtualCamera'] !== undefined ? 0 : 1);
  for (const e of listed.sort((a, b) => rank(a.components) - rank(b.components))) if (e.id !== 'cam-main' && e.components['light'] === undefined) await cmd('deleteEntity', { entityId: e.id });
  const sun = listed.find((e) => (e.components['light'] as { type?: string } | undefined)?.type === 'directional')!;
  // From the south-west, low enough to rake over the walls that look south.
  await cmd('setComponent', { entityId: sun.id, component: 'light', value: { ...(sun.components['light'] as object), direction: [0.66, -0.56, -0.5], intensity: 3 } });

  const folder = join(home, ...FOLDER.split('/'));
  mkdirSync(folder, { recursive: true });
  for (const set of RELIEF_SETS) {
    const t0 = performance.now();
    for (const [map, bytes] of Object.entries(await setFiles(set, size))) writeFileSync(join(folder, `${set}-${map}.ktx2`), bytes);
    log(`${set} at ${size}²: ${((performance.now() - t0) / 1000).toFixed(0)} s`);
  }
  await cmd('importAssets', { folder: FOLDER });
  const assets = (await p.query('queryAssets', { limit: 100 }))['assets'] as { assetId: string; sourcePath?: string }[];
  const mapsOf = (set: ReliefSet): Record<string, string> => Object.fromEntries(PLACEHOLDER_MAPS.map((map) => {
    const a = assets.find((x) => x.sourcePath === `${FOLDER}/${set}-${map}.ktx2`);
    if (a === undefined) throw new Error(`${set}-${map}.ktx2 was not imported`);
    return [map, a.assetId];
  }));
  // Broken brick shows the rubble behind it (so that is there first).
  const breaks = { looks: [{ material: 'relief-rubble', from: 7 }], edge: 'ragged', inside: 'relief-rubble' };
  for (const [set, id, name] of [['rubble', M.rubble, 'Rubble'], ['brick', M.brick, 'Brick'], ['ashlar', M.ashlar, 'Cut stone'], ['setts', M.setts, 'Setts']] as const) {
    const voxel = { id, use: 'construction', heightDepth: reliefLook(set).depthMetres, surfaces: { wall: mapsOf(set) }, ...(set === 'brick' ? { damage: breaks } : {}) };
    await cmd('setMaterial', { material: { materialId: `relief-${set}`, name, shader: 'standard', params: { color: '#ffffff' }, textures: {}, voxel } });
  }
  for (const [id, name, color, use] of [[M.gravel, 'Gravel', '#8d8a82', 'terrain'], [M.plank, 'Plank', '#9a7b55', 'construction'], [M.roof, 'Roof tile', '#7d4a3a', 'construction'], [M.plaster, 'Plaster', '#d8d0bd', 'construction']] as const) {
    await cmd('setMaterial', { material: { materialId: `relief-${name.toLowerCase().replace(' ', '-')}`, name, shader: 'standard', params: { color }, textures: {}, voxel: { id, use } } });
  }
  const hex = [...TEST_WORLD_ID].map((b) => b.toString(16).padStart(2, '0')).join('');
  writeVoxelWorld(join(home, VOXEL_WORLDS_FOLDER, WORLD), { worldId: hex, edge: 32, layout: 'stacked', footprint: 512 }, reliefWorld());
  await cmd('createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Square', transform: { position: [0, 0, 0] }, components: { voxelWorld: { world: WORLD } } });

  const half = (TURNED.yawDeg * Math.PI) / 360;
  await cmd('createEntity', {
    sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Turned house',
    transform: { position: [...TURNED.position], rotation: [0, Math.sin(half), 0, Math.cos(half)] },
    components: {
      voxelStructure: {
        world: WORLD,
        footprint: [{ id: 'main', points: [[0, 0], [TURNED.w, 0], [TURNED.w, TURNED.d], [0, TURNED.d]] }],
        storeys: 2,
        storeyHeight: 6,
        foundationDepth: 1,
        roof: { shape: 'gable', overhang: 1, axis: 'x' },
        materials: { wall: M.ashlar, floor: M.plank, roof: M.roof, foundation: M.ashlar, stair: M.plank },
        openings: [{ id: 'door', polygon: 'main', edge: 2, storey: 0, at: 7, width: 2, height: 4, sill: 0 }, ...windows(2, 0, [2, 12]), ...windows(2, 1, [2, 7, 12]), ...windows(3, 0, [5]), ...windows(3, 1, [5])],
        stairs: [],
      },
    },
  });

  const views = viewScript();
  await publishBehaviorVia(be, p, cmd, views);
  const first = RELIEF_VIEWS[0]!;
  const camera = String((await cmd('createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'View', transform: { position: [...first.eye] }, components: { virtualCamera: { rig: 'fixed', priority: 50, fovY: 55, near: 0.05, far: 600, blend: 'cut', occlusion: 'none' } } }))['createdId']);
  await cmd('setBehaviorProperties', { entityId: camera, behaviorId: views.behaviorId, values: {} });
}
