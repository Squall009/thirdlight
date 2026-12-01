/**
 * The bench water taken out by hand on staging (`node tools/voxel-bench/run.mjs bench-water remove`): what a cut
 * picture run left (bench-water.ts `takeOutBenchWater`: its objects, the bench sea, the dug ground set back to the
 * world as generated, the lava material), then the far cache read until it is current. A run does the same at its
 * start; this is for leaving staging as generated without a run.
 *
 * Engine-owned test data for pictures, not a product feature.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { takeOutBenchWater } from './bench-water';

const arg = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1]! : fallback;
};

async function main(): Promise<void> {
  if (process.argv[2] !== 'remove') throw new Error('bench-water remove [--origin URL] [--token-file FILE] [--project ID] [--world NAME]');
  const origin = arg('origin', 'http://127.0.0.1:4180');
  const token = readFileSync(arg('token-file', join(homedir(), 'thirdlight-staging-p45', 'owner-token')), 'utf8').trim();
  const project = arg('project', 'voxel-slice');
  const world = arg('world', 'far');
  // Over node:http: a command that makes tiles again answers when it is done (no response headers until then).
  const call = (method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> =>
    new Promise((ok, fail) => {
      const data = body === undefined ? undefined : JSON.stringify(body);
      const req = request(`${origin}/api/v1/projects/${project}/${path}`, { method, headers: { authorization: `Bearer ${token}`, origin, 'content-type': 'application/json' } }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (d: string) => (text += d));
        res.on('end', () => {
          let json: Record<string, unknown>;
          try {
            json = JSON.parse(text) as Record<string, unknown>;
          } catch {
            json = { text: text.slice(0, 200) };
          }
          ok({ status: res.statusCode ?? 0, json });
        });
      });
      req.on('error', fail);
      if (data !== undefined) req.write(data);
      req.end();
    });
  const query = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => (await call('POST', 'commands', { op, projectId: project, args })).json;
  const revision = async (): Promise<number> => (await query('queryProject', {}))['revision'] as number;
  const raw = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => (await call('POST', 'commands', { op, projectId: project, requestId: `req-${randomBytes(16).toString('hex')}`, ...(op === 'editVoxels' ? {} : { expectedRevision: await revision() }), origin: { kind: 'mcp', clientId: 'voxel-bench-water' }, args })).json;
  const command = async (op: string, args: Record<string, unknown>): Promise<unknown> => {
    const r = await raw(op, args);
    if (r['ok'] !== true) throw new Error(`${op}: ${JSON.stringify(r).slice(0, 400)}`);
    return r;
  };
  const took = await takeOutBenchWater({ command, raw, query }, world);
  // The far route read until it answers the cache current (a 200), so its rebuild has landed before staging stops.
  for (let i = 0; ; i++) {
    const r = await call('GET', `voxels/${world}/far`);
    if (r.status === 200) break;
    if (i >= 1800) throw new Error(`the far cache was not current after 30 min (${r.status})`);
    await new Promise((ok) => setTimeout(ok, 1000));
  }
  const q = await query('queryVoxels', {});
  const w = ((q['worlds'] ?? []) as Array<Record<string, unknown>>).find((x) => x['name'] === world || x['world'] === world);
  console.log(JSON.stringify({ took, world: w ?? q }, null, 0).slice(0, 2000));
}

void main().catch((e: unknown) => {
  console.error(`bench water: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
