/**
 * The bench forest placed and taken out again on staging (`node tools/voxel-bench/run.mjs bench-forest …`): its
 * placing's facts (the strokes, the plants grown, the seconds each took), the plants of each tile it covers read back
 * with `queryVoxels`, then the undo, and the project's files compared before and after (each file's bytes, a JSON
 * file's parsed fields but the revision and the command log every command moves on): a file listed differs.
 * Light-shots places the forest itself for its forest cameras; this is the generator's own check on a real backend.
 *
 *   --seed N (default the bench's)  --density D (plants a m², default the kit's Woodland tree's)
 *   --impostor-size S (the species' `impostorSize`, a share of the view's height; default none)
 *   --origin URL  --token-file FILE (default ~/thirdlight-staging-p45/owner-token)  --project ID (voxel-slice)
 *   --world NAME (far)  --out FILE (the facts as JSON)
 *
 * Engine-owned test data for pictures and measuring, not a product feature.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';

import { PLANT_TILE_M } from '@thirdlight/project-model';

import { commandEnvelope } from '../../tests/support/commands';
import { BENCH_FOREST, placeBenchForest } from './bench-forest';
import { benchApi } from './flight-camera';

const arg = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1]! : fallback;
};

/** Fields of a project's JSON files every command moves on (its revision, the command log kept for retries). */
const COUNTERS = new Set(['revision', 'retry']);

/** Each file of the project folder but its caches, by path: its bytes' digest, a JSON file's without its counters. */
function fingerprint(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const digest = (p: string): string => {
    const bytes = readFileSync(p);
    if (!p.endsWith('.json')) return createHash('sha256').update(bytes).digest('hex');
    const text = JSON.stringify(JSON.parse(bytes.toString('utf8')), (k, v: unknown) => (COUNTERS.has(k) ? undefined : v));
    return createHash('sha256').update(text).digest('hex');
  };
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const rel = relative(dir, p);
      if (rel === 'cache') continue;
      if (statSync(p).isDirectory()) walk(p);
      else out.set(rel, digest(p));
    }
  };
  walk(dir);
  return out;
}

/** A plants read summed: plants a tile, and in all (the read's refusal as it came). */
function plantsByTile(read: Record<string, unknown>): unknown {
  const tiles = read['plants'] as Array<{ tile: [number, number]; plants: unknown[] }> | undefined;
  if (!Array.isArray(tiles)) return read['error'] ?? read;
  return { all: tiles.reduce((n, t) => n + t.plants.length, 0), tiles: tiles.map((t) => [t.tile[0], t.tile[1], t.plants.length]) };
}

async function main(): Promise<void> {
  const origin = arg('origin', 'http://127.0.0.1:4180');
  const token = readFileSync(arg('token-file', join(homedir(), 'thirdlight-staging-p45', 'owner-token')), 'utf8').trim();
  const project = arg('project', 'voxel-slice');
  const world = arg('world', 'far');
  const projectDir = join(homedir(), 'thirdlight-staging-p45', 'projects', project);
  const seed = process.argv.includes('--seed') ? Number(arg('seed', '')) : undefined;
  const density = process.argv.includes('--density') ? Number(arg('density', '')) : undefined;
  const impostorSize = process.argv.includes('--impostor-size') ? Number(arg('impostor-size', '')) : undefined;
  const b = benchApi({ origin, token, project, clientId: 'voxel-bench-forest' });
  const raw = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => (await b.api('commands', commandEnvelope(op, project, op === 'editVoxels' ? undefined : await b.revision(), args, 'voxel-bench-forest'))).json;
  const query = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => (await b.api('commands', { op, projectId: project, args })).json;
  const settleFar = (): Promise<unknown> => b.api(`voxels/${world}/far`, {}, 'GET');
  // The far cache current first, so the files compared after are what the undo and its rebuild leave.
  await settleFar();
  const before = fingerprint(projectDir);
  const t0 = performance.now();
  const forest = await placeBenchForest({ raw, query, settleFar, projectDir, addPack: async (id) => (await b.api(`packs/${id}`, { origin: { kind: 'mcp', clientId: 'voxel-bench-forest' } })).json }, world, { ...(seed !== undefined ? { seed } : {}), ...(density !== undefined ? { density } : {}), ...(impostorSize !== undefined ? { impostorSize } : {}) });
  const placedS = (performance.now() - t0) / 1000;
  const { x0, z0, side } = BENCH_FOREST.square;
  const tiles: Array<[number, number]> = [];
  for (let tx = Math.floor(x0 / PLANT_TILE_M); tx <= Math.floor((x0 + side) / PLANT_TILE_M); tx++) for (let tz = Math.floor(z0 / PLANT_TILE_M); tz <= Math.floor((z0 + side) / PLANT_TILE_M); tz++) tiles.push([tx, tz]);
  const read = await query('queryVoxels', { world, plants: { tiles } });
  const t1 = performance.now();
  await settleFar();
  const farS = (performance.now() - t1) / 1000;
  const t2 = performance.now();
  await forest.undo();
  const undoS = (performance.now() - t2) / 1000;
  const after = fingerprint(projectDir);
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter((k) => before.get(k) !== after.get(k)).sort();
  const facts = { ...forest.facts, placedS: Number(placedS.toFixed(1)), farSettleS: Number(farS.toFixed(1)), undoS: Number(undoS.toFixed(1)), plantsRead: plantsByTile(read), filesChanged: changed };
  const out = arg('out', '');
  if (out !== '') writeFileSync(out, `${JSON.stringify(facts, null, 1)}\n`);
  console.log(`bench forest: placed in ${placedS.toFixed(1)} s, far cache ${farS.toFixed(1)} s, taken out in ${undoS.toFixed(1)} s; ${changed.length} files differ after: ${changed.slice(0, 20).join(', ')}`);
}

void main().catch((e: unknown) => {
  console.error(`bench forest: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
