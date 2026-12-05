/**
 * A neutral bench project of many voxel materials, each with its own generated texture set (an albedo with its
 * height in alpha, a tangent-space normal map, an occlusion-roughness-metal map), made to measure how the engine
 * builds, stores and ships voxel texture sets at a size a game uses. Never a game's files: every texel is made here
 * from a seed, so two runs with the same arguments write the same bytes.
 *
 *   node tools/voxel-bench/run.mjs many-sets generate --dir DIR [--materials N (62)] [--size PX (2048)] [--seed S (1)]
 *       writes N sets of three PNGs (bench-m001-albedo.png, -normal.png, -orm.png) of PX² into DIR
 *   node tools/voxel-bench/run.mjs many-sets bind --project ID --folder REL [--materials N] [--first-id K (1)]
 *       [--origin URL (http://127.0.0.1:4180)] [--token-file FILE (~/thirdlight-staging-p45/owner-token)]
 *       imports the folder (REL inside the game folder; PNGs as they are) and sets N voxel materials (bench-m001 …,
 *       voxel ids K …, construction) each naming its set as its wall surface, through the commands
 *   node tools/voxel-bench/run.mjs many-sets build --project ID [--materials N] [--maps albedo,normal,orm]
 *       [--origin …] [--token-file …] [--out FILE]
 *       asks the backend for every voxel map file as a build does (one a (map, texture), all at once, through the
 *       map route a build's files come from) and records the time each map's files took, their statuses and sizes
 *       (JSON to --out and stdout)
 *
 * Binding already starts the files' encodes in the background (the backend's voxel map prefetch): `build` right
 * after `bind` joins them, so its time is the files' whole making from the binding's end. Run the backend in a capped
 * scope (staging: tools/staging.sh). Engine-owned test data only; nothing here is shipped or committed.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { mustCommand, type CommandRoute } from '../../tests/support/commands';
import { placeholderPng } from './texture-sets';

const args = process.argv.slice(2);
const step = args[0];
function opt(name: string, fallback: string): string;
function opt(name: string): string | undefined;
function opt(name: string, fallback?: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
}
const count = Number(opt('materials', '62'));
const name = (i: number): string => `bench-m${String(i + 1).padStart(3, '0')}`;
const MAPS = ['albedo', 'normal', 'orm'] as const;
type MapName = (typeof MAPS)[number];

/** A number in [0, 1) from integers (a shader-style hash: stable across runs and hosts). */
function unit(...k: number[]): number {
  const s = Math.sin(k.reduce((a, v, i) => a + v * [12.9898, 78.233, 37.719, 4.581][i % 4]!, 0)) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * Material `i`'s three maps: a tiling height of a few sine bands and bumps (whole periods across the tile, so it tiles),
 * its colour a hue of the material's own, the normal from the height's slope, roughness rising in the hollows.
 */
function materialSet(i: number, size: number, seed: number): Record<MapName, Uint8Array> {
  const r = (k: number): number => unit(seed, i, k);
  const bands = 1 + Math.floor(r(1) * 6);
  const bumps = 2 + Math.floor(r(2) * 10);
  const tilt = Math.floor(r(3) * 4);
  const base = [60 + r(4) * 170, 60 + r(5) * 170, 60 + r(6) * 170];
  const metal = r(7) < 0.2 ? 200 : 0;
  const h = new Float32Array(size * size);
  const tau = Math.PI * 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      h[y * size + x] = 0.5 + 0.3 * Math.sin(tau * (bands * v + tilt * u)) + 0.2 * Math.sin(tau * bumps * u) * Math.sin(tau * bumps * v);
    }
  }
  const albedo = new Uint8Array(size * size * 4);
  const normal = new Uint8Array(size * size * 4);
  const orm = new Uint8Array(size * size * 4);
  const at = (x: number, y: number): number => h[((y + size) % size) * size + ((x + size) % size)]!;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const k = (y * size + x) * 4;
      const hv = Math.min(1, Math.max(0, at(x, y)));
      const shade = 0.75 + 0.25 * hv;
      for (let c = 0; c < 3; c++) albedo[k + c] = Math.round(base[c]! * shade);
      albedo[k + 3] = Math.round(hv * 255);
      // The slope over a texel pair, scaled so the bands read as relief at a construction tile's size.
      const dx = (at(x + 1, y) - at(x - 1, y)) * size * 0.02;
      const dy = (at(x, y + 1) - at(x, y - 1)) * size * 0.02;
      const len = Math.hypot(dx, dy, 1);
      normal[k] = Math.round((-dx / len) * 127.5 + 127.5);
      normal[k + 1] = Math.round((dy / len) * 127.5 + 127.5);
      normal[k + 2] = Math.round((1 / len) * 127.5 + 127.5);
      normal[k + 3] = 255;
      orm[k] = Math.round(255 * (0.6 + 0.4 * hv));
      orm[k + 1] = Math.round(255 * (0.9 - 0.5 * hv));
      orm[k + 2] = metal;
      orm[k + 3] = 255;
    }
  }
  return { albedo, normal, orm };
}

function generate(): void {
  const dir = opt('dir');
  if (dir === undefined) throw new Error('generate needs --dir');
  const size = Number(opt('size', '2048'));
  const seed = Number(opt('seed', '1'));
  mkdirSync(dir, { recursive: true });
  let bytes = 0;
  const t0 = Date.now();
  for (let i = 0; i < count; i++) {
    const set = materialSet(i, size, seed);
    for (const m of MAPS) {
      const file = placeholderPng(set[m], size);
      bytes += file.length;
      writeFileSync(join(dir, `${name(i)}-${m}.png`), file);
    }
  }
  console.log(JSON.stringify({ step: 'generate', dir, materials: count, size, seed, files: count * 3, bytes, ms: Date.now() - t0 }));
}

interface Answer {
  readonly status: number;
  readonly json: Record<string, unknown> | null;
  readonly bytes: number;
}

/** The backend's routes as the bench uses them. */
function backend(): CommandRoute & { post(path: string, body: unknown): Promise<Answer> } {
  const origin = opt('origin', 'http://127.0.0.1:4180');
  const token = readFileSync(opt('token-file', join(homedir(), 'thirdlight-staging-p45', 'owner-token')), 'utf8').trim();
  const projectId = opt('project');
  if (projectId === undefined) throw new Error('needs --project');
  const headers = { authorization: `Bearer ${token}`, origin, 'content-type': 'application/json' };
  // node:http, not fetch: a file waiting behind many encodes answers after minutes, past fetch's fixed wait for the headers.
  const post = (path: string, body: unknown): Promise<Answer> =>
    new Promise((resolve, reject) => {
      const q = request(origin + path, { method: 'POST', headers }, (r) => {
        const parts: Buffer[] = [];
        r.on('data', (c: Buffer) => parts.push(c));
        r.on('end', () => {
          const all = Buffer.concat(parts);
          const json = (r.headers['content-type'] ?? '').includes('json');
          resolve({ status: r.statusCode ?? 0, json: json ? (JSON.parse(all.toString('utf8')) as Record<string, unknown>) : null, bytes: json ? 0 : all.length });
        });
      });
      q.on('error', reject);
      q.end(JSON.stringify(body));
    });
  return { projectId, post, command: async (body) => (await post(`/api/v1/projects/${projectId}/commands`, body)).json ?? {} };
}

/** A folder import names each asset after its file (made id-safe; the bench's names already are). */
const assetId = (i: number, m: MapName): string => `${name(i)}-${m}`;

async function bind(): Promise<void> {
  const be = backend();
  const folder = opt('folder');
  if (folder === undefined) throw new Error('bind needs --folder');
  const firstId = Number(opt('first-id', '1'));
  const t0 = Date.now();
  await mustCommand(be, 'importAssets', { folder }, { clientId: 'bench', noChangeIsDone: true });
  const imported = Date.now() - t0;
  for (let i = 0; i < count; i++) {
    const surfaces = { wall: { albedo: assetId(i, 'albedo'), normal: assetId(i, 'normal'), orm: assetId(i, 'orm') } };
    await mustCommand(be, 'setMaterial', { material: { materialId: name(i), name: name(i), shader: 'standard', params: {}, textures: {}, voxel: { id: firstId + i, use: 'construction', surfaces } } }, { clientId: 'bench', noChangeIsDone: true });
  }
  console.log(JSON.stringify({ step: 'bind', project: be.projectId, materials: count, importMs: imported, ms: Date.now() - t0 }));
}

async function build(): Promise<void> {
  const be = backend();
  const maps = opt('maps', MAPS.join(',')).split(',') as MapName[];
  const t0 = Date.now();
  const results = await Promise.all(
    maps.map(async (m) => {
      const files = await Promise.all(
        Array.from({ length: count }, async (_, i) => {
          const r = await be.post(`/api/v1/projects/${be.projectId}/content/textures/voxel-map`, { texture: assetId(i, m), map: m });
          return { status: r.status, bytes: r.bytes, ms: Date.now() - t0, ...(r.json !== null ? { answer: r.json } : {}) };
        }),
      );
      const refused = files.filter((f) => f.status !== 200);
      return { map: m, files: files.length, ok: files.length - refused.length, ms: Math.max(...files.map((f) => f.ms)), bytes: files.reduce((n, f) => n + f.bytes, 0), ...(refused.length > 0 ? { refused: refused.slice(0, 3) } : {}) };
    }),
  );
  const out = { step: 'build', project: be.projectId, materials: count, ms: Date.now() - t0, results };
  const file = opt('out');
  if (file !== undefined) writeFileSync(file, JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out));
}

const steps: Record<string, () => void | Promise<void>> = { generate, bind, build };
const run = step === undefined ? undefined : steps[step];
if (run === undefined) {
  console.error('usage: run.mjs many-sets generate|bind|build … (see many-sets-cli.ts)');
  process.exit(2);
}
await run();
