/**
 * A crowd of skinned characters as a bench project on staging (`node tools/voxel-bench/run.mjs crowd …`), measured
 * with `scene-shots` (`--project bench-crowd-<variant> --scene scene-main --world ground --only none --measure`).
 * The project is a folder project in the cache folder, made through the admin API and the command API like any
 * project, and taken away whole by `remove` (unregistered, its folder deleted).
 *
 *   place --variant one|five|parts|pool [--count N]   N characters (default 150) in a grid in front of the camera, each
 *       playing the figure's idle clip from a random start. `one`: one skinned mesh a character (the figure,
 *       1,320 triangles, 22 joints). `five`: five separate skinned objects a character, each with its own animator
 *       (five 264-triangle figures on the same 22-joint chain, stacked in place: the same triangles a character as
 *       `one`, five meshes, five skeletons, five mixers) — the only way to show five parts without the `parts`
 *       component. `parts`: one object a character on a skeleton-only rig (the 22-joint chain, clips idle and walk)
 *       wearing five parts in five slots (boots, legs, chest, shoulders, head: spans of the chain that together are
 *       `one`'s 1,320 triangles), half the crowd walking and half idle, each from a random start. `pool`: a crowd as a game
 *       dresses one (project `bench-crowd-pool-<N>`): four rigs (the chain at four heights), each with a pool of 40
 *       parts over six slots (boots, legs, belt, chest, shoulders, head; each part its own colour, material, ring count
 *       and girth), every character on a seeded rig wearing seeded gear from its rig's pool, half running (the walk
 *       clip at 1.5×) and half idle, every other one playing its clips from a second clip file of its rig (two groups
 *       of clips, as a game's weapon groups).
 *   camera --variant V --near   the camera close to the front row's middle character, looking at it (a picture of
 *       one character); `--far` puts it back where `place` put it.
 *   remove --variant one|five|parts|pool [--count N]
 *   --origin URL (default http://127.0.0.1:4180)  --token-file FILE (default ~/thirdlight-staging-p45/owner-token)
 *
 * The world `ground` is empty (no voxels): the frame is the characters, the sky and the post stack.
 * Not part of `npm test`.
 */
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';

import { mulberry32 } from '@thirdlight/shared';

import { benchApi } from './flight-camera';
import { figureController, figureGlb } from '../perf/village-assets';
import { FIGURE_CLIP_SECONDS, skinnedFigureGlb } from '../../tests/support/skinned-figures';
import { POOL_CONTROLLERS, POOL_PARTS_A_RIG, POOL_SLOTS, poolPlan } from './crowd-pool';

/** The parts variant's slots: each a span of the 22-joint chain (joint units) and a colour, so a seam shows. */
const PART_SLOTS: readonly { slot: string; from: number; to: number; color: [number, number, number] }[] = [
  { slot: 'boots', from: 0, to: 4, color: [0.25, 0.18, 0.12] },
  { slot: 'legs', from: 4, to: 9, color: [0.2, 0.3, 0.55] },
  { slot: 'chest', from: 9, to: 15, color: [0.7, 0.2, 0.15] },
  { slot: 'shoulders', from: 15, to: 18, color: [0.85, 0.75, 0.3] },
  { slot: 'head', from: 18, to: 22, color: [0.85, 0.65, 0.5] },
];

/** A controller playing one clip of an asset, looping. */
function clipController(assetId: string, clip: string, controllerId: string): Record<string, unknown> {
  return { controllerId, name: `Figure ${clip}`, parameters: [], states: [{ id: clip, name: clip, motion: { kind: 'clip', clip: { assetId, clip, duration: FIGURE_CLIP_SECONDS } }, speed: 1, loop: true }], transitions: [], entry: clip, events: [] };
}

const argv = process.argv.slice(2);
function arg(name: string, fallback: string): string {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1]! : fallback;
}
const ACTION = argv[0];
const VARIANT = arg('variant', 'one');
if (VARIANT !== 'one' && VARIANT !== 'five' && VARIANT !== 'parts' && VARIANT !== 'pool') throw new Error(`--variant one|five|parts|pool, not ${VARIANT}`);
const COUNT = Number(arg('count', '150'));
const ORIGIN = arg('origin', 'http://127.0.0.1:4180');
const TOKEN = readFileSync(arg('token-file', join(homedir(), 'thirdlight-staging-p45', 'owner-token')), 'utf8').trim();
/** A pool crowd's project is per count: the 48 and 150 benches are kept side by side. */
const PROJECT = VARIANT === 'pool' ? `bench-crowd-pool-${COUNT}` : `bench-crowd-${VARIANT}`;
const FOLDER = join(homedir(), '.cache', 'thirdlight-crowd-bench', PROJECT);
/** The starter's objects a crowd does without (player, spawn, boxes, pillar). */
const STARTER_REMOVED = ['model-0001', 'spawn-0001', 'box-0001', 'box-0002', 'box-0003', 'box-0004', 'model-0002'];
const SPACING_M = 1.5;

const b = benchApi({ origin: ORIGIN, token: TOKEN, project: PROJECT, clientId: 'voxel-bench-crowd' });

/** Bytes into a new stage of the project (one frame: the figures are a few kB). */
function stage(bytes: Uint8Array): Promise<string> {
  return b.api('content/stages', {}).then(
    (created) =>
      new Promise((ok, fail) => {
        const stageId = created.json['stageId'];
        if (typeof stageId !== 'string') return fail(new Error(`stage: ${JSON.stringify(created.json)}`));
        const req = request(`${ORIGIN}/api/v1/projects/${PROJECT}/content/stages/${stageId}/bytes`, { method: 'PUT', headers: { authorization: `Bearer ${TOKEN}`, origin: ORIGIN, 'content-type': 'application/octet-stream', 'x-thirdlight-offset': '0', 'x-thirdlight-total': String(bytes.length) } }, (res) => {
          res.resume();
          res.on('end', () => (res.statusCode === 200 ? ok(stageId) : fail(new Error(`stage upload: ${res.statusCode}`))));
        });
        req.on('error', fail);
        req.end(Buffer.from(bytes));
      }),
  );
}

async function publishModel(assetId: string, bytes: Uint8Array): Promise<void> {
  const stageId = await stage(bytes);
  const inspected = await b.api(`content/stages/${stageId}/inspect`, { kind: 'model' });
  const p = inspected.json['proposal'] as Record<string, unknown> | undefined;
  if (p === undefined) throw new Error(`inspect ${assetId}: ${JSON.stringify(inspected.json).slice(0, 400)}`);
  await b.command('publishAsset', { mode: 'create', assetId, kind: 'model', displayName: assetId, sourceDigest: p['sourceDigest'], sourceByteLength: p['sourceByteLength'], importRecipe: p['importRecipe'], metrics: p['metrics'], ...(p['skin'] !== undefined ? { skin: p['skin'] } : {}), importedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') });
}

async function place(): Promise<void> {
  if (existsSync(FOLDER)) throw new Error(`${FOLDER} exists: remove first`);
  mkdirSync(join(FOLDER, '..'), { recursive: true });
  const made = await b.api('admin/projects', { projectId: PROJECT, name: `Bench crowd (${VARIANT})`, folder: FOLDER });
  if (made.status !== 201 && made.status !== 200) throw new Error(`create: ${made.status} ${JSON.stringify(made.json).slice(0, 300)}`);
  for (const id of STARTER_REMOVED) await b.command('deleteEntity', { entityId: id }).catch(() => undefined);
  if (VARIANT === 'parts') return placeParts();
  if (VARIANT === 'pool') return placePool();
  const assets = VARIANT === 'one' ? ['crowd-figure'] : [0, 1, 2, 3, 4].map((i) => `crowd-part-${i}`);
  for (const [i, a] of assets.entries()) await publishModel(a, VARIANT === 'one' ? figureGlb(57) : figureGlb(57 + i, 22, 6, 1));
  for (const a of assets) await b.command('setAnimator', { controller: figureController(a, `${a}-idle`) });
  await b.api('commands', { op: 'createVoxelWorld', projectId: PROJECT, requestId: `req-crowd-${Date.now()}`, origin: { kind: 'mcp', clientId: 'voxel-bench-crowd' }, args: { world: 'ground' } });
  const rnd = mulberry32(57);
  const side = Math.ceil(Math.sqrt(COUNT));
  const entities: Record<string, unknown>[] = [{ id: 'ground', name: 'Ground', components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, voxelWorld: { world: 'ground' } } }];
  for (let i = 0; i < COUNT; i += 1) {
    const transform = gridTransform(i, side, rnd() * Math.PI);
    for (const a of assets) entities.push({ id: `c${i}-${a}`, name: `Character ${i + 1}`, components: { transform, model: { asset: { assetId: a } }, animator: { controller: `${a}-idle`, randomStart: true } } });
  }
  await finish(entities, side, `${COUNT} characters × ${assets.length} skinned objects`);
}

async function placeParts(): Promise<void> {
  const rig = 'crowd-rig';
  await publishModel(rig, skinnedFigureGlb({ seed: 57, mesh: false, walk: true, generator: 'thirdlight crowd bench rig' }));
  for (const p of PART_SLOTS) {
    const id = `crowd-${p.slot}`;
    await publishModel(id, skinnedFigureGlb({ seed: 57, from: p.from, to: p.to, clip: false, color: p.color, materialName: p.slot, generator: 'thirdlight crowd bench part' }));
    await b.command('setAssetOptions', { assetId: id, partFor: rig });
  }
  for (const clip of ['idle', 'walk']) await b.command('setAnimator', { controller: clipController(rig, clip, `${rig}-${clip}`) });
  await b.api('commands', { op: 'createVoxelWorld', projectId: PROJECT, requestId: `req-crowd-${Date.now()}`, origin: { kind: 'mcp', clientId: 'voxel-bench-crowd' }, args: { world: 'ground' } });
  const rnd = mulberry32(57);
  const side = Math.ceil(Math.sqrt(COUNT));
  const slots = Object.fromEntries(PART_SLOTS.map((p) => [p.slot, { asset: `crowd-${p.slot}` }]));
  const entities: Record<string, unknown>[] = [{ id: 'ground', name: 'Ground', components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, voxelWorld: { world: 'ground' } } }];
  for (let i = 0; i < COUNT; i += 1) {
    const h = rnd() * Math.PI;
    const clip = rnd() < 0.5 ? 'idle' : 'walk';
    entities.push({ id: `c${i}`, name: `Character ${i + 1}`, components: { transform: gridTransform(i, side, h), model: { asset: { assetId: rig } }, animator: { controller: `${rig}-${clip}`, randomStart: true }, parts: { slots } } });
  }
  await finish(entities, side, `${COUNT} characters on one rig wearing ${PART_SLOTS.length} parts`);
}

async function placePool(): Promise<void> {
  const plan = poolPlan(COUNT, 57);
  for (const rig of plan.rigs) {
    await publishModel(rig.id, skinnedFigureGlb({ seed: rig.seed, height: rig.height, mesh: false, walk: true, generator: 'thirdlight crowd bench rig' }));
    // The second group of clips: an animation-only file of the same chain, swayed from another seed.
    await publishModel(rig.clips, skinnedFigureGlb({ seed: rig.seed + 1000, height: rig.height, mesh: false, walk: true, generator: 'thirdlight crowd bench clips' }));
    await b.command('setAssetOptions', { assetId: rig.clips, clipsFor: rig.id });
    for (const part of rig.parts) {
      await publishModel(part.id, skinnedFigureGlb({ seed: rig.seed, height: rig.height, from: part.from, to: part.to, sides: part.sides, radius: part.radius, clip: false, color: part.color, materialName: part.id, generator: 'thirdlight crowd bench part' }));
      await b.command('setAssetOptions', { assetId: part.id, partFor: rig.id });
    }
    for (const c of POOL_CONTROLLERS) await b.command('setAnimator', { controller: poolController(rig.id, rig.clips, c) });
  }
  await b.api('commands', { op: 'createVoxelWorld', projectId: PROJECT, requestId: `req-crowd-${Date.now()}`, origin: { kind: 'mcp', clientId: 'voxel-bench-crowd' }, args: { world: 'ground' } });
  const side = Math.ceil(Math.sqrt(COUNT));
  const entities: Record<string, unknown>[] = [{ id: 'ground', name: 'Ground', components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, voxelWorld: { world: 'ground' } } }];
  for (const [i, c] of plan.characters.entries()) {
    const slots = Object.fromEntries(c.parts.map((id, s) => [POOL_SLOTS[s]!.slot, { asset: id }]));
    entities.push({ id: `c${i}`, name: `Character ${i + 1}`, components: { transform: gridTransform(i, side, c.heading), model: { asset: { assetId: c.rig } }, animator: { controller: `${c.rig}-${c.controller}`, randomStart: true }, parts: { slots } } });
  }
  const worn = new Set(plan.characters.flatMap((c) => c.parts)).size;
  await finish(entities, side, `${COUNT} characters on ${plan.rigs.length} rigs, ${POOL_SLOTS.length} slots, ${worn} distinct parts worn of ${plan.rigs.length * POOL_PARTS_A_RIG}`);
}

/** A pool rig's animator: idle or run from the rig's own clips (`a`) or from its second clip file (`b`). */
function poolController(rig: string, clips: string, c: (typeof POOL_CONTROLLERS)[number]): Record<string, unknown> {
  const assetId = c.endsWith('-b') ? clips : rig;
  const running = c.startsWith('run');
  return { controllerId: `${rig}-${c}`, name: `${rig} ${c}`, parameters: [], states: [{ id: c, name: c, motion: { kind: 'clip', clip: { assetId, clip: running ? 'walk' : 'idle', duration: FIGURE_CLIP_SECONDS } }, speed: running ? 1.5 : 1, loop: true }], transitions: [], entry: c, events: [] };
}

function gridTransform(i: number, side: number, heading: number): Record<string, unknown> {
  const x = ((i % side) - (side - 1) / 2) * SPACING_M;
  const z = 4 + Math.floor(i / side) * SPACING_M;
  return { position: [x, 0, z], rotation: [0, r6(Math.sin(heading)), 0, r6(Math.cos(heading))], scale: [1, 1, 1] };
}

const r6 = (v: number): number => Math.round(v * 1e6) / 1e6;

/** Behind the crowd's last row, above it, looking back down its rows (the camera looks along -z). */
function farCamera(side: number): Record<string, unknown> {
  const pitch = -Math.atan2(4, 12);
  return { position: [0, 5, 4 + side * SPACING_M + 4], rotation: [r6(Math.sin(pitch / 2)), 0, 0, r6(Math.cos(pitch / 2))] };
}

async function finish(entities: Record<string, unknown>[], side: number, what: string): Promise<void> {
  // A hundred a paste: a dressed character is about 0.5 kB of the request cap.
  for (let i = 0; i < entities.length; i += 100) await b.command('pasteEntities', { sceneId: 'scene-main', entities: entities.slice(i, i + 100) });
  await b.command('setTransform', { entityId: 'cam-main', transform: farCamera(side) });
  console.log(`placed ${PROJECT}: ${what} (${entities.length - 1} objects) in ${FOLDER}`);
}

/** In front of the front row's middle character at chest height, turned to face it (+z). */
async function camera(): Promise<void> {
  const side = Math.ceil(Math.sqrt(COUNT));
  const near = { position: [0, 0.95, 4 - 2.2], rotation: [0, 1, 0, 0] };
  await b.command('setTransform', { entityId: 'cam-main', transform: argv.includes('--near') ? near : farCamera(side) });
  console.log(`camera ${argv.includes('--near') ? 'near' : 'far'} in ${PROJECT}`);
}

async function remove(): Promise<void> {
  const rel = await b.api(`admin/projects/${PROJECT}/release`, {});
  const unreg = await b.api(`admin/projects/${PROJECT}/unregister`, {});
  rmSync(FOLDER, { recursive: true, force: true });
  console.log(`removed ${PROJECT}: release ${rel.status}, unregister ${unreg.status}, folder deleted`);
}

void (ACTION === 'place' ? place() : ACTION === 'camera' ? camera() : ACTION === 'remove' ? remove() : Promise.reject(new Error('crowd place|camera|remove --variant one|five|parts|pool'))).catch((e: unknown) => {
  console.error(e);
  process.exitCode = 1;
});
