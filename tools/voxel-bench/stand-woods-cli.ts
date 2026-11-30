/**
 * The bench stand's rule-grown woods by hand on staging (`node tools/voxel-bench/run.mjs stand-woods place|remove`):
 * the cover run places and removes them itself (bench-stand.ts `placeStandWoods`, `removeStandWoods`); this places
 * them for a look outside a run, and takes out what a stopped run left. The far cache is read at the end of each so
 * the backend builds what changed before it is stopped.
 *
 * Engine-owned test data for pictures, not a product feature.
 */
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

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
  // Over node:http: a command that makes tiles again answers when it is done (no response headers until then).
  const call = (method: string, path: string, body?: unknown): Promise<Record<string, unknown>> =>
    new Promise((ok, fail) => {
      const data = body === undefined ? undefined : JSON.stringify(body);
      const req = request(`${origin}/api/v1/projects/${project}/${path}`, { method, headers: { authorization: `Bearer ${token}`, origin, 'content-type': 'application/json' } }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (d: string) => (text += d));
        res.on('end', () => {
          try {
            ok(JSON.parse(text) as Record<string, unknown>);
          } catch {
            ok({ status: res.statusCode, text: text.slice(0, 200) });
          }
        });
      });
      req.on('error', fail);
      if (data !== undefined) req.write(data);
      req.end();
    });
  const revision = async (): Promise<number> => (await call('POST', 'commands', { op: 'queryProject', projectId: project, args: {} }))['revision'] as number;
  const raw = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => call('POST', 'commands', { op, projectId: project, requestId: `req-${randomBytes(16).toString('hex')}`, ...(op === 'editVoxels' ? {} : { expectedRevision: await revision() }), origin: { kind: 'mcp', clientId: 'voxel-bench-stand-woods' }, args });
  const api = { raw, projectDir, settleFar: () => call('GET', `voxels/${world}/far`) };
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
