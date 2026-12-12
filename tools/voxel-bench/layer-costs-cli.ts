/**
 * What a layer stack's compile would cost, measured before it is built (`node tools/voxel-bench/run.mjs layer-costs
 * <part> [options]`, in a memory-capped scope). Prints one JSON report a part; nothing is asserted.
 *
 *   fold  --world DIR [--at cx,cz] [--columns N]       one chunk column's fold with no cache, step by step and per
 *         layer kind (layer-costs.ts), over a block of N columns (default 64) at a chunk column (default: the centre
 *         of the region whose files weigh most), with the region files' sizes (what a cache below a layer holds) and
 *         the manifest's listing
 *   batch --world DIR [--far-cache DIR] [--at cx,cz] [--columns 1,16,64,256] [--no-derive]   one compiled batch's
 *         staged write (touched region files and `world.json`, with their fsyncs), the far cache's rebuild of its
 *         chunks (with `--far-cache`) and the page's derive of what it reaches, on copies of the world's folder and
 *         its far cache made of hard links (neither is ever written: files are only replaced by rename); the copies
 *         are removed after
 *   project --root DIR --id ID                          a project made over HTTP in a data root (a bench world is
 *         then moved into its `voxels/`, its far cache into its `cache/voxel-far/`)
 *   http  --root DIR --project ID --world NAME [--folder DIR] [--at x,z] [--size M] [--material ID] [--step M (default 2: the height query's 1,024 columns)]
 *         end to end on a real backend: the far cache read, one surface paint over a square of M metres (default 64:
 *         16 chunk columns) as a stroke of dabs at the ground's height, its plant tiles and their overlay write
 *         (the far route read at once after the answer: it runs the gathered far follow first; then the tiles waited
 *         for, both timed from the answer), the same for its undo; the backend's peak memory. `--folder`: a game folder registered and taken over first, released and unregistered after.
 *   speed [--size-km K (default 10)] [--mpp M (default 2)] [--keep]   one import makes a K km world (layer-speed.ts:
 *         a generated heightmap and a three-biome colour map), the camera in its middle; its first compile, plant tiles
 *         and far build let finish, then one biome's slope rule changed: the times until the ring round the camera
 *         (64 m) and the whole world are compiled, until the plant tiles and far field land, their order by ring of
 *         distance, the backend's and the scope's peak memory. Its data root (~/.cache/thirdlight-voxel-bench/
 *         layer-speed) is deleted after unless `--keep`.
 *
 * Engine-owned test data for a measurement, not a product feature.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { cpus, loadavg } from 'node:os';
import { join, resolve } from 'node:path';

import { launchBackend } from '../../tests/support/backend-process';
import { commandEnvelope } from '../../tests/support/commands';
import { benchApi } from './flight-camera';
import { heaviestRegion, linkCopyWorld, measureBatch, measureFold, openBenchWorld, regionBytes, regionCentre } from './layer-costs';
import { layerSpeed } from './layer-speed-run';

const TOKEN = 'layer-costs-bench-token-0123456789';

const arg = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1]! : fallback;
};
const flag = (name: string): boolean => process.argv.includes(`--${name}`);
const host = (): Record<string, unknown> => ({ load: loadavg().map((l) => +l.toFixed(2)), threads: cpus().length });
const print = (r: Record<string, unknown>): void => void process.stdout.write(`${JSON.stringify(r, null, 1)}\n`);

async function fold(): Promise<void> {
  const dir = resolve(arg('world', ''));
  const w = openBenchWorld(dir);
  const at = arg('at', '') === '' ? regionCentre(w, heaviestRegion(w)) : (arg('at', '').split(',').map(Number) as [number, number]);
  const columns = Number(arg('columns', '64'));
  const sizes = regionBytes(w);
  const before = host();
  const r = await measureFold(w, at, columns);
  print({ part: 'fold', world: dir, at, scanMs: +w.scanMs.toFixed(0), sizes, ...r, hostBefore: before, hostAfter: host() });
}

async function batch(): Promise<void> {
  const src = resolve(arg('world', ''));
  const copy = `${src}.layer-costs-copy`;
  const files = linkCopyWorld(src, copy);
  const farSrc = arg('far-cache', '') === '' ? null : resolve(arg('far-cache', ''));
  const farCopy = farSrc === null ? null : `${farSrc}.layer-costs-copy`;
  if (farSrc !== null) linkCopyWorld(farSrc, farCopy!);
  try {
    const w = openBenchWorld(copy);
    const centre = arg('at', '') === '' ? regionCentre(w, heaviestRegion(w)) : (arg('at', '').split(',').map(Number) as [number, number]);
    const out: unknown[] = [];
    // Each size in its own spot of the region, so no batch rewrites a file the one before just wrote.
    let off = -w.regionChunks / 2;
    for (const n of arg('columns', '1,16,64,256').split(',').map(Number)) {
      const side = Math.round(Math.sqrt(n));
      const at: [number, number] = [centre[0] + off, centre[1] - w.regionChunks / 2];
      off += side + 1;
      out.push({ at, ...(await measureBatch(w, at, n, !flag('no-derive'), farCopy)), host: host() });
    }
    print({ part: 'batch', world: src, linkedFiles: files, scanMs: +w.scanMs.toFixed(0), batches: out });
  } finally {
    // The copy's own files only: its links leave the world's untouched.
    const { rmSync } = await import('node:fs');
    rmSync(copy, { recursive: true, force: true });
    if (farCopy !== null) rmSync(farCopy, { recursive: true, force: true });
  }
}

async function project(): Promise<void> {
  const root = resolve(arg('root', ''));
  const id = arg('id', 'ten');
  mkdirSync(join(root, 'projects'), { recursive: true });
  const be = await launchBackend({ dataRoot: root, exportRoot: join(root, 'exports'), token: TOKEN, startTimeoutMs: 120_000, killAfterMs: 30_000, tailLog: true });
  try {
    const b = benchApi({ origin: be.origin, token: TOKEN, project: id, clientId: 'layer-costs' });
    const made = await b.api('admin/projects', { projectId: id, name: id });
    print({ part: 'project', root, id, status: made.status, dir: join(root, 'projects', id) });
  } finally {
    await be.halt();
  }
}

/** The backend's peak resident memory so far (MB). */
function peakMb(pid: number): number | null {
  try {
    const m = /VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'));
    return m === null ? null : Math.round(Number(m[1]) / 1024);
  } catch {
    return null;
  }
}

/** The project route with nothing waited for after an answer (the bench API waits for a step's plant tiles). */
function bareCall(origin: string, project: string): (path: string, body: unknown) => Promise<{ status: number; json: Record<string, unknown> }> {
  const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', origin };
  return (path, body) =>
    new Promise((ok, fail) => {
      const req = request(`${origin}/api/v1/projects/${project}/${path}`, { method: 'POST', headers }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (d: string) => (text += d));
        res.on('end', () => {
          let json: Record<string, unknown> = {};
          try {
            json = JSON.parse(text) as Record<string, unknown>;
          } catch {
            // Not JSON: the status says what happened.
          }
          ok({ status: res.statusCode ?? 0, json });
        });
      });
      req.on('error', fail);
      req.end(JSON.stringify(body));
    });
}

async function http(): Promise<void> {
  const root = resolve(arg('root', ''));
  const id = arg('project', 'ten');
  const world = arg('world', 'far');
  const folder = arg('folder', '') === '' ? null : resolve(arg('folder', ''));
  const size = Number(arg('size', '64'));
  const step = Number(arg('step', '2'));
  const material = Number(arg('material', '9'));
  mkdirSync(join(root, 'projects'), { recursive: true });
  const t0 = performance.now();
  const be = await launchBackend({ dataRoot: root, exportRoot: join(root, 'exports'), token: TOKEN, startTimeoutMs: 600_000, killAfterMs: 60_000, tailLog: true });
  const facts: Record<string, unknown> = { part: 'http', root, project: id, world, size, step, material, startS: +((performance.now() - t0) / 1000).toFixed(1), hostBefore: host() };
  const b = benchApi({ origin: be.origin, token: TOKEN, project: id, clientId: 'layer-costs' });
  const raw = bareCall(be.origin, id);
  const ms = (t: number): number => Math.round(performance.now() - t);
  try {
    if (folder !== null) {
      const reg = await b.api('admin/projects/register', { folder });
      const take = await b.api(`admin/projects/${id}/takeover`, {});
      facts['folder'] = { register: reg.status, takeover: take.status };
    }
    // Reads are sent again when their connection drops: a long hold of the backend's thread (a tile's overlay
    // write) can cut a request waiting through it at the server's header timer. The drops are counted.
    let drops = 0;
    const again = async <T>(read: () => Promise<T>): Promise<T> => {
      for (let i = 0; ; i++) {
        try {
          return await read();
        } catch (e) {
          if (i >= 20) throw e;
          drops++;
          await new Promise((ok) => setTimeout(ok, 1000));
        }
      }
    };
    const far = async (): Promise<{ ms: number; status: number }> => {
      const t = performance.now();
      const r = await again(() => b.api(`voxels/${world}/far`, {}, 'GET'));
      return { ms: ms(t), status: r.status };
    };
    facts['farOpen'] = await far();
    facts['farAgain'] = await far();
    const at = arg('at', '0,0').split(',').map(Number) as [number, number];
    const half = size / 2;
    const h = await b.api('commands', { op: 'queryVoxels', projectId: id, args: { world, heights: { min: [at[0] - half, at[1] - half], max: [at[0] + half - step, at[1] + half - step], step } } });
    const heights = ((h.json['heights'] as { heights?: Array<number | null> } | undefined)?.heights ?? []);
    const n = Math.round(size / step);
    const points: number[] = [];
    // The answer runs x fastest, then z.
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
      const y = heights[iz * n + ix];
      if (typeof y !== 'number') continue;
      points.push(Math.floor((at[0] - half + ix * step) * 2), Math.floor(y * 2) - 1, Math.floor((at[1] - half + iz * step) * 2));
    }
    facts['dabs'] = points.length / 3;
    if (points.length === 0) throw new Error(`no ground under ${at.join(',')}: ${JSON.stringify(h.json).slice(0, 300)}`);
    // Dabs of 4 × step + 1 cells across (twice the spacing, in 0.5 m cells): neighbours overlap, so the square is painted whole.
    const dab = 4 * step + 1;
    // An edit names no project revision (it is checked against its world's).
    const command = { v: 3, grid: 0, kind: 'brush', shape: 'sphere', size: [dab, dab, dab], points, mode: 'paint', voxel: { material, wetness: 0 }, smooth: false };
    // The stroke over the bare route (not waiting for its plant tiles), the far route read at once after it (it
    // runs the far follow gathered first), then the plant tiles waited for: three times, each from the answer.
    const plants = async (): Promise<{ pending: number; finished: number } | null> => ((await again(() => raw('commands', { op: 'queryProject', projectId: id, args: {} }))).json['followUps'] as { plants?: { pending: number; finished: number } } | undefined)?.plants ?? null;
    const step3 = async (op: string, args: Record<string, unknown>, rev: number | undefined): Promise<Record<string, unknown>> => {
      const f0 = (await plants())?.finished ?? 0;
      let t = performance.now();
      const r = await raw('commands', commandEnvelope(op, id, rev, args, 'layer-costs'));
      const answerMs = ms(t);
      if (r.json['ok'] !== true) throw new Error(`${op} was refused: ${JSON.stringify(r.json['error'] ?? null)}`);
      const ta = performance.now();
      const farMs = (await far()).ms;
      let p = await plants();
      // A step that reaches no tile starts none: nothing pending and nothing finished for 10 s.
      while (p !== null && (p.pending > 0 || (p.finished === f0 && performance.now() - ta < 10_000)) && performance.now() - ta < 30 * 60_000) {
        await new Promise((ok) => setTimeout(ok, 250));
        p = await plants();
      }
      return { answerMs, farAfterAnswerMs: farMs, readsDropped: drops, plantsAfterAnswerMs: p === null || p.finished === f0 ? null : ms(ta), peakMb: peakMb(be.pid()) };
    };
    facts['stroke'] = await step3('editVoxels', { world, command }, undefined);
    facts['undo'] = await step3('undo', {}, await b.revision());
    facts['peakMb'] = peakMb(be.pid());
  } catch (e) {
    facts['failed'] = e instanceof Error ? e.message : String(e);
  } finally {
    if (folder !== null) {
      await b.api(`admin/projects/${id}/release`, {}).catch(() => null);
      await b.api(`admin/projects/${id}/unregister`, {}).catch(() => null);
    }
    await be.halt();
    facts['hostAfter'] = host();
    print(facts);
  }
}

const part = process.argv[2];
const parts: Record<string, () => Promise<void>> = { fold, batch, project, http, speed: () => layerSpeed(arg, flag, print) };
if (part === undefined || parts[part] === undefined || (part !== 'project' && part !== 'http' && part !== 'speed' && !existsSync(join(resolve(arg('world', '.')), 'world.json')))) {
  console.error('layer-costs: fold|batch --world DIR, project --root DIR, http --root DIR --project ID, speed [--size-km K] (see the head of layer-costs-cli.ts)');
  process.exit(2);
}
await parts[part]!();
