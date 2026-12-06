/**
 * A large heightmap imported through `importHeightmap` over HTTP into a real backend, its memory recorded: the
 * backend's V8 heap (from `--trace-gc`, the heap used before each collection) and its resident memory (VmHWM) during
 * the import, its far cache's build after it, and its undo. The backend runs with V8's default heap, as the service
 * does, so run this in a scope capped like the service's unit (8 GiB: V8 then sizes its heap at about 2 GB).
 *
 *   node tools/voxel-bench/run.mjs heightmap-import [--size N] [--mpp M] [--dir DIR] [--port P] [--white M] [--backend FILE] [--no-far] [--keep]
 *
 * `--backend`: a copy of dist/backend/ (in dist/, beside node_modules) to run: a long run keeps its build while dist/ is rebuilt.
 *
 * The heightmap is generated, never a game's file: N × N 16-bit raw samples (default 8,000: 8 km at 1 m a pixel) of
 * crossed waves, black 0 m and white `--white` m (default 600), written a row at a time into DIR (default ~/.cache/tmp/49h.11) and kept
 * there for the next run. The data root under DIR is made afresh each run and removed after. Prints one JSON report.
 *
 * Engine-owned test data for a measurement, not a product feature.
 */
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { closeSync, existsSync, linkSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { commandEnvelope, newRequestId } from '../../tests/support/commands';

const REPO = resolve(import.meta.dirname, '..', '..');
const TOKEN = 'heightmap-bench-token-0123456789';
const PROJECT = 'heights';
const GROUND = 6;
const BLACK_M = 0;

function option(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1]! : fallback;
}

/** The neutral field: crossed waves of a few hundred metres, in 16-bit units. */
export function writeHeightmap(path: string, size: number): void {
  const fd = openSync(path, 'w');
  const row = Buffer.alloc(size * 2);
  try {
    for (let z = 0; z < size; z++) {
      for (let x = 0; x < size; x++) {
        const v = 0.5 + 0.22 * Math.sin(x / 317) * Math.cos(z / 211) + 0.18 * Math.sin((x + 2 * z) / 97) + 0.08 * Math.cos((3 * x - z) / 41);
        row.writeUInt16LE(Math.max(0, Math.min(65535, Math.round(v * 65535))), x * 2);
      }
      writeSync(fd, row);
    }
  } finally {
    closeSync(fd);
  }
}

interface Peak {
  heapMb: number;
  rssMb: number;
}

async function main(): Promise<void> {
  const size = Number(option('--size', '8000'));
  const mpp = Number(option('--mpp', '1'));
  const dir = resolve(option('--dir', join(homedir(), '.cache', 'tmp', '49h.11')));
  const port = Number(option('--port', '8591'));
  const white = Number(option('--white', '600'));
  mkdirSync(dir, { recursive: true });
  const image = join(dir, `heightmap-${size}.r16`);
  if (!existsSync(image)) writeHeightmap(image, size);
  const dataRoot = join(dir, 'data');
  rmSync(dataRoot, { recursive: true, force: true });
  mkdirSync(join(dataRoot, 'projects'), { recursive: true });
  const origin = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    NODE_OPTIONS: '',
    THIRDLIGHT_DATA_ROOT: dataRoot,
    THIRDLIGHT_AUTHORING_ORIGIN: origin,
    THIRDLIGHT_PREVIEW_ORIGIN: `http://127.0.0.1:${port + 1}`,
    THIRDLIGHT_AUTHORING_BIND: `127.0.0.1:${port}`,
    THIRDLIGHT_PREVIEW_BIND: `127.0.0.1:${port + 1}`,
    THIRDLIGHT_AUTHORING_ORIGINS: origin,
    THIRDLIGHT_EDITOR_DIR: join(REPO, 'dist', 'editor'),
    THIRDLIGHT_PREVIEW_DIR: join(REPO, 'dist', 'preview'),
    THIRDLIGHT_OWNER_TOKEN: TOKEN,
    THIRDLIGHT_EXPORT_ROOT: join(dataRoot, 'exports'),
    THIRDLIGHT_ENGINE_ROOT: REPO,
    THIRDLIGHT_HEADLESS: 'off',
    THIRDLIGHT_FILE_WATCH: 'off',
  };
  const child = spawn(process.execPath, ['--trace-gc', resolve(option('--backend', join(REPO, 'dist', 'backend', 'backend.mjs')))], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const peak: Peak = { heapMb: 0, rssMb: 0 };
  let heapLimitHit = '';
  let ended: string | null = null;
  /** The backend's last lines that are not the collector's (why it ended, when it did). */
  const said: string[] = [];
  const gc = /(Scavenge|Mark-Compact|Mark-sweep)[^0-9]*([0-9.]+) \(([0-9.]+)\) -> ([0-9.]+)/;
  let listening!: () => void;
  const ready = new Promise<void>((ok) => (listening = ok));
  const lines = (chunk: Buffer): void => {
    for (const line of chunk.toString().split('\n')) {
      const m = gc.exec(line);
      if (m !== null) peak.heapMb = Math.max(peak.heapMb, Number(m[2]));
      if (line.includes('listening')) listening();
      if (/heap out of memory|FATAL ERROR/.test(line)) heapLimitHit = line.trim();
      if (m === null && line.trim() !== '') said.push(line.trim().slice(0, 300));
      if (said.length > 20) said.shift();
    }
  };
  child.stdout.on('data', lines);
  child.stderr.on('data', lines);
  child.on('exit', (code, signal) => (ended = `code ${code} signal ${signal}`));
  const rss = setInterval(() => {
    try {
      const s = readFileSync(`/proc/${child.pid}/status`, 'utf8');
      const hwm = /VmHWM:\s+(\d+)/.exec(s);
      if (hwm !== null) peak.rssMb = Math.max(peak.rssMb, Number(hwm[1]) / 1024);
    } catch {
      // The backend is gone.
    }
  }, 250);
  let heapMost = 0;
  const phase = (): Peak => {
    heapMost = Math.max(heapMost, peak.heapMb);
    const p = { heapMb: Math.round(peak.heapMb), rssMb: Math.round(peak.rssMb) };
    peak.heapMb = 0;
    return p;
  };
  const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
  // node:http, not fetch: fetch gives up on an answer that takes over five minutes, and a large import does.
  const post = (path: string, body: unknown): Promise<{ status: number; bytes: number; json: Record<string, unknown> }> =>
    new Promise((done, failed) => {
      const req = request(`${origin}${path}`, { method: 'POST', headers }, (res) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => {
          const text = Buffer.concat(parts).toString();
          try {
            done({ status: res.statusCode ?? 0, bytes: text.length, json: JSON.parse(text) as Record<string, unknown> });
          } catch (e) {
            failed(e);
          }
        });
      });
      req.on('error', failed);
      req.end(JSON.stringify(body));
    });
  const commands = `/api/v1/projects/${PROJECT}/commands`;
  const revision = async (): Promise<number> => (await post(commands, { op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
  const report: Record<string, unknown> = { size, metresPerPixel: mpp, heights: [BLACK_M, white], image: { path: image, bytes: size * size * 2 } };
  try {
    await Promise.race([ready, new Promise((_, no) => setTimeout(() => no(new Error('the backend did not start')), 60_000))]);
    report['heapLimitMb'] = null;
    const made = await post('/api/v1/admin/projects', { projectId: PROJECT, name: 'Heights' });
    if (made.status !== 200 && made.status !== 201) throw new Error(`project: ${JSON.stringify(made.json)}`);
    const mat = await post(commands, commandEnvelope('setMaterial', PROJECT, await revision(), { material: { materialId: 'turf', name: 'turf', shader: 'standard', params: {}, textures: {}, voxel: { id: GROUND, use: 'terrain' } } }, null));
    if (mat.status !== 200) throw new Error(`material: ${JSON.stringify(mat.json)}`);
    const voxelOp = (op: string, args: Record<string, unknown>) => post(commands, { op, projectId: PROJECT, requestId: newRequestId(), origin: { kind: 'mcp', clientId: 'bench' }, args });
    const world = await voxelOp('createVoxelWorld', { world: 'land', start: { kind: 'flat', height: 2, material: GROUND, min: [-16, -16], max: [16, 16] } });
    if (world.status !== 200) throw new Error(`world: ${JSON.stringify(world.json)}`);
    mkdirSync(join(dataRoot, 'projects', PROJECT, 'maps'), { recursive: true });
    linkSync(image, join(dataRoot, 'projects', PROJECT, 'maps', 'land.r16'));
    phase();
    const t0 = performance.now();
    const half = (size * mpp) / 2;
    const imported = await voxelOp('importHeightmap', { world: 'land', image: 'maps/land.r16', size: [size, size], metresPerPixel: mpp, heights: { black: BLACK_M, white }, origin: [-half, -half], material: GROUND });
    const chunks = imported.json['chunks'];
    report['import'] = { status: imported.status, s: Math.round((performance.now() - t0) / 100) / 10, answerBytes: imported.bytes, chunksListed: Array.isArray(chunks) ? chunks.length : null, heightmap: imported.json['heightmap'] ?? imported.json['error'], ...phase() };
    const t1 = performance.now();
    let far = 0;
    for (let i = 0; i < 12_000 && ended === null && far !== 200 && !process.argv.includes('--no-far'); i++) {
      far = (await fetch(`${origin}/api/v1/projects/${PROJECT}/voxels/land/far`, { headers })).status;
      if (far !== 200) await new Promise((ok) => setTimeout(ok, 250));
    }
    report['far'] = { status: far, s: Math.round((performance.now() - t1) / 100) / 10, ...phase() };
    if (ended === null && imported.status === 200) {
      const t2 = performance.now();
      const undone = await post(commands, commandEnvelope('undo', PROJECT, await revision(), {}, null));
      const voxels = (undone.json['voxels'] as unknown[] | undefined) ?? [];
      report['undo'] = { status: undone.status, s: Math.round((performance.now() - t2) / 100) / 10, answerBytes: undone.bytes, steps: voxels.length, ...phase() };
    }
  } catch (e) {
    report['error'] = e instanceof Error ? e.message : String(e);
  } finally {
    clearInterval(rss);
    report['peakRssMb'] = Math.round(peak.rssMb);
    report['peakHeapMb'] = Math.round(Math.max(heapMost, peak.heapMb));
    if (ended === null) {
      const done = new Promise((ok) => child.on('exit', ok));
      child.kill('SIGTERM');
      await done;
    }
    report['backend'] = { ended, heapOutOfMemory: heapLimitHit || null, ...(ended !== 'code 0 signal null' ? { said } : {}) };
    if (!process.argv.includes('--keep')) rmSync(dataRoot, { recursive: true, force: true });
  }
  process.stdout.write(`${JSON.stringify(report, null, 1)}\n`);
}

await main();
