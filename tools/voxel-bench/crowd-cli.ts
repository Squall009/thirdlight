/**
 * A crowd of skinned characters as a bench project on staging (`node tools/voxel-bench/run.mjs crowd …`), measured
 * with `scene-shots` (`--project bench-crowd-<variant> --scene scene-main --world ground --only none --measure`).
 * The project is a folder project in the cache folder, made through the admin API and the command API like any
 * project, and taken away whole by `remove` (unregistered, its folder deleted).
 *
 *   place --variant one|five [--count N]   N characters (default 150) in a grid in front of the camera, each
 *       playing the figure's idle clip from a random start. `one`: one skinned mesh a character (the figure,
 *       1,320 triangles, 22 joints). `five`: five separate skinned objects a character, each with its own animator
 *       (five 264-triangle figures on the same 22-joint chain, stacked in place: the same triangles a character as
 *       `one`, five meshes, five skeletons, five mixers) — today's only way to show five parts.
 *   remove --variant one|five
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

const argv = process.argv.slice(2);
function arg(name: string, fallback: string): string {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1]! : fallback;
}
const ACTION = argv[0];
const VARIANT = arg('variant', 'one');
if (VARIANT !== 'one' && VARIANT !== 'five') throw new Error(`--variant one|five, not ${VARIANT}`);
const COUNT = Number(arg('count', '150'));
const ORIGIN = arg('origin', 'http://127.0.0.1:4180');
const TOKEN = readFileSync(arg('token-file', join(homedir(), 'thirdlight-staging-p45', 'owner-token')), 'utf8').trim();
const PROJECT = `bench-crowd-${VARIANT}`;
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
  const assets = VARIANT === 'one' ? ['crowd-figure'] : [0, 1, 2, 3, 4].map((i) => `crowd-part-${i}`);
  for (const [i, a] of assets.entries()) await publishModel(a, VARIANT === 'one' ? figureGlb(57) : figureGlb(57 + i, 22, 6, 1));
  for (const a of assets) await b.command('setAnimator', { controller: figureController(a, `${a}-idle`) });
  await b.api('commands', { op: 'createVoxelWorld', projectId: PROJECT, requestId: `req-crowd-${Date.now()}`, origin: { kind: 'mcp', clientId: 'voxel-bench-crowd' }, args: { world: 'ground' } });
  const rnd = mulberry32(57);
  const side = Math.ceil(Math.sqrt(COUNT));
  const entities: Record<string, unknown>[] = [{ id: 'ground', name: 'Ground', components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, voxelWorld: { world: 'ground' } } }];
  for (let i = 0; i < COUNT; i += 1) {
    const x = ((i % side) - (side - 1) / 2) * SPACING_M;
    const z = 4 + Math.floor(i / side) * SPACING_M;
    const h = rnd() * Math.PI;
    const transform = { position: [x, 0, z], rotation: [0, Math.round(Math.sin(h) * 1e6) / 1e6, 0, Math.round(Math.cos(h) * 1e6) / 1e6], scale: [1, 1, 1] };
    for (const a of assets) entities.push({ id: `c${i}-${a}`, name: `Character ${i + 1}`, components: { transform, model: { asset: { assetId: a } }, animator: { controller: `${a}-idle`, randomStart: true } } });
  }
  for (let i = 0; i < entities.length; i += 200) await b.command('pasteEntities', { sceneId: 'scene-main', entities: entities.slice(i, i + 200) });
  // Behind the crowd's last row, above it, looking back down its rows (the camera looks along -z).
  const pitch = -Math.atan2(4, 12);
  const r6 = (v: number): number => Math.round(v * 1e6) / 1e6;
  await b.command('setTransform', { entityId: 'cam-main', transform: { position: [0, 5, 4 + side * SPACING_M + 4], rotation: [r6(Math.sin(pitch / 2)), 0, 0, r6(Math.cos(pitch / 2))] } });
  console.log(`placed ${PROJECT}: ${COUNT} characters × ${assets.length} skinned objects (${entities.length - 1} objects) in ${FOLDER}`);
}

async function remove(): Promise<void> {
  const rel = await b.api(`admin/projects/${PROJECT}/release`, {});
  const unreg = await b.api(`admin/projects/${PROJECT}/unregister`, {});
  rmSync(FOLDER, { recursive: true, force: true });
  console.log(`removed ${PROJECT}: release ${rel.status}, unregister ${unreg.status}, folder deleted`);
}

void (ACTION === 'place' ? place() : ACTION === 'remove' ? remove() : Promise.reject(new Error('crowd place|remove --variant one|five'))).catch((e: unknown) => {
  console.error(e);
  process.exitCode = 1;
});
