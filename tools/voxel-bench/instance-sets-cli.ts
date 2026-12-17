/**
 * A neutral bench scene of many instance sets (`node tools/voxel-bench/run.mjs instance-sets …`), made to measure what
 * sets cost a page frame when few of them are in view: a staging project from the 3D starter whose scene holds
 * `--sets` instance sets of `--models` generated models (each three authored levels of two materials), one set a model
 * a tile, spread round-robin over a square of 256 m tiles (8 × 8: about 2 km across) north of the origin, `--copies`
 * copies each scattered over its tile, each set casting the key light's shadow. The scene's own camera stands in the first row of tiles looking south, out of
 * the square: the view holds the two tiles' sets before it (about ten) and every other set is behind it. The player and
 * its follow camera are taken out, so that camera is the view; a set made twice by a run that stopped is taken out.
 *
 * Made once and kept on staging's data root (a later run finds the sets and changes nothing); `play-start --project
 * bench-instance-sets --world ground --render-cpu N` then reads a Play of it.
 *
 * `--fly` gives the scene's camera a behaviour that keeps its pose until the debug command `fly`, then flies it north
 * across the square at 150 m/s, 30 m up and looking ahead and a little down, from the first row to past the last
 * (each `fly` starts again from the first row); `play-start --fly fly` reads frames on the way. The debug command `away`
 * puts it 1.5 km north of the square, far from every set (`play-start --away away`).
 *
 * `--dense` makes another scene (project `bench-instance-sets-dense`): a town's props as a game tiles them
 * (instance-sets-dense.ts: 130 models of 2 to 28 primitives, 30 sets of distinct models a tile over a strip of 3 × 11
 * tiles, 990 sets of 18 copies), all under one group `Bench dense sets`; the camera stands in the strip's second row 25 m
 * up looking north along it and 12° down (the view a game's town square gives); with `--fly`, `fly` puts it 150 m up
 * there and flies it north 2.3 km at 100 m/s, then holds. `--sets off|on` makes the group inactive or active again (the
 * same views without the props) and changes nothing else.
 *
 *   --project ID (bench-instance-sets)  --sets N (300)  --models N (30)  --copies N (20)  --seed S (1)  --fly
 *   --dense  --sets off|on (with --dense)
 *   --origin URL (http://127.0.0.1:4180)  --token-file FILE (~/thirdlight-staging-p45/owner-token)
 *
 * Run the backend in a capped scope (staging: tools/staging.sh). Engine-owned test data only; nothing here is shipped
 * or committed.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { INSTANCE_FLOATS, PLANT_TILE_M } from '@thirdlight/project-model';

import { benchApi, CAMERA_QUAT, publishCameraBehaviour } from './flight-camera';
import { cylinderMesh, joinMeshes, sphereMesh, testModelGlb, type TestMaterial } from './prop-stamp-models';
import { DENSE, DENSE_START, denseLayout, denseModelGlb } from './instance-sets-dense';

const args = process.argv.slice(2);
const opt = (name: string, d: string): string => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1]! : d;
};
const DENSE_MODE = args.includes('--dense');
const PROJECT = opt('project', DENSE_MODE ? 'bench-instance-sets-dense' : 'bench-instance-sets');
const SETS = DENSE_MODE ? 0 : Number(opt('sets', '300'));
/** `--dense --sets off|on`: the props' group made inactive or active (nothing else changed). */
const SETS_SWITCH = DENSE_MODE ? opt('sets', '') : '';
const MODELS = Number(opt('models', '30'));
const COPIES = Number(opt('copies', '20'));
const SEED = Number(opt('seed', '1'));
const ORIGIN = opt('origin', 'http://127.0.0.1:4180');
const TOKEN = readFileSync(opt('token-file', join(homedir(), 'thirdlight-staging-p45', 'owner-token')), 'utf8').trim();
const PROJECT_DIR = join(homedir(), 'thirdlight-staging-p45', 'projects', PROJECT);
const FOLDER = 'bench/instance-sets';
/** Tiles across the square (8 × 256 m). */
const SIDE = 8;
const SET_NAME = 'Bench instance set';
const FLY = args.includes('--fly');
/** The flight: from the camera's place in the first row (z 140 m) north past the square's far edge, at 150 m/s. */
const FLY_FROM_Z = 140;
const FLY_TO_Z = SIDE * PLANT_TILE_M + 150;
const FLY_SPEED = 150;
/** Where the debug command `away` puts the camera: north past the square, far from every set (empty holders' cost). */
const AWAY_Z = FLY_TO_Z + 1500;

/** The camera's flight behaviour (see `--fly`): nothing emitted until the first `fly`, so the scene's pose holds. */
function flySource(): string {
  return `
${CAMERA_QUAT}
export default {
  prepare() { return {}; },
  instantiate() { return { m: -1 }; },
  step(s: any, ctx: any) {
    if (ctx.phase === 'intent') {
      for (const _ of ctx.debug.command('fly')) s.m = 0;
      for (const _ of ctx.debug.command('away')) s.m = -2;
      return;
    }
    if (ctx.phase !== 'transform' || s.m === -1) return;
    if (s.m === -2) {
      ctx.emit({ kind: 'transform', entityId: ctx.entityId, position: { x: 0, y: 30, z: ${AWAY_Z} }, quaternion: quat(Math.PI, ${(12 * Math.PI) / 180}) });
      return;
    }
    s.m = Math.min(${FLY_TO_Z - FLY_FROM_Z}, s.m + ${FLY_SPEED} / 120);
    ctx.emit({ kind: 'transform', entityId: ctx.entityId, position: { x: 0, y: 30, z: ${FLY_FROM_Z} + s.m }, quaternion: quat(Math.PI, ${(12 * Math.PI) / 180}) });
  },
  dispose() {},
};
`;
}

/** A number in [0, 1) from integers (stable across runs and hosts). */
function unit(...k: number[]): number {
  const s = Math.sin(k.reduce((a, v, i) => a + v * [12.9898, 78.233, 37.719, 4.581][i % 4]!, SEED * 0.618)) * 43758.5453;
  return s - Math.floor(s);
}

const STONE: TestMaterial = { name: 'stone', colour: [0.45, 0.43, 0.4] };
const MOSS: TestMaterial = { name: 'moss', colour: [0.25, 0.4, 0.18] };

/** Model `i`: a boulder on a stem, `size` m tall, three levels (fewer sides each), stone and moss primitives a level. */
function modelGlb(i: number): Uint8Array {
  const size = 1.5 + 6.5 * unit(i, 3);
  const r = size * 0.35;
  const levels = [[12, 24], [6, 12], [3, 6]] as const;
  return testModelGlb(
    levels.map(([rings, sides], l) => ({
      name: `rock_LOD${l}`,
      mesh: joinMeshes(sphereMesh([0, size - r, 0], r, rings, sides)),
      material: 0,
      more: [{ mesh: cylinderMesh(0, 0, r * 0.4, 0, size - r, Math.max(4, sides / 2)), material: 1 }],
    })),
    [STONE, MOSS],
  );
}

/** The dense flight: on `fly`, 150 m up at the start view's place, north 2.3 km at 100 m/s, then held there. */
const DENSE_FLY = Object.freeze({ height: 150, length: 2300, speed: 100, viewHeight: 25 });

function denseFlySource(): string {
  const [x, z] = DENSE_START;
  return `
${CAMERA_QUAT}
export default {
  prepare() { return {}; },
  instantiate() { return { m: -1 }; },
  step(s: any, ctx: any) {
    if (ctx.phase === 'intent') {
      for (const _ of ctx.debug.command('fly')) s.m = 0;
      return;
    }
    if (ctx.phase !== 'transform' || s.m === -1) return;
    s.m = Math.min(${DENSE_FLY.length}, s.m + ${DENSE_FLY.speed} / 120);
    ctx.emit({ kind: 'transform', entityId: ctx.entityId, position: { x: ${x}, y: ${DENSE_FLY.height}, z: ${z} + s.m }, quaternion: quat(Math.PI, ${(12 * Math.PI) / 180}) });
  },
  dispose() {},
};
`;
}

/** Bytes into a stage and published as a content buffer; its digest. */
async function publishBuffer(b: ReturnType<typeof benchApi>, bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const stage = await b.api('content/stages', {});
  const stageId = stage.json['stageId'];
  if (typeof stageId !== 'string') throw new Error(`stage: ${JSON.stringify(stage.json)}`);
  const put = await fetch(`${ORIGIN}/api/v1/projects/${PROJECT}/content/stages/${stageId}/bytes`, { method: 'PUT', headers: { authorization: `Bearer ${TOKEN}`, origin: ORIGIN, 'content-type': 'application/octet-stream', 'x-thirdlight-offset': '0', 'x-thirdlight-total': String(bytes.length) }, body: bytes });
  if (put.status !== 200) throw new Error(`stage bytes: ${put.status}`);
  const published = await b.api('content/buffers', { stageId });
  const digest = published.json['digest'];
  if (typeof digest !== 'string') throw new Error(`buffer: ${JSON.stringify(published.json).slice(0, 300)}`);
  return digest;
}

const DENSE_GROUP = 'Bench dense sets';
const DENSE_FOLDER = 'bench/dense';

type SceneEntity = { id: string; name: string; parentId?: string; active?: boolean; components: Record<string, unknown> };
const readEntities = (): SceneEntity[] => (JSON.parse(readFileSync(join(PROJECT_DIR, 'scenes', 'scene-main.json'), 'utf8')) as { scene: { entities: SceneEntity[] } }).scene.entities;

/** `--dense`: the town strip made once (a later run finds its sets and adds only the missing ones), or `--sets off|on`. */
async function dense(b: ReturnType<typeof benchApi>): Promise<void> {
  if (!existsSync(PROJECT_DIR)) {
    const made = await b.api('admin/projects', { projectId: PROJECT, name: 'Bench instance sets (dense)', template: 'starter-3d' });
    if (made.status !== 200 && made.status !== 201) throw new Error(`project not made: ${made.status} ${JSON.stringify(made.json).slice(0, 400)}`);
    console.log(`made ${PROJECT}`);
  }
  let entities = readEntities();
  let group = entities.find((e) => e.name === DENSE_GROUP);
  if (SETS_SWITCH === 'off' || SETS_SWITCH === 'on') {
    if (group === undefined) throw new Error('no dense sets yet: run --dense first');
    const active = SETS_SWITCH === 'on';
    if ((group.active !== false) !== active) await b.command('updateEntity', { entityId: group.id, active });
    console.log(`${PROJECT}: ${DENSE_GROUP} ${active ? 'active' : 'inactive'}`);
    return;
  }
  for (const e of entities) if (e.name === 'Player' || (e.components['virtualCamera'] as { rig?: string } | undefined)?.rig === 'follow') await b.command('deleteEntity', { entityId: e.id });
  const [x, z] = DENSE_START;
  // Looking north (yaw π) and 12° down: the same quaternion the flight behaviour emits.
  const half = (6 * Math.PI) / 180;
  await b.command('setTransform', { entityId: 'cam-main', transform: { position: [x, DENSE_FLY.viewHeight, z], rotation: [0, Math.cos(half), Math.sin(half), 0], scale: [1, 1, 1] } });
  if (FLY) {
    await publishCameraBehaviour(b, PROJECT_DIR, 'bench-instance-sets-dense-fly', denseFlySource(), 'Main camera');
    console.log(`${PROJECT}: the camera flies on the debug command fly`);
  }
  if (group === undefined) {
    await b.command('createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: DENSE_GROUP, transform: { position: [0, 0, 0] } });
    entities = readEntities();
    group = entities.find((e) => e.name === DENSE_GROUP)!;
  }
  const have = new Set(entities.filter((e) => e.parentId === group!.id).map((e) => e.name));
  const layout = denseLayout(SEED);
  const missing = layout.filter((s) => !have.has(s.name));
  if (missing.length === 0) {
    console.log(`${PROJECT}: ${layout.length} sets already there (kept)`);
    return;
  }
  // The models, written and imported once from the project's own folder.
  const dir = join(PROJECT_DIR, ...DENSE_FOLDER.split('/'));
  const modelPath = (i: number): string => `${DENSE_FOLDER}/building-${String(i).padStart(3, '0')}.glb`;
  let assets = await queryAllAssets(b);
  if (!assets.some((a) => a.sourcePath === modelPath(DENSE.models - 1))) {
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < DENSE.models; i++) writeFileSync(join(PROJECT_DIR, ...modelPath(i).split('/')), denseModelGlb(i, SEED));
    await b.command('importAssets', { folder: DENSE_FOLDER });
    assets = await queryAllAssets(b);
  }
  const modelIds = Array.from({ length: DENSE.models }, (_, i) => {
    const id = assets.find((a) => a.sourcePath === modelPath(i))?.assetId;
    if (id === undefined) throw new Error(`model ${i} was not imported`);
    return id;
  });
  // A hundred sets a paste (one transaction each), each with its buffer published first.
  for (let i = 0; i < missing.length; i += 100) {
    const chunk = missing.slice(i, i + 100);
    const pasted: Record<string, unknown>[] = [];
    for (const [k, s] of chunk.entries()) {
      const digest = await publishBuffer(b, new Uint8Array(s.floats.buffer as ArrayBuffer));
      pasted.push({ id: `set-${k}`, name: s.name, components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, instances: { asset: { assetId: modelIds[s.model]! }, buffer: digest, count: DENSE.copies, castShadow: true } } });
    }
    await b.command('pasteEntities', { sceneId: 'scene-main', parentId: group.id, entities: pasted });
    console.log(`sets ${have.size + i + chunk.length} of ${layout.length}`);
  }
  const unbounded = readEntities().filter((e) => e.parentId === group!.id && (e.components['instances'] as Record<string, unknown>)['bounds'] === undefined).length;
  console.log(`${PROJECT}: ${layout.length} sets of ${DENSE.copies} copies, ${DENSE.models} models, ${DENSE.columns} × ${DENSE.rows} tiles of ${PLANT_TILE_M} m; ${unbounded} without bounds`);
}

async function queryAllAssets(b: ReturnType<typeof benchApi>): Promise<Array<{ assetId: string; sourcePath?: string }>> {
  const out: Array<{ assetId: string; sourcePath?: string }> = [];
  for (let offset = 0; ; offset += 100) {
    const page = ((await b.api('commands', { op: 'queryAssets', projectId: PROJECT, args: { limit: 100, offset } })).json['assets'] ?? []) as Array<{ assetId: string; sourcePath?: string }>;
    out.push(...page);
    if (page.length < 100) return out;
  }
}

async function main(): Promise<void> {
  const b = benchApi({ origin: ORIGIN, token: TOKEN, project: PROJECT, clientId: 'voxel-bench-instance-sets' });
  if (DENSE_MODE) return dense(b);
  const headers = { authorization: `Bearer ${TOKEN}`, origin: ORIGIN };
  if (!existsSync(PROJECT_DIR)) {
    const made = await b.api('admin/projects', { projectId: PROJECT, name: 'Bench instance sets', template: 'starter-3d' });
    if (made.status !== 200 && made.status !== 201) throw new Error(`project not made: ${made.status} ${JSON.stringify(made.json).slice(0, 400)}`);
    console.log(`made ${PROJECT}`);
  }
  const query = async (op: string, a: Record<string, unknown>): Promise<Record<string, unknown>> => (await b.api('commands', { op, projectId: PROJECT, args: a })).json;
  // The scene as stored (read only: every change below goes through the commands).
  const entities = (JSON.parse(readFileSync(join(PROJECT_DIR, 'scenes', 'scene-main.json'), 'utf8')) as { scene: { entities: Array<{ id: string; name: string; components: Record<string, unknown> }> } }).scene.entities;
  // The view: the scene's camera alone (no player, no follow camera), in the first row of tiles, looking south and a little down.
  for (const e of entities) if (e.name === 'Player' || (e.components['virtualCamera'] as { rig?: string } | undefined)?.rig === 'follow') await b.command('deleteEntity', { entityId: e.id });
  const pitch = (-12 * Math.PI) / 180;
  await b.command('setTransform', { entityId: 'cam-main', transform: { position: [0, 30, FLY_FROM_Z], rotation: [Math.sin(pitch / 2), 0, 0, Math.cos(pitch / 2)], scale: [1, 1, 1] } });
  if (FLY) {
    await publishCameraBehaviour(b, PROJECT_DIR, 'bench-instance-sets-fly', flySource(), 'Main camera');
    console.log(`${PROJECT}: the camera flies on the debug command fly`);
  }
  // Each set once (a set made twice is taken out), every one casting the key light's shadow. A set stored without
  // `bounds` predates the backend writing them and would load whole: it is taken out and made again, so it is tiled.
  const names = new Set<string>();
  for (const e of entities.filter((x) => x.name.startsWith(SET_NAME))) {
    if (names.has(e.name) || (e.components['instances'] as Record<string, unknown>)['bounds'] === undefined) {
      await b.command('deleteEntity', { entityId: e.id });
      continue;
    }
    names.add(e.name);
    const inst = e.components['instances'] as Record<string, unknown>;
    if (inst['castShadow'] !== true) await b.command('setComponent', { entityId: e.id, component: 'instances', value: { ...inst, castShadow: true } });
  }
  const have = names.size;
  if (have >= SETS) {
    console.log(`${PROJECT}: ${have} sets already there (kept)`);
    return;
  }
  // The models, imported once from the project's own folder.
  const dir = join(PROJECT_DIR, ...FOLDER.split('/'));
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < MODELS; i++) writeFileSync(join(dir, `rock-${String(i).padStart(3, '0')}.glb`), modelGlb(i));
  await b.command('importAssets', { folder: FOLDER });
  const assets: Array<{ assetId: string; sourcePath?: string }> = [];
  for (let offset = 0; ; offset += 100) {
    const page = ((await query('queryAssets', { limit: 100, offset }))['assets'] ?? []) as Array<{ assetId: string; sourcePath?: string }>;
    assets.push(...page);
    if (page.length < 100) break;
  }
  const modelIds: string[] = [];
  for (let i = 0; i < MODELS; i++) {
    const id = assets.find((a) => a.sourcePath === `${FOLDER}/rock-${String(i).padStart(3, '0')}.glb`)?.assetId;
    if (id === undefined) throw new Error(`model ${i} was not imported`);
    modelIds.push(id);
  }
  for (let s = have; s < SETS; s++) {
    const tile = s % (SIDE * SIDE);
    const tx = (tile % SIDE) - SIDE / 2;
    const tz = Math.floor(tile / SIDE);
    const floats = new Float32Array(COPIES * INSTANCE_FLOATS);
    for (let c = 0; c < COPIES; c++) {
      const yaw = unit(s, c, 2) * Math.PI * 2;
      const scale = 0.8 + 0.7 * unit(s, c, 3);
      floats.set([(tx + unit(s, c, 0)) * PLANT_TILE_M, 0, (tz + unit(s, c, 1)) * PLANT_TILE_M, 0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2), scale, scale, scale], c * INSTANCE_FLOATS);
    }
    const bytes = new Uint8Array(floats.buffer);
    const stage = await b.api('content/stages', {});
    const stageId = stage.json['stageId'];
    if (typeof stageId !== 'string') throw new Error(`stage: ${JSON.stringify(stage.json)}`);
    const put = await fetch(`${ORIGIN}/api/v1/projects/${PROJECT}/content/stages/${stageId}/bytes`, { method: 'PUT', headers: { ...headers, 'content-type': 'application/octet-stream', 'x-thirdlight-offset': '0', 'x-thirdlight-total': String(bytes.length) }, body: bytes });
    if (put.status !== 200) throw new Error(`stage bytes: ${put.status}`);
    const published = await b.api('content/buffers', { stageId });
    const digest = published.json['digest'];
    if (typeof digest !== 'string') throw new Error(`buffer: ${JSON.stringify(published.json).slice(0, 300)}`);
    await b.command('createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: `${SET_NAME} ${s}`, transform: { position: [0, 0, 0] }, components: { instances: { asset: { assetId: modelIds[s % MODELS]! }, buffer: digest, count: COPIES, castShadow: true } } });
    if (s % 50 === 0) console.log(`set ${s}`);
  }
  console.log(`${PROJECT}: ${SETS} sets of ${COPIES} copies, ${MODELS} models, over ${SIDE} × ${SIDE} tiles of ${PLANT_TILE_M} m`);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
