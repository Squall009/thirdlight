/**
 * The bench stand's rule-grown woods by hand on staging (`node tools/voxel-bench/run.mjs stand-woods place|remove`):
 * the cover run places and removes them itself (bench-stand.ts `placeStandWoods`, `removeStandWoods`); this places
 * them for a look outside a run, and takes out what a stopped run left. The far cache is read at the end of each so
 * the backend builds what changed before it is stopped.
 *
 * Engine-owned test data for pictures, not a product feature.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { commandEnvelope } from '../../tests/support/commands';
import { benchApi } from './flight-camera';
import { placeStandWoods, removeStandWoods } from './bench-stand';

const arg = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1]! : fallback;
};

async function main(): Promise<void> {
  const what = process.argv[2];
  if (what !== 'place' && what !== 'remove') throw new Error('stand-woods place|remove [--origin URL] [--token-file FILE] [--project ID] [--world NAME] [--project-dir DIR]');
  const origin = arg('origin', 'http://127.0.0.1:4180');
  const token = readFileSync(arg('token-file', join(homedir(), 'thirdlight-staging-p45', 'owner-token')), 'utf8').trim();
  const project = arg('project', 'voxel-slice');
  const world = arg('world', 'far');
  const projectDir = arg('project-dir', join(homedir(), 'thirdlight-staging-p45', 'projects', project));
  const b = benchApi({ origin, token, project, clientId: 'voxel-bench-stand-woods' });
  const raw = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => (await b.api('commands', commandEnvelope(op, project, op === 'editVoxels' ? undefined : await b.revision(), args, 'voxel-bench-stand-woods'))).json;
  const api = { raw, projectDir, settleFar: () => b.api(`voxels/${world}/far`, {}, 'GET') };
  if (what === 'place') {
    await placeStandWoods(api, world);
    // The far cache read once, so the backend builds what changed before it is stopped.
    await api.settleFar();
  } else await removeStandWoods(api, world);
}

void main().catch((e: unknown) => {
  console.error(`stand woods: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
