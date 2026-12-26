/**
 * The game the long-play test plays (long-play-run.ts): the 3D starter's character carried round a closed way over a
 * hilly voxel world, lap after lap, doing on the way what a game does over hours: ground, grass and far view stream in
 * and out all round it; a second scene (props, lights, walking figures, a steady effect) is loaded and let go; copies
 * of a prefab are spawned and destroyed; effects, sounds and marks on the ground are left behind; an interface document
 * opens and closes; a pit is dug and filled; a way over the ground is asked for; a value is saved. Every lap does the same and takes back what it made, so
 * at the end of each one the game holds what it held at the end of the one before, unless something is kept.
 *
 * A lap starts at the press of the jump key and ends where it began: the counter `laps` goes up and the character
 * waits there. Generated from fixed seeds; engine-owned test data.
 */
import { join } from 'node:path';

import { DEFAULT_FIXED_STEP_HZ } from '@thirdlight/project-model';
import { VOXEL_ROLE } from '@thirdlight/voxel';

import { surfaceAt, writeSliceWorld } from '../voxel-bench/slice-world';
import { MAT } from '../voxel-bench/world-kit';
import type { PerfBackend } from './backend';
import { publishBehaviorVia, publishFileVia, type CommandFn } from './build';
import type { BehaviorPlan } from './generate';
import { pcmWav } from './scale-media';
import { fireSystem } from './village';

/** The counter that goes up at the end of each lap (`ctx.game`, read from the game's observation). */
export const LAPS_COUNTER = 'laps';
/** The key that starts a lap (the starter's jump). */
export const LAP_KEY = 'Space';

const WORLD = 'hills';
/** The world's side (cells of 0.5 m): 512 m. */
const FOOTPRINT = 1024;
/** The way: a circle of this radius (metres) round the world's middle, its ground read every metre. */
const WAY_RADIUS_M = 150;
export const LAP_M = 2 * Math.PI * WAY_RADIUS_M;
/** The lakes' level (metres) in the hilly world: the way stays over it. */
const LAKE_M = 13;

const CAMP = 'scene-camp';
const KIT = 'scene-kit';
const WALKER = 'long-walker';
const MARK = 'long-mark';
const PUFF = 'long-puff';
const FIRE = 'long-fire';
const NOTE = 'long-note';
const SOUNDS = ['long-step', 'long-chime'] as const;

/** Where on the way (share of a lap) things happen, and how often (metres). */
const EVENTS = Object.freeze({ dig: 0.01, ask: 0.02, campIn: 0.05, campOut: 0.35, note: 0.4, noteOff: 0.5, walkersFrom: 0.4, walkersTo: 0.7, walkersEnd: 0.8, fill: 0.985, effectEvery: 12, soundEvery: 9, markEvery: 6, walkerEvery: 7 });

const onWay = (m: number): readonly [number, number] => [WAY_RADIUS_M * Math.cos(m / WAY_RADIUS_M), WAY_RADIUS_M * Math.sin(m / WAY_RADIUS_M)];

/** The script that carries the character round and does what a lap does. */
function lapScript(ground: readonly number[], speed: number): string {
  return `
import type { BehaviorContext } from '@thirdlight/runtime';

const GROUND = ${JSON.stringify(ground.map((g) => Math.round(g * 100) / 100))};
const R = ${WAY_RADIUS_M}, LAP = ${LAP_M}, STEP = ${speed / DEFAULT_FIXED_STEP_HZ};
const E = ${JSON.stringify(EVENTS)};

interface State { m: number | null; walkers: string[]; placed: boolean; asked: number | null }

const ground = (m: number): number => { const f = ((m % LAP) + LAP) % LAP / LAP * GROUND.length; const i = Math.floor(f) % GROUND.length; return GROUND[i]! + (GROUND[(i + 1) % GROUND.length]! - GROUND[i]!) * (f - Math.floor(f)); };
const at = (m: number, up: number, out = 0): [number, number, number] => [(R + out) * Math.cos(m / R), ground(m) + up, (R + out) * Math.sin(m / R)];
const pit = () => ({ center: at(4, -0.5, 6), radius: 2 });

export default {
  instantiate(): State { return { m: null, walkers: [], placed: false, asked: null }; },
  step(s: State, ctx: BehaviorContext): void {
    if (ctx.phase !== 'intent') return;
    if (s.m === null) {
      if (!s.placed) { ctx.emit({ kind: 'character_place', position: at(0, 1.2), facing: 0 }); s.placed = true; }
      if (ctx.input.pressed('jump')) s.m = 0;
      return;
    }
    const was = s.m;
    const m = (s.m = Math.min(LAP, was + STEP));
    const passed = (share: number): boolean => was < share * LAP && m >= share * LAP;
    const every = (step: number, from = 0, to = 1): boolean => m >= from * LAP && m < to * LAP && Math.floor(was / step) !== Math.floor(m / step);
    // The heading along the way (degrees about +Y, 0 facing +Z).
    ctx.emit({ kind: 'character_place', position: at(m, 1.2), facing: (Math.atan2(-Math.sin(m / R), Math.cos(m / R)) * 180) / Math.PI });
    if (passed(E.dig)) { const r = ctx.voxels?.dig(pit()); if (r?.ok !== true) ctx.log('warn', 'dig: ' + (r === undefined ? 'no worlds' : r.message)); }
    if (passed(E.ask)) s.asked = ctx.voxels?.findPath(at(m, 0.1), at(m + 25, 0.1)) ?? null;
    for (const way of ctx.voxels?.paths ?? []) if (way.path === s.asked) s.asked = null;
    if (passed(E.campIn)) ctx.scenes?.load('${CAMP}');
    if (passed(E.campOut)) ctx.scenes?.unload('${CAMP}');
    if (passed(E.note)) ctx.ui?.show('${NOTE}');
    if (passed(E.noteOff)) ctx.ui?.hide('${NOTE}');
    if (every(E.walkerEvery, E.walkersFrom, E.walkersTo)) { const id = ctx.spawn?.('${WALKER}', { position: at(m + 10, 0.1, 4) }); if (id != null) s.walkers.push(id); }
    if (passed(E.walkersEnd)) for (const id of s.walkers.splice(0)) ctx.destroy?.(id);
    if (every(E.effectEvery)) ctx.effects?.play('${PUFF}', { position: at(m + 8, 0.5, -3) });
    if (every(E.soundEvery)) ctx.audio?.play(Math.floor(m / E.soundEvery) % 2 === 0 ? '${SOUNDS[0]}' : '${SOUNDS[1]}', { position: at(m, 1), volume: 0.5 });
    if (every(E.markEvery)) ctx.decals?.spawn('${MARK}', { position: at(m, 0), lifetime: 4 });
    if (passed(E.fill)) { const r = ctx.voxels?.set(pit(), { material: ${MAT.grass}, role: ${VOXEL_ROLE.terrain} }); if (r?.ok !== true) ctx.log('warn', 'fill: ' + (r === undefined ? 'no worlds' : r.message)); }
    if (m >= LAP) { ctx.game?.add('${LAPS_COUNTER}', 1); ctx.save?.set('laps', ctx.game?.counter('${LAPS_COUNTER}') ?? 0); s.m = null; if (s.asked !== null) ctx.log('warn', 'no answer to the way asked for'); }
  },
  dispose(): void {},
};
`;
}

export interface LongPlayGame {
  readonly projectId: string;
  /** Seconds a lap takes in the game's own time. */
  readonly lapS: number;
}

/** Builds the game on the 3D starter in `projectId` (a new project). `speed`: how fast the character is carried (m/s). */
export async function buildLongPlayGame(be: PerfBackend, projectId: string, speed: number): Promise<LongPlayGame> {
  const created = await be.post('/api/v1/admin/projects', { projectId, name: 'Long play', template: 'starter-3d' });
  if (created.status !== 201 && created.status !== 200) throw new Error(`project create failed: ${created.status} ${JSON.stringify(created.json).slice(0, 400)}`);
  const p = be.project(projectId);
  const cmd: CommandFn = (op, args) => p.command(op, args);
  const listed = (await p.query('queryEntities', { limit: 200, offset: 0 }))['entities'] as { id: string; name: string; components: Record<string, unknown> }[];

  // The hills in place of the starter's square; the starter's grass grows on their grass.
  const world = writeSliceWorld(join(be.dataRoot, 'projects', projectId), WORLD, FOOTPRINT);
  const ground = Array.from({ length: Math.round(LAP_M) }, (_, m) => {
    const [x, z] = onWay(m);
    return Math.max(LAKE_M, surfaceAt(world.store, Math.floor(x * 2), Math.floor(z * 2)) / 2);
  });
  for (const e of listed) if (e.components['voxelWorld'] !== undefined) await cmd('deleteEntity', { entityId: e.id });
  const [grass, gravel] = [{ id: MAT.grass, dressing: 'basic-meadow' }, { id: MAT.gravel, dressing: 'basic-gravel' }];
  await cmd('setMaterial', { material: { materialId: 'starter-grass', name: 'Grass', shader: 'standard', params: { color: '#6f8f45' }, textures: {}, voxel: { ...grass, use: 'terrain' } } });
  await cmd('setMaterial', { material: { materialId: 'starter-gravel', name: 'Gravel', shader: 'standard', params: { color: '#8d8a82' }, textures: {}, voxel: { ...gravel, use: 'terrain' } } });
  for (const [id, name, color, use] of [[MAT.rock, 'Rock', '#77736c', 'terrain'], [MAT.soil, 'Soil', '#6b4f36', 'terrain'], [MAT.sand, 'Sand', '#c8b98a', 'terrain']] as const) {
    await cmd('setMaterial', { material: { materialId: `long-${name.toLowerCase()}`, name, shader: 'standard', params: { color }, textures: {}, voxel: { id, use } } });
  }
  await cmd('createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Hills', transform: { position: [0, 0, 0] }, components: { voxelWorld: { world: WORLD } } });

  for (const [i, id] of SOUNDS.entries()) await publishFileVia(be, projectId, cmd, { assetId: id, kind: 'audio' as 'model', displayName: id, bytes: pcmWav(61 + i, 400 + i * 500) });
  await cmd('setEffect', { effect: { effectId: PUFF, name: 'Puff', duration: 1, loop: false, seed: 5, bounds: { center: [0, 1, 0], size: [3, 4, 3] }, systems: [fireSystem('dust', 'Dust', 48, 40, '#b0a080', [{ type: 'output.billboard', data: { blend: 'alpha' } }])] } });
  await cmd('setEffect', { effect: { effectId: FIRE, name: 'Fire', duration: 2, loop: true, seed: 6, bounds: { center: [0, 1, 0], size: [3, 4, 3] }, systems: [fireSystem('flames', 'Flames', 64, 48, '#ffb050', [{ type: 'output.billboard', data: { blend: 'additive' } }, { type: 'output.light', data: { maxLights: 1, intensity: 6, range: 6 } }])] } });
  await cmd('setMaterial', { material: { materialId: 'long-mark', name: 'Mark', shader: 'decal', params: { color: '#3a2f22', roughness: 0.9 }, textures: {} } });
  await cmd('setUiDocument', { document: { uiDocumentId: NOTE, name: 'Note', root: { type: 'panel', anchor: [0, 0], pivot: [0, 0], offset: [12, 12], size: [260, 60], css: { background: '#203040', padding: 6 }, children: [{ type: 'text', id: 'line', text: `Lap {$flow.counters.${LAPS_COUNTER}}`, css: { color: '#ffffff', fontSize: 18 } }] } } });

  // The prefabs' originals, in a scene the game never loads: a walking figure with a lamp, a mark for the ground.
  const character = (listed.find((e) => e.components['controller'] !== undefined)!.components['model'] as { asset: { assetId: string } }).asset.assetId;
  const animator = listed.find((e) => e.components['controller'] !== undefined)!.components['animator'] as Record<string, unknown>;
  const figure = async (sceneId: string, name: string, at: readonly [number, number, number]): Promise<string> => String((await cmd('createEntity', { sceneId, parentId: null, kind: 'model', name, model: { asset: { assetId: character } }, transform: { position: at }, components: { animator } }))['createdId']);
  await cmd('createScene', { sceneId: KIT, name: 'Prefabs' });
  const walker = await figure(KIT, 'Walker', [0, 0, 0]);
  await cmd('createEntity', { sceneId: KIT, parentId: walker, kind: 'group', name: 'Lamp', transform: { position: [0, 2, 0] }, components: { light: { type: 'point', color: '#ffd9a0', intensity: 4, range: 6 } } });
  await cmd('createPrefab', { prefabId: WALKER, displayName: 'Walker', sourceEntityId: walker });
  const mark = String((await cmd('createEntity', { sceneId: KIT, parentId: null, kind: 'group', name: 'Mark', transform: { position: [4, 0, 0] }, components: { decal: { size: [0.8, 0.8, 0.5], material: 'long-mark' } } }))['createdId']);
  await cmd('createPrefab', { prefabId: MARK, displayName: 'Mark', sourceEntityId: mark });

  // The camp, a second scene beside the way: props in six colours, solid ones among them, lamps, figures, a fire.
  await cmd('createScene', { sceneId: CAMP, name: 'Camp' });
  const camp = 0.2 * LAP_M;
  const beside = (m: number, out: number, up: number): [number, number, number] => {
    const k = 1 + out / WAY_RADIUS_M;
    const [x, z] = onWay(m);
    return [x * k, Math.max(LAKE_M, surfaceAt(world.store, Math.floor(x * k * 2), Math.floor(z * k * 2)) / 2) + up, z * k];
  };
  await cmd('createEntities', {
    sceneId: CAMP,
    entities: Array.from({ length: 60 }, (_, i) => ({
      kind: 'box',
      name: `Prop ${i + 1}`,
      transform: { position: beside(camp - 30 + i, 5 + (i % 5) * 3, 0.5) },
      box: { size: [1, 1 + (i % 3) * 0.5, 1], material: { color: ['#b5563c', '#c9b79c', '#4f7a8a', '#8a6fb0', '#5f8f4a', '#d0a040'][i % 6] } },
      ...(i % 2 === 0 ? { components: { collider: { shape: { type: 'box', hx: 0.5, hy: 0.5 + (i % 3) * 0.25, hz: 0.5 } } } } : {}),
    })),
  });
  for (let i = 0; i < 4; i += 1) await cmd('createEntity', { sceneId: CAMP, parentId: null, kind: 'group', name: `Lamp ${i + 1}`, transform: { position: beside(camp - 20 + i * 14, 8, 3) }, components: { light: { type: 'point', color: '#ffd9a0', intensity: 8, range: 9 } } });
  for (let i = 0; i < 6; i += 1) await figure(CAMP, `Figure ${i + 1}`, beside(camp - 15 + i * 6, 4, 0));
  await cmd('createEntity', { sceneId: CAMP, parentId: null, kind: 'group', name: 'Fire', transform: { position: beside(camp, 7, 0.2) }, components: { effect: { effectId: FIRE } } });

  const laps: BehaviorPlan = { behaviorId: 'long-play', displayName: 'Laps', ownedTransforms: [], declaration: { properties: [] }, source: lapScript(ground, speed) };
  await publishBehaviorVia(be, p, cmd, laps);
  const director = String((await cmd('createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Laps', transform: { position: [0, 0, 0] } }))['createdId']);
  await cmd('setBehaviorProperties', { entityId: director, behaviorId: laps.behaviorId, values: {} });
  return { projectId, lapS: LAP_M / speed };
}
